// Domain name and TLS certificate expiry tracking for the technical service catalog.
// Each item has an expiry date, typed in or read automatically (certificates over TLS, domains over RDAP,
// the public registration lookup). Teams gets an alert at 30, 14 and 7 days and when something has expired.
import type { Express, RequestHandler } from "express";
import tls from "node:tls";
import dns from "node:dns/promises";
import net from "node:net";
import { z } from "zod";
import { sqlite, getSettings, now } from "./storage";
import { audit } from "./audit";
import { postTeamsCard } from "./teams";
import { appLink } from "./mailer";
import { every, localDate } from "./jobs";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS tech_expiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, name TEXT NOT NULL, expires TEXT NOT NULL DEFAULT '',
  service_id INTEGER, auto INTEGER NOT NULL DEFAULT 1, last_checked TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
  alerted TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, UNIQUE(kind, name)
);
`);

type Row = { id: number; kind: "domain" | "certificate"; name: string; expires: string; service_id: number | null; auto: number; last_checked: string; last_error: string; alerted: string };
const HOST = /^(?=.{1,253}(:\d{1,5})?$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/i;
const rdapBase = () => (process.env.RDAP_URL || "https://rdap.org").replace(/\/+$/, "");

const schema = z.object({
  kind: z.enum(["domain", "certificate"]),
  name: z.string().trim().toLowerCase().min(3, "Enter a name").max(255).refine((v) => HOST.test(v), "Enter a host name such as example.org"),
  expires: z.string().trim().default("").refine((v) => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))), "Use a date such as 2027-03-31"),
  serviceId: z.number().int().positive().nullable().default(null),
  auto: z.boolean().default(true),
});

const daysLeft = (d: string) => (d ? Math.round((Date.parse(d + "T12:00:00") - Date.parse(localDate() + "T12:00:00")) / 86400000) : null);
const level = (n: number | null) => (n === null ? "unknown" : n < 0 ? "expired" : n <= 7 ? "urgent" : n <= 30 ? "soon" : "ok");

function view(r: Row) {
  const left = daysLeft(r.expires);
  const svc = r.service_id ? (sqlite.prepare("SELECT name FROM tech_services WHERE id=?").get(r.service_id) as { name: string } | undefined) : undefined;
  return { id: r.id, kind: r.kind, name: r.name, expires: r.expires, daysLeft: left, level: level(left), serviceId: svc ? r.service_id : null, serviceName: svc?.name ?? "", auto: !!r.auto, lastChecked: r.last_checked, lastError: r.last_error };
}
const get = (id: number) => sqlite.prepare("SELECT * FROM tech_expiries WHERE id=?").get(id) as Row | undefined;

/**
 * Reads the end date of the certificate a server presents, even when it is expired or self signed.
 * Validation is off on purpose: the connection only reads the certificate dates and sends and trusts nothing else.
 */
async function certExpiry(name: string): Promise<string> {
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(name)!;
  const host = m[1], port = Number(m[2] || 443);
  if (port < 1 || port > 65535) throw new Error("Port is out of range");
  const addr = net.isIP(host) ? host : (await dns.lookup(host)).address;
  if (/^169\.254\./.test(addr) || /^fe80:/i.test(addr)) throw new Error("Link-local addresses are not checked");
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: addr, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 8000 }, () => {
      const c = s.getPeerCertificate();
      s.end();
      const t = c?.valid_to ? new Date(c.valid_to) : null;
      t && !Number.isNaN(t.getTime()) ? resolve(t.toISOString().slice(0, 10)) : reject(new Error("The server did not present a certificate"));
    });
    s.on("timeout", () => { s.destroy(); reject(new Error("Timed out connecting")); });
    s.on("error", (e) => reject(new Error(e.message || "Could not connect")));
  });
}

/** Reads the registration end date from the public RDAP service. */
async function domainExpiry(name: string): Promise<string> {
  const r = await fetch(`${rdapBase()}/domain/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(10000), headers: { Accept: "application/rdap+json, application/json" } });
  if (r.status === 404) throw new Error("The registry has no record of that domain");
  if (!r.ok) throw new Error(`The registration lookup answered ${r.status}`);
  const j = (await r.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
  const e = j.events?.find((x) => x.eventAction === "expiration")?.eventDate;
  const t = e ? new Date(e) : null;
  if (!t || Number.isNaN(t.getTime())) throw new Error("The registry did not list an end date");
  return t.toISOString().slice(0, 10);
}

/** Refreshes one item. A later date than before means it was renewed, so alerts start over. */
async function check(id: number) {
  const r = get(id);
  if (!r) return;
  try {
    const date = r.kind === "certificate" ? await certExpiry(r.name) : await domainExpiry(r.name);
    sqlite.prepare("UPDATE tech_expiries SET expires=?, last_checked=?, last_error='', alerted=CASE WHEN ?>expires THEN '' ELSE alerted END WHERE id=?").run(date, now(), date, id);
  } catch (e) {
    sqlite.prepare("UPDATE tech_expiries SET last_checked=?, last_error=? WHERE id=?").run(now(), ((e as Error).message || "Check failed").slice(0, 200), id);
  }
}

const RANK: Record<string, number> = { "": 0, "30": 1, "14": 2, "7": 3, "0": 4 };

