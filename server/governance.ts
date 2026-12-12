// Reporting and governance: CSV exports, scheduled report emails, cost per ticket and department,
// records retention with legal holds, and backup and restore.
import { hiddenIds, notHidden } from "./visibility";
import express, { type Express, type RequestHandler, type Response } from "express";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { KEY_FILE } from "./secrets";
import { sqlite, DATA_DIR, ticketStore, userStore, getSettings, now } from "./storage";
import { sendMail, layout, mailReady, esc, appLink } from "./mailer";
import { audit } from "./audit";
import { every, lastRun, markRun, localDate } from "./jobs";
import { managerSummary } from "./manager";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ticket_costs (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, cents INTEGER NOT NULL, note TEXT NOT NULL, by_name TEXT NOT NULL, created TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ticket_costs_ticket ON ticket_costs(ticket_id);
CREATE TABLE IF NOT EXISTS legal_holds (ticket_id INTEGER PRIMARY KEY, reason TEXT NOT NULL, held_by TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS report_schedules (id INTEGER PRIMARY KEY, name TEXT NOT NULL, report TEXT NOT NULL, cadence TEXT NOT NULL, recipients TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, last_sent TEXT);`);
for (const col of ["day INTEGER", "hour INTEGER NOT NULL DEFAULT 7", "last_error TEXT", "last_attempt TEXT"]) { try { sqlite.exec(`ALTER TABLE report_schedules ADD COLUMN ${col}`); } catch { /* already there */ } }
if (!(sqlite.prepare("PRAGMA table_info(ticket_costs)").all() as { name: string }[]).some((c) => c.name === "category")) sqlite.exec("ALTER TABLE ticket_costs ADD COLUMN category TEXT NOT NULL DEFAULT 'other'");

const err = (status: number, message: string) => Object.assign(new Error(message), { status });
export const getCfg = (k: string, d: number) => { const r = sqlite.prepare("SELECT v FROM auto_config WHERE k=?").get(k) as { v: string } | undefined; return r ? Number(JSON.parse(r.v)) : d; };
export const setCfg = (k: string, v: number) => sqlite.prepare("INSERT INTO auto_config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, JSON.stringify(v));
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31");

/** CSV cell with protection against spreadsheet formulas in user-typed text. */
const cell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

function range(q: { from?: unknown; to?: unknown }, defDays = 30) {
  const to = q.to ? dateStr.parse(String(q.to)) : localDate();
  const from = q.from ? dateStr.parse(String(q.from)) : localDate(new Date(Date.now() - defDays * 86400000));
  if (from > to) throw err(400, "from: The start must be before the end");
  return { from, to, a: new Date(from + "T00:00:00").toISOString(), b: new Date(to + "T23:59:59.999").toISOString() };
}

type TRow = { id: number; subject: string; status: string; priority: string; type: string; category: string; team: string; department: string; requester_email: string; assignee: string | null; created_at: string; resolved_at: string | null; first_response_at: string | null; first_response_due: string | null; resolution_due: string | null; minutes: number };
const ticketRows = (a: string, b: string) => sqlite.prepare(`SELECT t.id,t.subject,t.status,t.priority,t.type,t.category,t.team,t.department,t.requester_email,u.name AS assignee,t.created_at,t.resolved_at,t.first_response_at,t.first_response_due,t.resolution_due,
  COALESCE((SELECT SUM(minutes) FROM comments c WHERE c.ticket_id=t.id),0) AS minutes FROM tickets t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.created_at>=? AND t.created_at<=? ORDER BY t.id`).all(a, b) as TRow[];

export function costReport(a: string, b: string) {
  const rate = getCfg("laborRateCents", 0);
  const by = new Map<string, { department: string; tickets: number; minutes: number; labor: number; parts: number; purchases: number }>();
  const get = (d: string) => { const k = d || "(none)"; if (!by.has(k)) by.set(k, { department: k, tickets: 0, minutes: 0, labor: 0, parts: 0, purchases: 0 }); return by.get(k)!; };
  for (const t of ticketRows(a, b)) { const r = get(t.department); r.tickets++; r.minutes += t.minutes; r.labor += Math.round((t.minutes / 60) * rate); }
  for (const r of sqlite.prepare("SELECT t.department d, SUM(c.cents) s FROM ticket_costs c JOIN tickets t ON t.id=c.ticket_id WHERE t.created_at>=? AND t.created_at<=? GROUP BY t.department").all(a, b) as { d: string; s: number }[]) get(r.d).parts += r.s;
  for (const r of sqlite.prepare("SELECT t.department d, SUM(p.cents) s FROM purchase_approvals p JOIN tickets t ON t.id=p.ticket WHERE p.kind='purchase' AND p.status='Approved' AND t.created_at>=? AND t.created_at<=? GROUP BY t.department").all(a, b) as { d: string; s: number }[]) get(r.d).purchases += r.s;
  const rows = Array.from(by.values()).map((r) => { const total = r.labor + r.parts + r.purchases; return { ...r, total, perTicket: r.tickets ? Math.round(total / r.tickets) : 0 }; }).sort((x, y) => y.total - x.total);
  const sum = rows.reduce((s, r) => ({ tickets: s.tickets + r.tickets, total: s.total + r.total }), { tickets: 0, total: 0 });
  return { laborRateCents: rate, rows, totals: { ...sum, perTicket: sum.tickets ? Math.round(sum.total / sum.tickets) : 0 } };
}
const money = (c: number) => `$${(c / 100).toFixed(2)}`;

function slaSummary(rows: TRow[]) {
  const resp = rows.filter((t) => t.first_response_due);
  const respMet = resp.filter((t) => t.first_response_at && t.first_response_at <= t.first_response_due!).length;
  const reso = rows.filter((t) => t.resolution_due && t.resolved_at);
  const resoMet = reso.filter((t) => t.resolved_at! <= t.resolution_due!).length;
  return { tickets: rows.length, responseMet: respMet, responseTotal: resp.length, resolutionMet: resoMet, resolutionTotal: reso.length };
}

function reportEmail(report: string, from: string, to: string): { subject: string; lines: string[]; link?: string; label?: string } {
  if (report === "manager") {
    const days = Math.max(7, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
    const m = managerSummary(days), c = m.current, pv = m.previous;
    const pc = (n: number | null) => (n === null ? "none yet" : `${n}%`);
    return { subject: `Manager summary, last ${days} days`, lines: [
      ...m.highlights,
      `Open now: ${m.backlog.open} (${m.backlog.unassigned} unassigned, ${m.backlog.urgent} urgent, ${m.backlog.breached} past deadline).`,
      `Created: ${c.created} (before: ${pv.created}). Resolved: ${c.resolved} (before: ${pv.resolved}).`,
      `Resolved on time: ${pc(c.resolutionSla)} (before: ${pc(pv.resolutionSla)}). First response on time: ${pc(c.responseSla)}.`,
      `Satisfaction: ${pc(c.satisfaction)} from ${c.ratings} rating${c.ratings === 1 ? "" : "s"}.`,
      ...(m.backlog.oldest.length ? ["Oldest open tickets:", ...m.backlog.oldest.map((t) => `#${t.id} ${t.subject} (${t.priority}, ${t.assignee ?? "unassigned"}, ${t.ageDays} days)`)] : []),
    ], link: "/manager", label: "Open manager dashboard" };
  }
  if (report === "overdue") {
    const open = sqlite.prepare(`SELECT t.id,t.subject,t.priority,u.name AS assignee,t.resolution_due FROM tickets t LEFT JOIN users u ON u.id=t.assignee_id
      WHERE t.merged_into IS NULL AND t.status NOT IN ('resolved','closed') AND t.sla_paused_at IS NULL AND t.resolution_due IS NOT NULL AND t.resolution_due<?${notHidden(null, "t.id")} ORDER BY t.resolution_due LIMIT 25`).all(new Date().toISOString()) as { id: number; subject: string; priority: string; assignee: string | null }[];
    return { subject: `Overdue tickets: ${open.length}`, lines: open.length ? [`${open.length} open ticket${open.length === 1 ? " is" : "s are"} past the resolution deadline.`, ...open.map((t) => `#${t.id} ${t.subject} (${t.priority}, ${t.assignee ?? "unassigned"})`)] : ["No open tickets are past their deadline."], link: "/tickets", label: "Open tickets" };
  }
  const { a, b } = range({ from, to });
  if (report === "costs") {
    const c = costReport(a, b);
    return { subject: `Cost report ${from} to ${to}`, lines: [`${c.totals.tickets} tickets, total ${money(c.totals.total)}, ${money(c.totals.perTicket)} per ticket.`, ...c.rows.slice(0, 15).map((r) => `${r.department}: ${r.tickets} tickets, ${money(r.total)} (${money(r.perTicket)} each)`)] };
  }
  const rows = ticketRows(a, b);
  if (report === "sla") {
    const s = slaSummary(rows);
    const pc = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "n/a");
    return { subject: `SLA report ${from} to ${to}`, lines: [`${s.tickets} tickets opened.`, `First response on time: ${s.responseMet} of ${s.responseTotal} (${pc(s.responseMet, s.responseTotal)}).`, `Resolved on time: ${s.resolutionMet} of ${s.resolutionTotal} (${pc(s.resolutionMet, s.resolutionTotal)}).`] };
  }
  const byStatus = new Map<string, number>(); for (const t of rows) byStatus.set(t.status, (byStatus.get(t.status) ?? 0) + 1);
  return { subject: `Ticket summary ${from} to ${to}`, lines: [`${rows.length} tickets opened.`, ...Array.from(byStatus).map(([s, n]) => `${s}: ${n}`)] };
}

