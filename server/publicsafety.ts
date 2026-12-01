// Public-safety extras: phone paging for on-call pages (email-to-SMS address and/or a webhook to your own
// SMS or voice relay) and an optional CJIS flag on tickets with an audit report.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, userStore, commentStore, ticketStore, now } from "./storage";
import { toCsv } from "./governance";
import { audit } from "./audit";
import { appLink, sendMail, mailReady } from "./mailer";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_pager (user_id INTEGER PRIMARY KEY, phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS page_log (id INTEGER PRIMARY KEY, ticket_id INTEGER, user_id INTEGER NOT NULL, channel TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cjis_flags (ticket_id INTEGER PRIMARY KEY, system TEXT NOT NULL DEFAULT '', flagged_by TEXT NOT NULL, flagged_at TEXT NOT NULL);
`);
const err = (status: number, message: string) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- paging
type Cfg = { webhookUrl: string; webhookToken: string };
const cfg = (): Cfg => { const r = sqlite.prepare("SELECT v FROM auto_config WHERE k='paging'").get() as { v: string } | undefined; try { return { webhookUrl: "", webhookToken: "", ...(r ? JSON.parse(r.v) : {}) }; } catch { return { webhookUrl: "", webhookToken: "" }; } };
const saveCfg = (c: Cfg) => sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('paging',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(c));
const logPage = (ticket: number | null, user: number, channel: string, ok: boolean, detail: string) => sqlite.prepare("INSERT INTO page_log(ticket_id,user_id,channel,ok,detail,created) VALUES(?,?,?,?,?,?)").run(ticket, user, channel, ok ? 1 : 0, detail.slice(0, 300), now());

/** Sends a short page to the person's phone. Never throws: failures are logged and shown on the Public safety page. */
export async function phonePage(userId: number, ticketId: number | null, title: string, message: string, priority = "high") {
  const u = userStore.get(userId);
  if (!u) return;
  const p = sqlite.prepare("SELECT phone,address FROM user_pager WHERE user_id=?").get(userId) as { phone: string; address: string } | undefined;
  const c = cfg(), link = ticketId ? appLink(`/tickets/${ticketId}`) : "";
  const text = `${title}: ${message}`.slice(0, 140);
  if (p?.address) {
    if (!mailReady()) logPage(ticketId, userId, "sms-email", false, "Outbound email is not set up");
    else { const r = await sendMail([p.address], title.slice(0, 60), `<p>${text.replace(/[<>&]/g, "")}${link ? " " + link : ""}</p>`, "page"); logPage(ticketId, userId, "sms-email", r === "sent", r === "sent" ? `Sent to ${p.address}` : `Mail ${r}`); }
  }
  if (c.webhookUrl) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch(c.webhookUrl, { method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json", ...(c.webhookToken ? { Authorization: `Bearer ${c.webhookToken}` } : {}) }, body: JSON.stringify({ event: "page", title, message, text, priority, ticketId, link, to: { name: u.name, email: u.email, phone: p?.phone ?? "" } }) });
      logPage(ticketId, userId, "webhook", res.ok, res.ok ? `HTTP ${res.status}` : `HTTP ${res.status}`);
    } catch (e) { logPage(ticketId, userId, "webhook", false, (e as Error).message); } finally { clearTimeout(timer); }
  }
  if (!p?.address && !c.webhookUrl) logPage(ticketId, userId, "none", false, "No pager address or webhook is set up, so only the app push, Teams and email were used");
}

// ---------------------------------------------------------------- CJIS
const CJIS_SYSTEMS = ["CAD", "RMS", "NCIC / DCIN", "Mobile data terminal", "Other CJIS system"];
function cjisRows(from: string, to: string) {
  const rows = sqlite.prepare(`SELECT f.*, t.subject, t.status, t.requester_name, t.requester_email, t.created_at, t.resolved_at, u.name assignee FROM cjis_flags f JOIN tickets t ON t.id=f.ticket_id LEFT JOIN users u ON u.id=t.assignee_id WHERE substr(f.flagged_at,1,10)>=? AND substr(f.flagged_at,1,10)<=? ORDER BY f.flagged_at DESC`).all(from, to) as any[];
  return rows.map((r) => ({
    ticket: r.ticket_id, subject: r.subject, system: r.system, status: r.status, flaggedBy: r.flagged_by, flaggedAt: r.flagged_at, requester: r.requester_name, requesterEmail: r.requester_email, assignee: r.assignee ?? "", created: r.created_at, resolved: r.resolved_at ?? "",
    workedBy: (sqlite.prepare("SELECT DISTINCT author_name n FROM comments WHERE ticket_id=? AND kind<>'system'").all(r.ticket_id) as { n: string }[]).map((x) => x.n).join("; "),
  }));
}
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const range = (req: Request) => { const d = new Date(), iso = (x: Date) => x.toISOString().slice(0, 10); const from = String(req.query.from ?? iso(new Date(d.getTime() - 90 * 86400000))), to = String(req.query.to ?? iso(d)); if (!dateRe.test(from) || !dateRe.test(to)) throw err(400, "from: Use dates like 2027-01-31"); return { from, to }; };

export function registerPublicSafety(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const wrap = (fn: (req: Request) => unknown, status = 200): RequestHandler => (req, res) => { try { res.status(status).json(fn(req)); } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); } };
  const awrap = (fn: (req: Request) => Promise<unknown>): RequestHandler => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); } };

  app.get("/api/paging", agent, wrap((req) => {
    const c = cfg(), isAdmin = req.user!.role === "admin";
    const pagers = new Map((sqlite.prepare("SELECT * FROM user_pager").all() as { user_id: number; phone: string; address: string }[]).map((r) => [r.user_id, r]));
    const users = (userStore.list?.() ?? []) as { id: number; name: string; email: string; role: string; active: boolean }[];
    const contacts = users.filter((u) => u.active && (isAdmin || u.id === req.user!.id)).map((u) => ({ userId: u.id, name: u.name, phone: pagers.get(u.id)?.phone ?? "", address: pagers.get(u.id)?.address ?? "" }));
    const log = (sqlite.prepare("SELECT l.*, u.name FROM page_log l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 30").all() as any[]).map((r) => ({ id: r.id, ticket: r.ticket_id, name: r.name, channel: r.channel, ok: !!r.ok, detail: r.detail, created: r.created }));
    return { webhookUrl: isAdmin ? c.webhookUrl : "", hasToken: !!c.webhookToken, webhookSet: !!c.webhookUrl, mailReady: mailReady(), contacts, log };
  }));
  app.put("/api/paging/config", admin, wrap((req) => {
    const b = z.object({ webhookUrl: z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\/[^\s]+$/.test(v), "Enter a web address that starts with http:// or https://"), webhookToken: z.string().max(300).optional() }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".") || "input"}: ${b.error.issues[0].message}`);
    const old = cfg();
    saveCfg({ webhookUrl: b.data.webhookUrl, webhookToken: b.data.webhookToken === undefined ? old.webhookToken : b.data.webhookToken });
    audit(req.user, "paging.config", b.data.webhookUrl ? "webhook set" : "webhook cleared", req.ip);
    return { ok: true };
  }));
  app.put("/api/paging/contact/:userId", agent, wrap((req) => {
    const id = Number(req.params.userId);
    if (id !== req.user!.id && req.user!.role !== "admin") throw err(403, "You can only change your own contact details");
    if (!userStore.get(id)) throw err(404, "User not found");
    const b = z.object({ phone: z.string().trim().max(40).default(""), address: z.string().trim().max(200).refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter an email address, such as 9105550100@vtext.com").default("") }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".") || "input"}: ${b.error.issues[0].message}`);
    sqlite.prepare("INSERT INTO user_pager(user_id,phone,address) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone,address=excluded.address").run(id, b.data.phone, b.data.address);
    return { ok: true };
  }));
  app.post("/api/paging/test", admin, awrap(async (req) => {
    const id = Number(req.body?.userId);
    if (!userStore.get(id)) throw err(404, "User not found");
    await phonePage(id, null, "Test page", "This is a test page from the help desk. No action is needed.");
    audit(req.user, "paging.test", `user ${id}`, req.ip);
    return (sqlite.prepare("SELECT channel,ok,detail FROM page_log WHERE user_id=? AND ticket_id IS NULL ORDER BY id DESC LIMIT 2").all(id));
  }));

  app.get("/api/tickets/:id/cjis", agent, wrap((req) => {
    if (!ticketStore.raw(Number(req.params.id))) throw err(404, "Ticket not found");
    const f = sqlite.prepare("SELECT * FROM cjis_flags WHERE ticket_id=?").get(Number(req.params.id)) as any;
    return { flagged: !!f, system: f?.system ?? "", flaggedBy: f?.flagged_by ?? "", flaggedAt: f?.flagged_at ?? "", systems: CJIS_SYSTEMS };
  }));
  app.put("/api/tickets/:id/cjis", agent, wrap((req) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) throw err(404, "Ticket not found");
    const b = z.object({ flagged: z.boolean(), system: z.string().trim().max(80).default("") }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".") || "input"}: ${b.error.issues[0].message}`);
    const had = sqlite.prepare("SELECT 1 FROM cjis_flags WHERE ticket_id=?").get(t.id);
    if (b.data.flagged) {
      sqlite.prepare("INSERT INTO cjis_flags(ticket_id,system,flagged_by,flagged_at) VALUES(?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET system=excluded.system").run(t.id, b.data.system, req.user!.name, now());
      if (!had) commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${req.user!.name} marked this ticket as touching a CJIS system${b.data.system ? ` (${b.data.system})` : ""}`, minutes: 0 });
      audit(req.user, "cjis.flag", `#${t.id} ${b.data.system}`, req.ip);
    } else if (had) {
      sqlite.prepare("DELETE FROM cjis_flags WHERE ticket_id=?").run(t.id);
      commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${req.user!.name} removed the CJIS mark`, minutes: 0 });
      audit(req.user, "cjis.unflag", `#${t.id}`, req.ip);
    }
    return { ok: true };
  }));
  app.get("/api/cjis/report", agent, wrap((req) => { const r = range(req); return { ...r, rows: cjisRows(r.from, r.to) }; }));
  app.get("/api/export/cjis.csv", agent, (req, res) => {
    try {
      const r = range(req);
      audit(req.user, "cjis.report", `${r.from} to ${r.to}`, req.ip);
      res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="cjis-tickets-${r.from}-to-${r.to}.csv"`);
      res.send("\ufeff" + toCsv(["Ticket", "Subject", "System", "Status", "Marked by", "Marked at", "Requester", "Requester email", "Assignee", "Worked on by", "Created", "Resolved"], cjisRows(r.from, r.to).map((x) => [x.ticket, x.subject, x.system, x.status, x.flaggedBy, x.flaggedAt, x.requester, x.requesterEmail, x.assignee, x.workedBy, x.created, x.resolved])));
    } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); }
  });
}