export function registerTechExpiries(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/tech-expiries", agent, (_req, res) => {
    const out = (sqlite.prepare("SELECT * FROM tech_expiries").all() as Row[]).map(view);
    out.sort((a, b) => (a.daysLeft ?? 99999) - (b.daysLeft ?? 99999) || a.name.localeCompare(b.name));
    res.json(out);
  });
  const checkServiceId = (id: number | null) => id === null || !!sqlite.prepare("SELECT 1 FROM tech_services WHERE id=?").get(id);

  app.post("/api/tech-expiries", admin, async (req, res) => {
    const p = schema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "name"}: ${p.error.issues[0].message}` });
    const d = p.data;
    if (!checkServiceId(d.serviceId)) return res.status(400).json({ message: "serviceId: Choose a service from the list" });
    if (!d.auto && !d.expires) return res.status(400).json({ message: "expires: Enter the expiry date, or turn on automatic checking" });
    if (sqlite.prepare("SELECT 1 FROM tech_expiries WHERE kind=? AND name=?").get(d.kind, d.name)) return res.status(409).json({ message: "That item is already tracked." });
    const id = Number(sqlite.prepare("INSERT INTO tech_expiries(kind,name,expires,service_id,auto,created) VALUES(?,?,?,?,?,?)").run(d.kind, d.name, d.expires, d.serviceId, d.auto ? 1 : 0, now()).lastInsertRowid);
    if (d.auto) await check(id);
    audit(req.user, "techexpiry.add", `${d.kind} ${d.name}`, req.ip);
    res.status(201).json(view(get(id)!));
  });

  app.put("/api/tech-expiries/:id", admin, async (req, res) => {
    const cur = get(Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Item not found" });
    const p = schema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "name"}: ${p.error.issues[0].message}` });
    const d = p.data;
    if (!checkServiceId(d.serviceId)) return res.status(400).json({ message: "serviceId: Choose a service from the list" });
    if (!d.auto && !d.expires) return res.status(400).json({ message: "expires: Enter the expiry date, or turn on automatic checking" });
    const clash = sqlite.prepare("SELECT id FROM tech_expiries WHERE kind=? AND name=? AND id<>?").get(d.kind, d.name, cur.id);
    if (clash) return res.status(409).json({ message: "That item is already tracked." });
    const changed = d.kind !== cur.kind || d.name !== cur.name;
    // A new date typed in by hand that is later than the old one means a renewal
    sqlite.prepare("UPDATE tech_expiries SET kind=?,name=?,expires=?,service_id=?,auto=?,alerted=CASE WHEN ?>expires OR ? THEN '' ELSE alerted END WHERE id=?").run(d.kind, d.name, d.expires || cur.expires, d.serviceId, d.auto ? 1 : 0, d.expires || cur.expires, changed ? 1 : 0, cur.id);
    if (d.auto && (changed || !cur.auto)) await check(cur.id);
    audit(req.user, "techexpiry.edit", `${d.kind} ${d.name}`, req.ip);
    res.json(view(get(cur.id)!));
  });

  app.post("/api/tech-expiries/:id/check", admin, async (req, res) => {
    const cur = get(Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Item not found" });
    await check(cur.id);
    res.json(view(get(cur.id)!));
  });

  app.delete("/api/tech-expiries/:id", admin, (req, res) => {
    const r = sqlite.prepare("DELETE FROM tech_expiries WHERE id=? RETURNING kind,name").get(Number(req.params.id)) as { kind: string; name: string } | undefined;
    if (!r) return res.status(404).json({ message: "Item not found" });
    audit(req.user, "techexpiry.remove", `${r.kind} ${r.name}`, req.ip);
    res.json({ ok: true });
  });

  // Refresh automatic items about once a day
  every(6 * 3600000, "expiry-refresh", async () => {
    const cutoff = new Date(Date.now() - 20 * 3600000).toISOString();
    for (const r of sqlite.prepare("SELECT id FROM tech_expiries WHERE auto=1 AND (last_checked='' OR last_checked<?)").all(cutoff) as { id: number }[]) await check(r.id);
  }, 60000);

  // Alert once per stage
  every(3600000, "expiry-alerts", async () => {
    for (const r of sqlite.prepare("SELECT * FROM tech_expiries WHERE expires<>''").all() as Row[]) {
      const left = daysLeft(r.expires)!;
      const stage = left < 0 ? "0" : left <= 7 ? "7" : left <= 14 ? "14" : left <= 30 ? "30" : "";
      if (!stage || RANK[stage] <= (RANK[r.alerted] ?? 0)) continue;
      sqlite.prepare("UPDATE tech_expiries SET alerted=? WHERE id=?").run(stage, r.id);
      const what = r.kind === "domain" ? "Domain" : "Certificate";
      const text = left < 0 ? `${what} ${r.name} expired on ${r.expires}.` : `${what} ${r.name} expires ${r.expires} (${left} day${left === 1 ? "" : "s"}).`;
      if (getSettings().teamsWebhookUrl) await postTeamsCard([{ type: "TextBlock", text: left < 0 ? `${what} expired` : `${what} expiring`, weight: "Bolder", color: left < 0 || left <= 7 ? "Attention" : "Warning" }, { type: "TextBlock", text, wrap: true }], appLink("/tech-services") ? [{ type: "Action.OpenUrl", title: "Open technical services", url: appLink("/tech-services") }] : []).catch(() => {});
    }
  }, 50000);
}