async function sendSchedule(s: { id: number; name: string; report: string; recipients: string }, from: string, to: string) {
  if (!mailReady()) throw err(409, "Email sending is not turned on, so reports cannot be emailed");
  const m = reportEmail(s.report, from, to);
  const link = appLink(m.link ?? "/reports");
  const r = await sendMail(JSON.parse(s.recipients), m.subject, layout(s.name, m.lines, link ? { href: link, label: m.label ?? "Open reports" } : undefined, m.link ? "" : "CSV exports are on the Reports page."), "scheduled-report");
  if (r !== "sent") throw err(502, "The report email could not be sent");
}

// ---------------------------------------------------------------- retention
export function retentionCandidates(days = getCfg("retentionDays", 0)) {
  if (days <= 0) return [] as number[];
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const rows = sqlite.prepare(`SELECT t.id FROM tickets t WHERE t.status IN ('resolved','closed') AND COALESCE(t.resolved_at,t.updated_at)<? AND t.id NOT IN (SELECT ticket_id FROM legal_holds)
    AND t.id NOT IN (SELECT merged_into FROM tickets WHERE merged_into IS NOT NULL AND (status NOT IN ('resolved','closed') OR id IN (SELECT ticket_id FROM legal_holds)))
    AND t.id NOT IN (SELECT ticket_id FROM project_tickets p JOIN projects pr ON pr.id=p.project_id WHERE pr.status NOT IN ('done','cancelled'))`).all(cutoff) as { id: number }[];
  return rows.map((r) => r.id);
}

