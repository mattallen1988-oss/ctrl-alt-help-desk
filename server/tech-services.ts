// Technical service catalog: the systems IT runs (CAD, email, network and so on), who owns them,
// how critical they are, what each one depends on, and which tickets and outage notices touch them.
// Staff pick a service on a ticket, and an open outage on a service also shows on everything that depends on it.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings, now, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";

export const CRITICALITY = ["critical", "high", "normal", "low"] as const;
export const HOURS = ["24x7", "business"] as const;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS tech_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '', criticality TEXT NOT NULL DEFAULT 'normal', hours TEXT NOT NULL DEFAULT 'business',
  owner TEXT NOT NULL DEFAULT '', team TEXT NOT NULL DEFAULT '', vendor TEXT NOT NULL DEFAULT '', recovery TEXT NOT NULL DEFAULT '',
  cjis INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL DEFAULT '', runbook TEXT NOT NULL DEFAULT '', asset_tags TEXT NOT NULL DEFAULT '',
  retired INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tech_service_deps (service_id INTEGER NOT NULL, depends_on INTEGER NOT NULL, PRIMARY KEY(service_id, depends_on));
CREATE TABLE IF NOT EXISTS ticket_service (ticket_id INTEGER PRIMARY KEY, service_id INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ticket_service_svc ON ticket_service(service_id);
`);

const text = (n: number) => z.string().trim().max(n).default("");
const schema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  description: text(400),
  category: text(40),
  criticality: z.enum(CRITICALITY).default("normal"),
  hours: z.enum(HOURS).default("business"),
  owner: text(80),
  team: text(60),
  vendor: text(80),
  recovery: text(60),
  cjis: z.boolean().default(false),
  url: text(300).refine((v) => !v || /^https?:\/\//i.test(v), "Use a web address that starts with http:// or https://"),
  runbook: text(2000),
  assetTags: text(300),
  retired: z.boolean().default(false),
  dependsOn: z.array(z.number().int().positive()).max(30).default([]),
});

type Row = { id: number; name: string; description: string; category: string; criticality: string; hours: string; owner: string; team: string; vendor: string; recovery: string; cjis: number; url: string; runbook: string; asset_tags: string; retired: number; created: string; updated: string };
const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
const rows = () => sqlite.prepare("SELECT * FROM tech_services ORDER BY retired, name").all() as Row[];
const one = (id: number) => sqlite.prepare("SELECT * FROM tech_services WHERE id=?").get(id) as Row | undefined;
const edges = () => sqlite.prepare("SELECT service_id AS s, depends_on AS d FROM tech_service_deps").all() as { s: number; d: number }[];

/** Everything this service relies on, directly or through others. */
function upstream(id: number, e = edges()): Set<number> {
  const seen = new Set<number>(), todo = [id];
  while (todo.length) {
    const x = todo.pop()!;
    for (const k of e) if (k.s === x && !seen.has(k.d)) { seen.add(k.d); todo.push(k.d); }
  }
  return seen;
}
/** Everything that relies on this service, directly or through others. */
function downstream(id: number, e = edges()): Set<number> {
  const seen = new Set<number>(), todo = [id];
  while (todo.length) {
    const x = todo.pop()!;
    for (const k of e) if (k.d === x && !seen.has(k.s)) { seen.add(k.s); todo.push(k.s); }
  }
  return seen;
}

type Open = { id: number; title: string; impact: string; service_id: number };
const openNotices = () => sqlite.prepare("SELECT id,title,impact,service_id FROM outage_posts WHERE resolved_at IS NULL AND service_id IS NOT NULL").all() as Open[];

/** Direct notices on the service, and notices on anything it depends on. */
function status(id: number, notices: Open[], e = edges()) {
  const direct = notices.filter((n) => n.service_id === id);
  const up = upstream(id, e);
  const via = notices.filter((n) => up.has(n.service_id));
  const level = direct.some((n) => n.impact === "outage") ? "outage" : direct.length ? "degraded" : via.length ? "affected" : "ok";
  return { level, direct: direct.map((n) => ({ id: n.id, title: n.title, impact: n.impact })), via: via.map((n) => ({ id: n.id, title: n.title, impact: n.impact, service: one(n.service_id)?.name ?? "" })) };
}

const OPEN_STATES = "('resolved','closed')";
function view(r: Row, e: ReturnType<typeof edges>, notices: Open[], counts: Map<number, number>) {
  return {
    id: r.id, name: r.name, description: r.description, category: r.category, criticality: r.criticality, hours: r.hours, owner: r.owner, team: r.team, vendor: r.vendor,
    recovery: r.recovery, cjis: !!r.cjis, url: r.url, runbook: r.runbook, assetTags: r.asset_tags, retired: !!r.retired, updated: r.updated,
    dependsOn: e.filter((k) => k.s === r.id).map((k) => k.d),
    dependents: Array.from(downstream(r.id, e)),
    openTickets: counts.get(r.id) ?? 0,
    status: status(r.id, notices, e),
  };
}
function openCounts() {
  const m = new Map<number, number>();
  for (const r of sqlite.prepare(`SELECT ts.service_id AS id, COUNT(*) AS n FROM ticket_service ts JOIN tickets t ON t.id=ts.ticket_id WHERE t.status NOT IN ${OPEN_STATES} AND t.merged_into IS NULL GROUP BY ts.service_id`).all() as { id: number; n: number }[]) m.set(r.id, r.n);
  return m;
}

function check(d: z.infer<typeof schema>, id: number | null) {
  const teams = getSettings().supportTeams.map((t) => t.name);
  if (d.team && !teams.includes(d.team)) throw bad("team: Choose a support team from the list, or leave it empty");
  const deps = Array.from(new Set(d.dependsOn));
  for (const x of deps) {
    if (x === id) throw bad("dependsOn: A service cannot depend on itself");
    if (!one(x)) throw bad("dependsOn: One of the services you chose no longer exists");
  }
  // A loop (A needs B, B needs A) would make impact lists meaningless
  if (id) {
    const down = downstream(id);
    if (deps.some((x) => down.has(x))) throw bad("dependsOn: That would make a loop, because the service you chose already depends on this one");
  }
  return deps;
}

const SAMPLE: { name: string; description: string; category: string; criticality: string; hours: string; deps: string[] }[] = [
  { name: "Network and internet", description: "Switches, wireless and the internet connection", category: "Infrastructure", criticality: "critical", hours: "24x7", deps: [] },
  { name: "Active Directory and Entra ID", description: "Staff sign-in and groups", category: "Infrastructure", criticality: "critical", hours: "24x7", deps: ["Network and internet"] },
  { name: "Email and Microsoft 365", description: "Mailboxes, Teams and shared files", category: "Business apps", criticality: "high", hours: "24x7", deps: ["Active Directory and Entra ID"] },
  { name: "Computer aided dispatch (CAD)", description: "911 call taking and unit dispatch", category: "Public safety", criticality: "critical", hours: "24x7", deps: ["Network and internet"] },
  { name: "Records management (RMS)", description: "Incident and case reports", category: "Public safety", criticality: "high", hours: "24x7", deps: ["Network and internet", "Active Directory and Entra ID"] },
  { name: "Phone system", description: "Desk phones and voicemail", category: "Infrastructure", criticality: "high", hours: "24x7", deps: ["Network and internet"] },
];
function seedDemo() {
  if (process.env.SEED_DEMO !== "true" || sqlite.prepare("SELECT 1 FROM tech_services LIMIT 1").get()) return;
  const t = now();
  sqlite.transaction(() => {
    const ins = sqlite.prepare("INSERT INTO tech_services(name,description,category,criticality,hours,cjis,created,updated) VALUES(?,?,?,?,?,?,?,?)");
    for (const s of SAMPLE) ins.run(s.name, s.description, s.category, s.criticality, s.hours, s.category === "Public safety" ? 1 : 0, t, t);
    const id = (n: string) => (sqlite.prepare("SELECT id FROM tech_services WHERE name=?").get(n) as { id: number }).id;
    const dep = sqlite.prepare("INSERT INTO tech_service_deps(service_id,depends_on) VALUES(?,?)");
    for (const s of SAMPLE) for (const d of s.deps) dep.run(id(s.name), id(d));
  })();
}

export function registerTechServices(app: Express, agent: RequestHandler, admin: RequestHandler) {
  seedDemo();
  const fail = (res: any, e: any) => res.status(e.status ?? 500).json({ message: e.message });
  const parsed = (req: any, res: any) => {
    const r = schema.safeParse(req.body);
    if (!r.success) {
      const i = r.error.issues[0];
      res.status(400).json({ message: i ? `${i.path.join(".") || "input"}: ${i.message}` : "Invalid input" });
      return undefined;
    }
    return r.data;
  };
  const list = () => { const e = edges(), n = openNotices(), c = openCounts(); return rows().map((r) => view(r, e, n, c)); };
  const setDeps = (id: number, deps: number[]) => {
    sqlite.prepare("DELETE FROM tech_service_deps WHERE service_id=?").run(id);
    const ins = sqlite.prepare("INSERT INTO tech_service_deps(service_id,depends_on) VALUES(?,?)");
    for (const d of deps) ins.run(id, d);
  };
  const cols = (d: z.infer<typeof schema>) => [d.name, d.description, d.category, d.criticality, d.hours, d.owner, d.team, d.vendor, d.recovery, d.cjis ? 1 : 0, d.url, d.runbook, d.assetTags, d.retired ? 1 : 0] as const;

  app.get("/api/tech-services", agent, (_req, res) => res.json(list()));

  app.post("/api/tech-services", admin, (req, res) => {
    const d = parsed(req, res);
    if (!d) return;
    try {
      const deps = check(d, null);
      const t = now();
      const id = sqlite.transaction(() => {
        const r = sqlite.prepare("INSERT INTO tech_services(name,description,category,criticality,hours,owner,team,vendor,recovery,cjis,url,runbook,asset_tags,retired,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...cols(d), t, t);
        setDeps(Number(r.lastInsertRowid), deps);
        return Number(r.lastInsertRowid);
      })();
      audit(req.user, "techservice.create", d.name, req.ip);
      res.status(201).json(list().find((x) => x.id === id));
    } catch (e: any) {
      if (String(e.message).includes("UNIQUE")) return res.status(409).json({ message: "name: A service with that name already exists" });
      fail(res, e);
    }
  });

  app.put("/api/tech-services/:id", admin, (req, res) => {
    const id = Number(req.params.id);
    if (!one(id)) return res.status(404).json({ message: "Service not found" });
    const d = parsed(req, res);
    if (!d) return;
    try {
      const deps = check(d, id);
      sqlite.transaction(() => {
        sqlite.prepare("UPDATE tech_services SET name=?,description=?,category=?,criticality=?,hours=?,owner=?,team=?,vendor=?,recovery=?,cjis=?,url=?,runbook=?,asset_tags=?,retired=?,updated=? WHERE id=?").run(...cols(d), now(), id);
        setDeps(id, deps);
      })();
      audit(req.user, "techservice.update", d.name, req.ip);
      res.json(list().find((x) => x.id === id));
    } catch (e: any) {
      if (String(e.message).includes("UNIQUE")) return res.status(409).json({ message: "name: A service with that name already exists" });
      fail(res, e);
    }
  });

  app.delete("/api/tech-services/:id", admin, (req, res) => {
    const r = one(Number(req.params.id));
    if (!r) return res.status(404).json({ message: "Service not found" });
    sqlite.transaction(() => {
      sqlite.prepare("DELETE FROM tech_service_deps WHERE service_id=? OR depends_on=?").run(r.id, r.id);
      sqlite.prepare("DELETE FROM ticket_service WHERE service_id=?").run(r.id);
      sqlite.prepare("UPDATE outage_posts SET service_id=NULL WHERE service_id=?").run(r.id);
      sqlite.prepare("DELETE FROM tech_services WHERE id=?").run(r.id);
    })();
    audit(req.user, "techservice.delete", r.name, req.ip);
    res.json({ ok: true });
  });

  // The service on one ticket, with what else it affects and any open notice
  const forTicket = (ticketId: number) => {
    const link = sqlite.prepare("SELECT service_id FROM ticket_service WHERE ticket_id=?").get(ticketId) as { service_id: number } | undefined;
    if (!link) return { service: null };
    const r = one(link.service_id);
    if (!r) return { service: null };
    const e = edges();
    const v = view(r, e, openNotices(), openCounts());
    const names = (ids: number[]) => ids.map((i) => one(i)?.name).filter(Boolean) as string[];
    return { service: { ...v, dependsOnNames: names(Array.from(upstream(r.id, e))), affectsNames: names(v.dependents) } };
  };
  app.get("/api/tickets/:id/service", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(forTicket(t.id));
  });
  app.put("/api/tickets/:id/service", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const b = z.object({ serviceId: z.number().int().positive().nullable() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "serviceId: Choose a service or none" });
    let body: string;
    if (b.data.serviceId === null) {
      sqlite.prepare("DELETE FROM ticket_service WHERE ticket_id=?").run(t.id);
      body = "Service cleared.";
    } else {
      const r = one(b.data.serviceId);
      if (!r) return res.status(400).json({ message: "serviceId: That service no longer exists" });
      sqlite.prepare("INSERT INTO ticket_service(ticket_id,service_id) VALUES(?,?) ON CONFLICT(ticket_id) DO UPDATE SET service_id=excluded.service_id").run(t.id, r.id);
      body = `Service set to ${r.name}${r.criticality === "critical" ? " (critical)" : ""}.`;
    }
    commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: req.user!.name, body, minutes: 0 });
    res.json(forTicket(t.id));
  });
}
