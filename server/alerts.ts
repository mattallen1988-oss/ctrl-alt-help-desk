// Alert receiver: monitoring tools call the help desk when something goes down or comes back.
// A "down" alert opens one ticket (repeat alerts for the same thing do not open more) and a "recovered"
// alert adds a note and, if the admin chose it, resolves the ticket. Supported senders: Uptime Kuma,
// Prometheus Alertmanager (also Grafana alerting) and any tool that can send simple JSON.
// Each sender gets its own secret address. Only the hash of the secret is stored.
import type { Express, RequestHandler } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, now, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";
import { setTags } from "./tags";

export const ALERT_KINDS = ["uptimekuma", "alertmanager", "generic"] as const;
type Kind = (typeof ALERT_KINDS)[number];
const MAX_SOURCES = 20, MAX_PER_CALL = 20;
const PRIORITIES = ["critical", "high", "normal", "low"] as const;
type Prio = (typeof PRIORITIES)[number];
const CLOSED = ["resolved", "closed"];

type Source = { id: number; name: string; kind: Kind; token_hash: string; priority: Prio; service_id: number | null; auto_resolve: number; active: number; created: string; last_used: string | null };
export type Parsed = { key: string; state: "firing" | "resolved"; subject: string; detail: string; priority?: Prio };
type CreateFlow = (input: any, source: string, actor: { id: number | null; name: string }) => Promise<{ ticket: { id: number } }>;
type UpdateFlow = (id: number, patch: any, actor: { id: number | null; name: string }, opts?: { resolvedNote?: string; quiet?: boolean }) => unknown;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS alert_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  priority TEXT NOT NULL DEFAULT 'high', service_id INTEGER, auto_resolve INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, last_used TEXT
);
CREATE TABLE IF NOT EXISTS alert_items (
  source_id INTEGER NOT NULL, key TEXT NOT NULL, ticket_id INTEGER, repeats INTEGER NOT NULL DEFAULT 0, last_seen TEXT NOT NULL,
  PRIMARY KEY (source_id, key)
);
CREATE TABLE IF NOT EXISTS alert_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL, key TEXT NOT NULL, action TEXT NOT NULL, ticket_id INTEGER, created TEXT NOT NULL
);
`);

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const newToken = () => "alrt_" + crypto.randomBytes(24).toString("base64url");
const clip = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, n);
const asPrio = (v: unknown): Prio | undefined => (PRIORITIES as readonly string[]).includes(String(v)) ? (v as Prio) : undefined;
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

/** Turn what a tool sent into a short list of alerts. Never throws on odd input. */
export function parseAlerts(kind: Kind, body: any): Parsed[] {
  const b = body && typeof body === "object" ? body : {};
  if (kind === "uptimekuma") {
    const m = b.monitor ?? {}, h = b.heartbeat ?? {};
    const name = clip(m.name ?? m.hostname ?? m.url, 120);
    if (!name || ![0, 1].includes(Number(h.status))) return [];   // pending and maintenance are ignored
    const down = Number(h.status) === 0;
    const where = clip(m.url || m.hostname || "", 200);
    return [{ key: clip(m.id ?? name, 120), state: down ? "firing" : "resolved", subject: `${name} is ${down ? "down" : "back up"}`,
      detail: [clip(b.msg ?? h.msg, 500), where && `Address: ${where}`, h.time && `Time: ${clip(h.time, 40)}`].filter(Boolean).join("\n") }];
  }
  if (kind === "alertmanager") {
    const list = Array.isArray(b.alerts) ? b.alerts.slice(0, MAX_PER_CALL) : [];
    return list.flatMap((a: any) => {
      const l = a?.labels ?? {}, n = a?.annotations ?? {};
      const name = clip(l.alertname ?? n.summary, 120);
      if (!name || !["firing", "resolved"].includes(a?.status)) return [];
      const sev = String(l.severity ?? "").toLowerCase();
      const priority = sev === "critical" ? "critical" : sev === "warning" ? "normal" : sev === "info" ? "low" : undefined;
      const inst = clip(l.instance ?? l.job ?? "", 120);
      const key = clip(a.fingerprint ?? crypto.createHash("sha1").update(JSON.stringify(l)).digest("hex"), 120);
      return [{ key, state: a.status, subject: clip(n.summary ?? `${name}${inst ? ` on ${inst}` : ""}`, 200), priority,
        detail: [clip(n.description, 800), inst && `Instance: ${inst}`, sev && `Severity: ${sev}`].filter(Boolean).join("\n") } as Parsed];
    });
  }
  // generic: { key, status, subject, description, priority }
  const subject = clip(b.subject ?? b.title ?? b.name, 200);
  if (!subject) return [];
  const st = String(b.status ?? b.state ?? "firing").toLowerCase();
  const state = ["resolved", "ok", "up", "recovered", "normal"].includes(st) ? "resolved" : "firing";
  return [{ key: clip(b.key ?? b.id ?? subject, 120), state, subject, priority: asPrio(b.priority), detail: clip(b.description ?? b.message, 2000) }];
}

export const SAMPLES: Record<Kind, unknown> = {
  uptimekuma: { msg: "[Town Website] [Down] Request timed out", monitor: { id: 7, name: "Town Website", url: "https://example.org" }, heartbeat: { status: 0, time: "2026-12-12 21:00:00", msg: "Request timed out" } },
  alertmanager: { alerts: [{ status: "firing", fingerprint: "c0ffee", labels: { alertname: "DiskAlmostFull", severity: "warning", instance: "fileserver1:9100" }, annotations: { summary: "Disk almost full on fileserver1", description: "Less than 10 percent free on /data." } }] },
  generic: { key: "backup-nightly", status: "firing", subject: "Nightly backup failed", description: "Exit code 2 at 01:05.", priority: "high" },
};

export type Outcome = { key: string; action: "created" | "updated" | "resolved" | "noted" | "ignored"; ticketId?: number };

export function registerAlerts(app: Express, admin: RequestHandler, deps: { createTicket: CreateFlow; updateTicket: UpdateFlow; limiter: (key: string, ) => boolean; ipOf: (req: any) => string }) {
  const actor = { id: null as number | null, name: "Alert receiver" };
  const log = (s: Source, key: string, action: string, ticketId?: number) => {
    sqlite.prepare("INSERT INTO alert_log(source_id,key,action,ticket_id,created) VALUES(?,?,?,?,?)").run(s.id, key, action, ticketId ?? null, now());
    sqlite.prepare("DELETE FROM alert_log WHERE id NOT IN (SELECT id FROM alert_log ORDER BY id DESC LIMIT 300)").run();
  };

  async function handle(s: Source, items: Parsed[]): Promise<Outcome[]> {
    const out: Outcome[] = [];
    for (const a of items) {
      const item = sqlite.prepare("SELECT * FROM alert_items WHERE source_id=? AND key=?").get(s.id, a.key) as { ticket_id: number | null; repeats: number } | undefined;
      const open = item?.ticket_id ? ticketStore.raw(item.ticket_id) : undefined;
      const isOpen = !!open && !CLOSED.includes(open.status);
      if (a.state === "firing") {
        if (isOpen) {
          sqlite.prepare("UPDATE alert_items SET repeats=repeats+1, last_seen=? WHERE source_id=? AND key=?").run(now(), s.id, a.key);
          // One note on the first repeat and then one per 10 repeats keeps a flapping monitor from flooding the ticket
          const n = (item?.repeats ?? 0) + 1;
          if (n === 1 || n % 10 === 0) commentStore.add({ ticketId: open!.id, kind: "system", authorId: null, authorName: actor.name, body: `${s.name} reported this problem again (${n} repeat${n === 1 ? "" : "s"} so far).`, minutes: 0 });
          log(s, a.key, "updated", open!.id); out.push({ key: a.key, action: "updated", ticketId: open!.id });
          continue;
        }
        const r = await deps.createTicket({
          subject: a.subject, description: `${a.detail}${a.detail ? "\n\n" : ""}Reported by ${s.name} (${s.kind}).`, priority: a.priority ?? s.priority, type: "incident", category: "Alert",
          requesterName: s.name, requesterEmail: "", team: undefined,
        }, "alert", actor);
        const id = r.ticket.id;
        sqlite.prepare("INSERT INTO alert_items(source_id,key,ticket_id,repeats,last_seen) VALUES(?,?,?,0,?) ON CONFLICT(source_id,key) DO UPDATE SET ticket_id=excluded.ticket_id, repeats=0, last_seen=excluded.last_seen").run(s.id, a.key, id, now());
        if (s.service_id) sqlite.prepare("INSERT INTO ticket_service(ticket_id,service_id) VALUES(?,?) ON CONFLICT(ticket_id) DO UPDATE SET service_id=excluded.service_id").run(id, s.service_id);
        try { setTags(id, ["alert", s.name.slice(0, 30)], actor.name); } catch { /* tags are optional */ }
        log(s, a.key, "created", id); out.push({ key: a.key, action: "created", ticketId: id });
      } else {
        if (!isOpen) { log(s, a.key, "ignored"); out.push({ key: a.key, action: "ignored" }); continue; }
        if (s.auto_resolve) {
          deps.updateTicket(open!.id, { status: "resolved" }, actor, { resolvedNote: `${s.name} reports this has recovered.` });
          log(s, a.key, "resolved", open!.id); out.push({ key: a.key, action: "resolved", ticketId: open!.id });
        } else {
          commentStore.add({ ticketId: open!.id, kind: "system", authorId: null, authorName: actor.name, body: `${s.name} reports this has recovered. The ticket was left open for a person to check.`, minutes: 0 });
          log(s, a.key, "noted", open!.id); out.push({ key: a.key, action: "noted", ticketId: open!.id });
        }
      }
    }
    return out;
  }

  // Public receiver. The secret in the address is the only credential, so it is checked in constant time by hash lookup.
  app.post("/api/alerts/:token", async (req, res, next) => {
    try {
      const ip = deps.ipOf(req);
      if (!deps.limiter("alert-ip:" + ip)) return res.status(429).json({ message: "Too many requests" });
      const tok = String(req.params.token).slice(0, 100);
      const s = sqlite.prepare("SELECT * FROM alert_sources WHERE token_hash=?").get(hash(tok)) as Source | undefined;
      if (!s || !s.active) return res.status(404).json({ message: "Not found" });
      if (!deps.limiter("alert-src:" + s.id)) return res.status(429).json({ message: "Too many alerts. Slow down." });
      sqlite.prepare("UPDATE alert_sources SET last_used=? WHERE id=?").run(now(), s.id);
      const items = parseAlerts(s.kind, req.body);
      res.json({ ok: true, received: items.length, results: await handle(s, items) });
    } catch (e) { next(e); }
  });

  const view = (s: Source) => {
    const last = sqlite.prepare("SELECT action, created FROM alert_log WHERE source_id=? ORDER BY id DESC LIMIT 1").get(s.id) as { action: string; created: string } | undefined;
    return { id: s.id, name: s.name, kind: s.kind, priority: s.priority, serviceId: s.service_id, autoResolve: !!s.auto_resolve, active: !!s.active, created: s.created, lastUsed: s.last_used, lastAction: last ?? null };
  };
  const input = z.object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(ALERT_KINDS),
    priority: z.enum(PRIORITIES).default("high"),
    serviceId: z.number().int().positive().nullable().optional(),
    autoResolve: z.boolean().default(true),
  });
  const getOne = (id: number) => sqlite.prepare("SELECT * FROM alert_sources WHERE id=?").get(id) as Source | undefined;

  app.get("/api/settings/alert-sources", admin, (_req, res) => {
    const log = sqlite.prepare("SELECT l.id, s.name source, l.key, l.action, l.ticket_id ticketId, l.created FROM alert_log l LEFT JOIN alert_sources s ON s.id=l.source_id ORDER BY l.id DESC LIMIT 40").all();
    res.json({ sources: (sqlite.prepare("SELECT * FROM alert_sources ORDER BY id").all() as Source[]).map(view), max: MAX_SOURCES, kinds: ALERT_KINDS, log });
  });

  app.post("/api/settings/alert-sources", admin, (req, res, next) => {
    try {
      const b = input.safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details." });
      if ((sqlite.prepare("SELECT COUNT(*) n FROM alert_sources").get() as { n: number }).n >= MAX_SOURCES) throw fail(`You can have up to ${MAX_SOURCES} alert senders.`, 409);
      const token = newToken();
      const id = sqlite.prepare("INSERT INTO alert_sources(name,kind,token_hash,priority,service_id,auto_resolve,active,created) VALUES(?,?,?,?,?,?,1,?)")
        .run(b.data.name, b.data.kind, hash(token), b.data.priority, b.data.serviceId ?? null, b.data.autoResolve ? 1 : 0, now()).lastInsertRowid;
      audit(req.user, "alerts.create", `${b.data.name} (${b.data.kind})`, req.ip);
      res.status(201).json({ source: view(getOne(Number(id))!), token });
    } catch (e) { next(e); }
  });

  app.put("/api/settings/alert-sources/:id", admin, (req, res, next) => {
    try {
      const cur = getOne(Number(req.params.id));
      if (!cur) return res.status(404).json({ message: "Sender not found" });
      const b = input.partial().extend({ active: z.boolean().optional() }).safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details." });
      const d = b.data;
      sqlite.prepare("UPDATE alert_sources SET name=?, priority=?, service_id=?, auto_resolve=?, active=? WHERE id=?")
        .run(d.name ?? cur.name, d.priority ?? cur.priority, d.serviceId === undefined ? cur.service_id : d.serviceId, (d.autoResolve ?? !!cur.auto_resolve) ? 1 : 0, (d.active ?? !!cur.active) ? 1 : 0, cur.id);
      audit(req.user, "alerts.update", cur.name, req.ip);
      res.json(view(getOne(cur.id)!));
    } catch (e) { next(e); }
  });

  app.post("/api/settings/alert-sources/:id/rotate", admin, (req, res) => {
    const cur = getOne(Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Sender not found" });
    const token = newToken();
    sqlite.prepare("UPDATE alert_sources SET token_hash=? WHERE id=?").run(hash(token), cur.id);
    audit(req.user, "alerts.rotate", cur.name, req.ip);
    res.json({ token });
  });

  // Dry run: shows how a sample alert would be read. It creates no ticket.
  app.post("/api/settings/alert-sources/:id/test", admin, (req, res) => {
    const cur = getOne(Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Sender not found" });
    res.json({ sample: SAMPLES[cur.kind], parsed: parseAlerts(cur.kind, SAMPLES[cur.kind]) });
  });

  app.delete("/api/settings/alert-sources/:id", admin, (req, res) => {
    const cur = getOne(Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Sender not found" });
    for (const t of ["alert_items", "alert_log"]) sqlite.prepare(`DELETE FROM ${t} WHERE source_id=?`).run(cur.id);
    sqlite.prepare("DELETE FROM alert_sources WHERE id=?").run(cur.id);
    audit(req.user, "alerts.delete", cur.name, req.ip);
    res.json({ ok: true });
  });
}