export function purgeTickets(ids: number[]) {
  if (!ids.length) return 0;
  const att = path.join(DATA_DIR, "attachments");
  const marks = ids.map(() => "?").join(",");
  const files = sqlite.prepare(`SELECT stored FROM attachments WHERE ticket_id IN (${marks})`).all(...ids) as { stored: string }[];
  const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
  sqlite.transaction(() => {
    sqlite.pragma("defer_foreign_keys = ON");
    if (tables.includes("workflow_tasks") && tables.includes("workflow_runs")) sqlite.prepare(`DELETE FROM workflow_tasks WHERE run IN (SELECT id FROM workflow_runs WHERE ticket IN (${marks}))`).run(...ids);
    sqlite.prepare(`UPDATE projects SET source_ticket=NULL WHERE source_ticket IN (${marks})`).run(...ids);
    for (const t of tables) {
      if (t === "tickets") continue;
      const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
      for (const col of ["ticket_id", "ticket", "origin_ticket"]) if (cols.includes(col)) sqlite.prepare(`DELETE FROM ${t} WHERE ${col} IN (${marks})`).run(...ids);
    }
    sqlite.prepare(`UPDATE tickets SET merged_into=NULL WHERE merged_into IN (${marks})`).run(...ids);
    sqlite.prepare(`DELETE FROM tickets WHERE id IN (${marks})`).run(...ids);
  })();
  for (const f of files) fs.rmSync(path.join(att, path.basename(f.stored)), { force: true });
  return ids.length;
}

// ---------------------------------------------------------------- backup
const MAX_RESTORE = Number(process.env.RESTORE_MAX_MB || 500) * 1024 * 1024;
const staged = () => fs.existsSync(path.join(DATA_DIR, "restore.pending", "helpdesk.db"));

export function registerGovernance(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const wrap = (fn: (req: express.Request, res: Response) => unknown): RequestHandler => async (req, res) => {
    try { const r = await fn(req, res); if (r !== undefined && !res.headersSent) res.json(r); }
    catch (e) { if (!res.headersSent) res.status((e as { status?: number }).status ?? ((e as Error).name === "ZodError" ? 400 : 500)).json({ message: (e as Error).name === "ZodError" ? "Use dates like 2027-01-31" : (e as Error).message }); }
  };
  const csv = (res: Response, name: string, text: string) => { res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="${name}"`); res.send("\ufeff" + text); };

  // exports
  app.get("/api/export/tickets.csv", agent, wrap((req, res) => {
    const { from, to, a, b } = range(req.query);
    const hid = new Set(hiddenIds(req.user));
    csv(res, `tickets-${from}-to-${to}.csv`, toCsv(["Ticket", "Subject", "Status", "Priority", "Type", "Category", "Team", "Department", "Requester", "Assignee", "Opened", "Resolved", "Minutes logged", "First response on time", "Resolved on time"],
      ticketRows(a, b).filter((t) => !hid.has(t.id)).map((t) => [t.id, t.subject, t.status, t.priority, t.type, t.category, t.team, t.department, t.requester_email, t.assignee ?? "", t.created_at, t.resolved_at ?? "", t.minutes,
        t.first_response_due ? (t.first_response_at && t.first_response_at <= t.first_response_due ? "yes" : "no") : "", t.resolution_due && t.resolved_at ? (t.resolved_at <= t.resolution_due ? "yes" : "no") : ""])));
  }));
  app.get("/api/export/costs.csv", agent, wrap((req, res) => {
    const { from, to, a, b } = range(req.query);
    const c = costReport(a, b);
    csv(res, `costs-${from}-to-${to}.csv`, toCsv(["Department", "Tickets", "Minutes", "Labor", "Parts and other", "Approved purchases", "Total", "Per ticket"], c.rows.map((r) => [r.department, r.tickets, r.minutes, money(r.labor), money(r.parts), money(r.purchases), money(r.total), money(r.perTicket)])));
  }));
  app.get("/api/reports/costs", agent, wrap((req) => { const { from, to, a, b } = range(req.query); return { from, to, ...costReport(a, b) }; }));
  app.get("/api/reports/sla", agent, wrap((req) => { const { from, to, a, b } = range(req.query); return { from, to, ...slaSummary(ticketRows(a, b)) }; }));

  // costs on tickets
  app.get("/api/tickets/:id/costs", agent, wrap((req) => sqlite.prepare("SELECT id,cents,note,by_name AS byName,created,category FROM ticket_costs WHERE ticket_id=? ORDER BY id").all(Number(req.params.id))));
  app.post("/api/tickets/:id/costs", agent, wrap((req) => {
    const t = ticketStore.raw(Number(req.params.id)); if (!t) throw err(404, "Ticket not found");
    const b = z.object({ dollars: z.number().min(0.01).max(1_000_000), note: z.string().trim().min(2, "Say what the cost was for").max(200), category: z.enum(["hardware", "software", "services", "other"]).default("other") }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".")}: ${b.error.issues[0].message}`);
    sqlite.prepare("INSERT INTO ticket_costs(ticket_id,cents,note,by_name,created,category) VALUES(?,?,?,?,?,?)").run(t.id, Math.round(b.data.dollars * 100), b.data.note, req.user!.name, now(), b.data.category);
    return sqlite.prepare("SELECT id,cents,note,by_name AS byName,created,category FROM ticket_costs WHERE ticket_id=? ORDER BY id").all(t.id);
  }));
  app.delete("/api/costs/:id", admin, wrap((req) => { if (!sqlite.prepare("DELETE FROM ticket_costs WHERE id=?").run(Number(req.params.id)).changes) throw err(404, "Cost not found"); return { ok: true }; }));

  // governance settings
  app.get("/api/governance", agent, wrap(() => ({ laborRateCents: getCfg("laborRateCents", 0), retentionDays: getCfg("retentionDays", 0), eligible: retentionCandidates().length, holds: (sqlite.prepare("SELECT COUNT(*) n FROM legal_holds").get() as { n: number }).n })));
  app.put("/api/governance", admin, wrap((req) => {
    const b = z.object({ laborRateCents: z.number().int().min(0).max(100000).optional(), retentionDays: z.number().int().min(0).max(36500).optional() }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".")}: ${b.error.issues[0].message}`);
    if (b.data.retentionDays !== undefined && b.data.retentionDays > 0 && b.data.retentionDays < 30) throw err(400, "retentionDays: Keep records at least 30 days, or use 0 to keep them forever");
    for (const [k, v] of Object.entries(b.data)) if (v !== undefined) setCfg(k, v);
    audit(req.user, "governance.config", JSON.stringify(b.data), req.ip);
    return { laborRateCents: getCfg("laborRateCents", 0), retentionDays: getCfg("retentionDays", 0), eligible: retentionCandidates().length };
  }));
  app.get("/api/holds", agent, wrap((req) => { const hid = new Set(hiddenIds(req.user)); return (sqlite.prepare("SELECT h.ticket_id AS ticketId,h.reason,h.held_by AS heldBy,h.created,t.subject FROM legal_holds h LEFT JOIN tickets t ON t.id=h.ticket_id ORDER BY h.created DESC").all() as { ticketId: number }[]).filter((h) => !hid.has(h.ticketId)); }));
  app.post("/api/tickets/:id/hold", admin, wrap((req) => {
    const t = ticketStore.raw(Number(req.params.id)); if (!t) throw err(404, "Ticket not found");
    const b = z.object({ reason: z.string().trim().min(3, "Enter a reason").max(300) }).safeParse(req.body);
    if (!b.success) throw err(400, `reason: ${b.error.issues[0].message}`);
    sqlite.prepare("INSERT INTO legal_holds(ticket_id,reason,held_by,created) VALUES(?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET reason=excluded.reason").run(t.id, b.data.reason, req.user!.name, now());
    audit(req.user, "hold.add", `ticket #${t.id}: ${b.data.reason}`, req.ip);
    return { ok: true };
  }));
  app.delete("/api/tickets/:id/hold", admin, wrap((req) => { sqlite.prepare("DELETE FROM legal_holds WHERE ticket_id=?").run(Number(req.params.id)); audit(req.user, "hold.remove", `ticket #${req.params.id}`, req.ip); return { ok: true }; }));
  app.get("/api/tickets/:id/hold", agent, wrap((req) => sqlite.prepare("SELECT reason,held_by AS heldBy,created FROM legal_holds WHERE ticket_id=?").get(Number(req.params.id)) ?? null));
  app.post("/api/governance/retention/run", admin, wrap((req) => {
    if (req.body?.confirm !== true) throw err(400, "confirm: Send confirm true to delete the expired tickets");
    const ids = retentionCandidates(); const n = purgeTickets(ids);
    audit(req.user, "retention.purge", `${n} tickets`, req.ip);
    return { deleted: n };
  }));
  every(3600000, "retention", () => {
    const today = localDate();
    if (new Date().getHours() !== 2 || lastRun("retention")?.startsWith(today) || getCfg("retentionDays", 0) <= 0) return;
    markRun("retention", `${today}T02:00:00.000Z`);
    const n = purgeTickets(retentionCandidates());
    if (n) { audit(null, "retention.purge", `${n} tickets (scheduled)`, ""); console.log(`[retention] removed ${n} expired tickets`); }
  }, 50000);

  // scheduled reports
  const sched = z.object({ name: z.string().trim().min(2).max(80), report: z.enum(["tickets", "sla", "costs", "manager", "overdue"]), cadence: z.enum(["weekly", "monthly"]), day: z.number().int().min(0).max(28).nullish(), hour: z.number().int().min(0).max(23).default(7), recipients: z.array(z.string().email()).min(1).max(20), active: z.boolean().default(true) });
  const sView = (r: { id: number; name: string; report: string; cadence: string; recipients: string; active: number; last_sent: string | null; day: number | null; hour: number; last_error: string | null }) => ({ id: r.id, name: r.name, report: r.report, cadence: r.cadence, day: r.day ?? (r.cadence === "weekly" ? 1 : 1), hour: r.hour ?? 7, recipients: JSON.parse(r.recipients), active: !!r.active, lastSent: r.last_sent, lastError: r.last_error });
  app.get("/api/report-schedules", agent, wrap(() => (sqlite.prepare("SELECT * FROM report_schedules ORDER BY id").all() as any[]).map(sView)));
  const save = (id: number | null): RequestHandler => wrap((req) => {
    const b = sched.safeParse(req.body); if (!b.success) throw err(400, `${b.error.issues[0].path.join(".")}: ${b.error.issues[0].message}`);
    if (id && !sqlite.prepare("SELECT 1 FROM report_schedules WHERE id=?").get(id)) throw err(404, "Schedule not found");
    const v = b.data;
    const day = v.day ?? 1;
    if (v.cadence === "weekly" && day > 6) throw err(400, "day: pick a weekday from 0 (Sunday) to 6 (Saturday)");
    if (v.cadence === "monthly" && day < 1) throw err(400, "day: pick a day of the month from 1 to 28");
    const rid = id ?? Number(sqlite.prepare("INSERT INTO report_schedules(name,report,cadence,recipients,active,day,hour) VALUES(?,?,?,?,?,?,?)").run(v.name, v.report, v.cadence, JSON.stringify(v.recipients), v.active ? 1 : 0, day, v.hour).lastInsertRowid);
    if (id) sqlite.prepare("UPDATE report_schedules SET name=?,report=?,cadence=?,recipients=?,active=?,day=?,hour=? WHERE id=?").run(v.name, v.report, v.cadence, JSON.stringify(v.recipients), v.active ? 1 : 0, day, v.hour, id);
    return sView(sqlite.prepare("SELECT * FROM report_schedules WHERE id=?").get(rid) as any);
  });
  app.post("/api/report-schedules", admin, (req, res, next) => save(null)(req, res, next));
  app.put("/api/report-schedules/:id", admin, (req, res, next) => save(Number(req.params.id))(req, res, next));
  app.delete("/api/report-schedules/:id", admin, wrap((req) => { sqlite.prepare("DELETE FROM report_schedules WHERE id=?").run(Number(req.params.id)); return { ok: true }; }));
  app.post("/api/report-schedules/:id/send", admin, wrap(async (req) => {
    const s = sqlite.prepare("SELECT * FROM report_schedules WHERE id=?").get(Number(req.params.id)) as any; if (!s) throw err(404, "Schedule not found");
    const to = localDate(), from = localDate(new Date(Date.now() - (s.cadence === "weekly" ? 7 : 30) * 86400000));
    try { await sendSchedule(s, from, to); } catch (e) { sqlite.prepare("UPDATE report_schedules SET last_error=? WHERE id=?").run((e as Error).message.slice(0, 200), s.id); throw e; }
    sqlite.prepare("UPDATE report_schedules SET last_sent=?,last_error=NULL WHERE id=?").run(now(), s.id);
    return { ok: true };
  }));
  every(900000, "report-schedules", async () => {
    const d = new Date(), today = localDate();
    for (const s of sqlite.prepare("SELECT * FROM report_schedules WHERE active=1").all() as any[]) {
      if (d.getHours() !== (s.hour ?? 7)) continue;
      const day = s.day ?? 1;
      const due = s.cadence === "weekly" ? d.getDay() === day : d.getDate() === day;
      if (!due || s.last_sent?.startsWith(today) || s.last_attempt === today) continue;
      const to = localDate(new Date(Date.now() - 86400000));
      const from = s.cadence === "weekly" ? localDate(new Date(Date.now() - 7 * 86400000)) : localDate(new Date(d.getFullYear(), d.getMonth() - 1, 1));
      sqlite.prepare("UPDATE report_schedules SET last_attempt=? WHERE id=?").run(today, s.id);
      try { await sendSchedule(s, from, to); sqlite.prepare("UPDATE report_schedules SET last_sent=?,last_error=NULL WHERE id=?").run(now(), s.id); }
      catch (e) { sqlite.prepare("UPDATE report_schedules SET last_error=? WHERE id=?").run((e as Error).message.slice(0, 200), s.id); console.warn("[reports]", (e as Error).message); }
    }
  }, 55000);

  // backup and restore
  app.get("/api/backup", admin, async (req, res) => {
    const stage = fs.mkdtempSync(path.join(DATA_DIR, "backup-"));
    const cleanup = () => fs.rmSync(stage, { recursive: true, force: true });
    try {
      await sqlite.backup(path.join(stage, "helpdesk.db"));
      // The encryption key travels with the backup so a restore on a new server can read the saved secrets.
      const keyFile = path.join(DATA_DIR, KEY_FILE);
      const hasKey = fs.existsSync(keyFile);
      if (hasKey) fs.copyFileSync(keyFile, path.join(stage, KEY_FILE));
      const stamp = new Date().toISOString().slice(0, 10);
      audit(req.user, "backup.download", "", req.ip);
      res.setHeader("Content-Type", "application/gzip");
      res.setHeader("Content-Disposition", `attachment; filename="helpdesk-backup-${stamp}.tar.gz"`);
      const args = ["-czf", "-", "-C", stage, "helpdesk.db", ...(hasKey ? [KEY_FILE] : []), ...(fs.existsSync(path.join(DATA_DIR, "attachments")) ? ["-C", DATA_DIR, "attachments"] : [])];
      const tar = spawn("tar", args);
      tar.stdout.pipe(res);
      tar.on("error", () => { cleanup(); if (!res.headersSent) res.status(500).json({ message: "The backup tool (tar) is not available on this server" }); else res.end(); });
      tar.on("close", cleanup);
      res.on("close", () => { tar.kill(); });
    } catch (e) { cleanup(); res.status(500).json({ message: (e as Error).message }); }
  });
  app.get("/api/restore", admin, wrap(() => ({ pending: staged(), maxMb: MAX_RESTORE / 1048576 })));
  app.delete("/api/restore", admin, wrap((req) => { fs.rmSync(path.join(DATA_DIR, "restore.pending"), { recursive: true, force: true }); audit(req.user, "restore.cancel", "", req.ip); return { ok: true }; }));
  app.post("/api/restore", admin, express.raw({ type: "application/octet-stream", limit: MAX_RESTORE }), wrap((req) => {
    const raw: unknown = req.body;
    const upload = Buffer.isBuffer(raw) ? Buffer.from(raw) : Buffer.alloc(0);
    const uploadSize = upload.byteLength;
    if (uploadSize === 0) throw err(400, "Upload a backup file made by this app (a .tar.gz)");
    const work = fs.mkdtempSync(path.join(DATA_DIR, "restore-work-"));
    try {
      const file = path.join(work, "in.tar.gz"); fs.writeFileSync(file, upload);
      const list = spawnSync("tar", ["-tvzf", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      if (list.error) throw err(500, "The backup tool (tar) is not available on this server");
      if (list.status !== 0) throw err(400, "That file is not a valid backup archive");
      for (const line of list.stdout.split("\n").filter(Boolean)) {
        const type = line[0]; const name = line.split(/\s+/).slice(5).join(" ").replace(/^\.\//, "");
        if (!["-", "d"].includes(type)) throw err(400, "The backup contains links or special files and was rejected");
        if (name.startsWith("/") || name.split("/").includes("..") || !(name === "helpdesk.db" || name === KEY_FILE || name === "attachments" || name.startsWith("attachments/"))) throw err(400, `The backup contains an unexpected entry: ${name.slice(0, 60)}`);
      }
      const out = path.join(work, "out"); fs.mkdirSync(out);
      const x = spawnSync("tar", ["-xzf", file, "-C", out, "--no-same-owner", "--no-same-permissions"], { encoding: "utf8" });
      if (x.status !== 0) throw err(400, "The backup could not be unpacked");
      const dbPath = path.join(out, "helpdesk.db");
      if (!fs.existsSync(dbPath)) throw err(400, "The backup does not contain helpdesk.db");
      let db: InstanceType<typeof Database>;
      try { db = new Database(dbPath, { readonly: true, fileMustExist: true }); db.pragma("schema_version", { simple: true }); }
      catch { throw err(400, "The backup database could not be opened, so it is not from this app"); }
      try {
        if (db.pragma("integrity_check", { simple: true }) !== "ok") throw err(400, "The backup database failed its integrity check");
        const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
        for (const need of ["users", "tickets", "comments", "settings"]) if (!names.includes(need)) throw err(400, `The backup is missing the ${need} table, so it is not from this app`);
        if ((db.prepare("SELECT COUNT(*) n FROM users WHERE active=1").get() as { n: number }).n < 1) throw err(400, "The backup has no active users, so you could not sign in afterwards");
      } finally { db.close(); }
      const pending = path.join(DATA_DIR, "restore.pending");
      fs.rmSync(pending, { recursive: true, force: true });
      fs.renameSync(out, pending);
      audit(req.user, "restore.stage", `${uploadSize} bytes`, req.ip);
      return { pending: true, message: "The backup was checked and is ready. Restart the app to apply it. Your current data is kept in a before-restore folder." };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }));
}
void userStore; void getSettings; void crypto;
