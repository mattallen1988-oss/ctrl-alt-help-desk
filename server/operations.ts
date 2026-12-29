// Operations features:
// - asset alerts from Snipe-IT (warranty ending, end of life, audit due)
// - recurring tickets (daily checks, monthly patching, yearly renewals)
// - major incident mode (one parent incident, linked reports, one update for everyone)
// - scheduled weekly report by email and Teams
import { differentClients, knownIssueFilter } from "./clients";
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, userStore, getSettings, now } from "./storage";
import { snipeit, snipeConfigured } from "./snipeit";
import { notifyTeams, postTeamsCard } from "./teams";
import { sendMail, layout, appLink, mailReady, esc } from "./mailer";
import { audit } from "./audit";
import { lastRun, markRun, every, localDate, addDays } from "./jobs";

type Actor = { id: number | null; name: string };
type NewTicket = {
  subject: string; description: string; priority: string; type: string; category: string;
  requesterName: string; requesterEmail: string; team?: string; assigneeId?: number | null;
  assetId?: number | null; assetTag?: string | null; assetName?: string | null;
};
export type Flows = {
  createTicket: (input: NewTicket, source: string, actor: Actor) => Promise<{ ticket: { id: number } }>;
  updateTicket: (id: number, patch: { status?: string }, actor: Actor, opts?: { resolvedNote?: string }) => unknown;
};

sqlite.exec(`
CREATE TABLE IF NOT EXISTS asset_alerts (
  asset_id INTEGER NOT NULL, kind TEXT NOT NULL, due TEXT NOT NULL, ticket_id INTEGER NOT NULL, created TEXT NOT NULL,
  PRIMARY KEY(asset_id, kind, due)
);
CREATE TABLE IF NOT EXISTS recurring_tickets (
  id INTEGER PRIMARY KEY, subject TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL,
  team TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'normal', type TEXT NOT NULL DEFAULT 'request',
  assignee_id INTEGER, frequency TEXT NOT NULL, next_run TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  last_ticket INTEGER, last_run TEXT, created_by INTEGER, created TEXT NOT NULL
);`);

const pickCategory = (want: string) => {
  const c = getSettings().categories;
  return c.includes(want) ? want : c[c.length - 1];
};
const validTeam = (t: string) => (getSettings().supportTeams.some((x) => x.name === t) ? t : undefined);

// ---------------------------------------------------------------------------
// Asset alerts
// ---------------------------------------------------------------------------
export async function runAssetAlerts(flows: Flows) {
  const s = getSettings(), cfg = s.assetAlerts;
  const result = { checked: 0, opened: [] as number[] };
  if (!snipeConfigured() || (!cfg.warrantyDays && !cfg.eolDays && !cfg.auditDue && !cfg.returnsDue && !cfg.licenseDays)) return result;
  const today = localDate();
  const assets = await snipeit.assetDates();
  result.checked = assets.length;
  const seen = sqlite.prepare("SELECT 1 FROM asset_alerts WHERE asset_id=? AND kind=? AND due=?");
  const team = validTeam(cfg.team);
  const open = async (a: (typeof assets)[number], kind: string, due: string, subject: string, description: string) => {
    if (seen.get(a.id, kind, due)) return;
    const { ticket } = await flows.createTicket(
      { subject: subject.slice(0, 200), description, priority: "low", type: "request", category: pickCategory("Hardware"), requesterName: "Snipe-IT", requesterEmail: "", team, assetId: a.id, assetTag: a.assetTag, assetName: a.name },
      "snipe-it",
      { id: null, name: "Snipe-IT alerts" },
    );
    sqlite.prepare("INSERT INTO asset_alerts(asset_id,kind,due,ticket_id,created) VALUES(?,?,?,?,?)").run(a.id, kind, due, ticket.id, now());
    result.opened.push(ticket.id);
  };
  const who = (a: (typeof assets)[number]) => (a.assignedTo ? `\nAssigned to: ${a.assignedTo}` : "\nNot assigned to anyone.");
  for (const a of assets) {
    if (cfg.warrantyDays && a.warranty && a.warranty >= today && a.warranty <= addDays(today, cfg.warrantyDays))
      await open(a, "warranty", a.warranty, `Warranty ends ${a.warranty}: ${a.assetTag} ${a.name}`, `The warranty for ${a.assetTag} (${a.name}) ends on ${a.warranty}. Decide whether to extend it, replace the device, or let it lapse.${who(a)}\n${a.url}`);
    if (cfg.eolDays && a.eol && a.eol >= today && a.eol <= addDays(today, cfg.eolDays))
      await open(a, "eol", a.eol, `End of life ${a.eol}: ${a.assetTag} ${a.name}`, `${a.assetTag} (${a.name}) reaches end of life on ${a.eol}. Plan the replacement and budget.${who(a)}\n${a.url}`);
  }
  // Audits come due in batches, so they share one weekly ticket instead of one per asset
  if (cfg.auditDue) {
    const due = assets.filter((a) => a.audit && a.audit <= today);
    const week = `${today.slice(0, 4)}-W${String(Math.ceil((new Date(today + "T12:00:00").getTime() - new Date(today.slice(0, 4) + "-01-01T12:00:00").getTime()) / 6048e5 + 1)).padStart(2, "0")}`;
    if (due.length && !seen.get(0, "audit", week)) {
      const lines = due.slice(0, 300).map((a) => `- ${a.assetTag} ${a.name} (audit due ${a.audit})${a.assignedTo ? `, ${a.assignedTo}` : ""}`);
      const { ticket } = await flows.createTicket(
        { subject: `Assets due for audit: ${due.length}`, description: `These assets are due or overdue for a physical audit in Snipe-IT. Audit each one in Snipe-IT (Assets > Audit), then resolve this ticket.\n\n${lines.join("\n")}${due.length > 300 ? `\n...and ${due.length - 300} more` : ""}`, priority: "low", type: "request", category: pickCategory("Hardware"), requesterName: "Snipe-IT", requesterEmail: "", team },
        "snipe-it",
        { id: null, name: "Snipe-IT alerts" },
      );
      sqlite.prepare("INSERT INTO asset_alerts(asset_id,kind,due,ticket_id,created) VALUES(0,'audit',?,?,?)").run(week, ticket.id, now());
      result.opened.push(ticket.id);
    }
  }
  // Equipment that should have come back by now: one weekly list, like audits
  if (cfg.returnsDue) {
    const late = assets.filter((a) => a.assignedTo && a.returnBy && a.returnBy < today).sort((x, y) => x.returnBy.localeCompare(y.returnBy));
    const week = `${today.slice(0, 4)}-W${String(Math.ceil((new Date(today + "T12:00:00").getTime() - new Date(today.slice(0, 4) + "-01-01T12:00:00").getTime()) / 6048e5 + 1)).padStart(2, "0")}`;
    if (late.length && !seen.get(0, "returns", week)) {
      const lines = late.slice(0, 300).map((a) => `- ${a.assetTag} ${a.name}: with ${a.assignedTo}, was due back ${a.returnBy}`);
      const { ticket } = await flows.createTicket(
        { subject: `Equipment overdue for return: ${late.length}`, description: `Snipe-IT shows these assets still checked out after their expected check-in date. Contact each person, then check the asset in or move the date in Snipe-IT, and resolve this ticket.\n\n${lines.join("\n")}${late.length > 300 ? `\n...and ${late.length - 300} more` : ""}`, priority: "low", type: "request", category: pickCategory("Hardware"), requesterName: "Snipe-IT", requesterEmail: "", team },
        "snipe-it",
        { id: null, name: "Snipe-IT alerts" },
      );
      sqlite.prepare("INSERT INTO asset_alerts(asset_id,kind,due,ticket_id,created) VALUES(0,'returns',?,?,?)").run(week, ticket.id, now());
      result.opened.push(ticket.id);
    }
  }
  // Software licenses about to expire: one ticket per license and expiry date
  if (cfg.licenseDays) {
    for (const l of await snipeit.licenseDates()) {
      if (!l.expires || l.expires < today || l.expires > addDays(today, cfg.licenseDays) || seen.get(l.id, "license", l.expires)) continue;
      const { ticket } = await flows.createTicket(
        { subject: `License expires ${l.expires}: ${l.name}`.slice(0, 200), description: `The Snipe-IT license "${l.name}" (${l.seats} seat${l.seats === 1 ? "" : "s"}) expires on ${l.expires}. Renew it, replace it, or confirm it is no longer needed.\n${l.url}`, priority: "low", type: "request", category: pickCategory("Software"), requesterName: "Snipe-IT", requesterEmail: "", team },
        "snipe-it",
        { id: null, name: "Snipe-IT alerts" },
      );
      sqlite.prepare("INSERT INTO asset_alerts(asset_id,kind,due,ticket_id,created) VALUES(?,?,?,?,?)").run(l.id, "license", l.expires, ticket.id, now());
      result.opened.push(ticket.id);
    }
  }
  markRun("asset-alerts");
  return result;
}

// ---------------------------------------------------------------------------
// Recurring tickets
// ---------------------------------------------------------------------------
const FREQ = ["daily", "weekdays", "weekly", "monthly", "quarterly", "yearly"] as const;
export function advance(date: string, f: string) {
  const d = new Date(date + "T12:00:00");
  if (f === "daily") d.setDate(d.getDate() + 1);
  else if (f === "weekdays") {
    do d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6);
  } else if (f === "weekly") d.setDate(d.getDate() + 7);
  else {
    const months = f === "monthly" ? 1 : f === "quarterly" ? 3 : 12;
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    // Keep the 31st as the last day of shorter months
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  return localDate(d);
}
const recurringSchema = z.object({
  subject: z.string().trim().min(3).max(200),
  description: z.string().trim().max(5000).default(""),
  category: z.string().trim().min(1).max(60),
  team: z.string().trim().max(60).default(""),
  priority: z.enum(["low", "normal", "high", "critical"]).default("normal"),
  type: z.enum(["incident", "request"]).default("request"),
  assigneeId: z.number().int().positive().nullable().default(null),
  frequency: z.enum(FREQ),
  nextRun: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  active: z.boolean().default(true),
});
type Recurring = { id: number; subject: string; description: string; category: string; team: string; priority: string; type: string; assignee_id: number | null; frequency: string; next_run: string; active: number; last_ticket: number | null; last_run: string | null };
const recView = (r: Recurring) => ({ id: r.id, subject: r.subject, description: r.description, category: r.category, team: r.team, priority: r.priority, type: r.type, assigneeId: r.assignee_id, assigneeName: r.assignee_id ? userStore.get(r.assignee_id)?.name ?? null : null, frequency: r.frequency, nextRun: r.next_run, active: !!r.active, lastTicket: r.last_ticket, lastRun: r.last_run });

async function openRecurring(flows: Flows, r: Recurring, actor: Actor) {
  const assignee = r.assignee_id && userStore.get(r.assignee_id)?.active ? r.assignee_id : null;
  const { ticket } = await flows.createTicket(
    { subject: r.subject, description: r.description || r.subject, priority: r.priority, type: r.type, category: pickCategory(r.category), requesterName: "Scheduled", requesterEmail: "", team: validTeam(r.team), assigneeId: assignee },
    "recurring",
    actor,
  );
  sqlite.prepare("UPDATE recurring_tickets SET last_ticket=?, last_run=? WHERE id=?").run(ticket.id, now(), r.id);
  return ticket.id;
}

export async function runRecurring(flows: Flows) {
  const today = localDate();
  const due = sqlite.prepare("SELECT * FROM recurring_tickets WHERE active=1 AND next_run<=?").all(today) as Recurring[];
  const opened: number[] = [];
  for (const r of due) {
    // Move the date first so a crash cannot open the same ticket twice. Missed runs are skipped, not stacked.
    let next = advance(r.next_run, r.frequency);
    while (next <= today) next = advance(next, r.frequency);
    const moved = sqlite.prepare("UPDATE recurring_tickets SET next_run=? WHERE id=? AND next_run=?").run(next, r.id, r.next_run);
    if (!moved.changes) continue;
    opened.push(await openRecurring(flows, r, { id: null, name: "Recurring schedule" }));
  }
  return opened;
}

// ---------------------------------------------------------------------------
// Weekly report
// ---------------------------------------------------------------------------
export function weeklySummary() {
  const r = ticketStore.report(7);
  const one = (q: string, ...a: unknown[]) => (sqlite.prepare(q).get(...a) as { c: number }).c;
  const open = one("SELECT COUNT(*) c FROM tickets WHERE merged_into IS NULL AND status IN ('new','open','pending')");
  const unassigned = one("SELECT COUNT(*) c FROM tickets WHERE merged_into IS NULL AND status IN ('new','open','pending') AND assignee_id IS NULL");
  const overdue = one("SELECT COUNT(*) c FROM tickets WHERE merged_into IS NULL AND status IN ('new','open') AND resolution_due IS NOT NULL AND resolution_due < ?", now());
  const pct = (m: number, t: number) => (t ? `${Math.round((m / t) * 100)}%` : "n/a");
  return {
    lines: [
      ["Created", String(r.created)],
      ["Resolved", String(r.resolved)],
      ["Open now", String(open)],
      ["Unassigned", String(unassigned)],
      ["Past resolution target", String(overdue)],
      ["First response on time", pct(r.responseSla.met, r.responseSla.total)],
      ["Resolved on time", pct(r.resolutionSla.met, r.resolutionSla.total)],
      ["Satisfaction (good)", r.csat.total ? `${pct(r.csat.good, r.csat.total)} of ${r.csat.total}` : "No ratings"],
      ["Time logged", `${Math.round(r.minutesLogged / 6) / 10} hours`],
    ] as [string, string][],
    teams: r.byTeam.slice(0, 6) as { name: string; count: number }[],
    categories: r.byCategory.slice(0, 6) as { name: string; count: number }[],
    assets: r.topAssets.slice(0, 5) as { tag: string; name: string; count: number }[],
  };
}

export async function sendWeeklyReport() {
  const s = getSettings(), cfg = s.weeklyReport;
  const sum = weeklySummary();
  const title = `${s.appName}: weekly report`;
  const out = { email: "off" as string, teams: "off" as string };
  if (cfg.emails.length) {
    if (!mailReady()) out.email = "Email sending is not configured";
    else {
      const table = (rows: [string, string][]) => `<table style="border-collapse:collapse;font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#52606d">${esc(k)}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join("")}</table>`;
      const list = (h: string, xs: { name: string; count: number }[]) => (xs.length ? `<h2 style="font-size:15px;margin:20px 0 6px">${esc(h)}</h2>${table(xs.map((x) => [x.name, String(x.count)]))}` : "");
      const reports = appLink("/reports");
      const html = layout(title, ["Last 7 days."], reports ? { href: reports, label: "Open reports" } : undefined).replace(
        "</h1>",
        `</h1>${table(sum.lines)}${list("New tickets by team", sum.teams)}${list("New tickets by category", sum.categories)}${list("Assets with the most tickets", sum.assets.map((a) => ({ name: `${a.tag} ${a.name ?? ""}`, count: a.count })))}`,
      );
      out.email = await sendMail(cfg.emails, title, html, "weekly-report");
    }
  }
  if (cfg.teams) {
    if (!s.teamsWebhookUrl) out.teams = "No Teams channel is set up";
    else
      try {
        await postTeamsCard(
          [
            { type: "TextBlock", text: title, size: "Medium", weight: "Bolder", wrap: true },
            { type: "TextBlock", text: "Last 7 days", isSubtle: true, spacing: "None" },
            { type: "FactSet", facts: sum.lines.map(([title, value]) => ({ title, value })) },
            ...(sum.teams.length ? [{ type: "TextBlock", text: "By team: " + sum.teams.map((t) => `${t.name} ${t.count}`).join(", "), wrap: true, spacing: "Medium" }] : []),
          ],
          appLink("/reports") ? [{ type: "Action.OpenUrl", title: "Open reports", url: appLink("/reports") }] : [],
        );
        out.teams = "sent";
      } catch (e) {
        out.teams = (e as Error).message;
      }
  }
  markRun("weekly-report");
  return out;
}

function weeklyDue() {
  const cfg = getSettings().weeklyReport;
  if (!cfg.enabled) return false;
  const d = new Date();
  if (d.getDay() !== cfg.day || d.getHours() < cfg.hour) return false;
  const last = lastRun("weekly-report");
  return !last || Date.now() - Date.parse(last) > 20 * 3600000;
}

// ---------------------------------------------------------------------------
// Routes and schedules
// ---------------------------------------------------------------------------
export function registerOperations(app: Express, agent: RequestHandler, admin: RequestHandler, flows: Flows) {
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

  // ----- Asset alerts -----
  app.get("/api/ops/asset-alerts", agent, (_req, res) =>
    res.json({ lastRun: lastRun("asset-alerts"), recent: sqlite.prepare("SELECT a.*, t.subject FROM asset_alerts a LEFT JOIN tickets t ON t.id=a.ticket_id ORDER BY a.created DESC LIMIT 20").all() }),
  );
  app.post("/api/ops/asset-alerts/run", admin, async (req, res) => {
    try {
      const r = await runAssetAlerts(flows);
      audit(req.user, "assets.alerts", `Checked ${r.checked} assets, opened ${r.opened.length} ticket(s)`, req.ip);
      res.json(r);
    } catch (e) {
      res.status(502).json({ message: (e as Error).message });
    }
  });

  // ----- Recurring tickets -----
  app.get("/api/recurring", agent, (_req, res) => res.json((sqlite.prepare("SELECT * FROM recurring_tickets ORDER BY active DESC, next_run, id").all() as Recurring[]).map(recView)));
  const saveRecurring = (body: unknown, id?: number) => {
    const b = recurringSchema.safeParse(body);
    if (!b.success) {
      const i = b.error.issues[0];
      throw fail(400, `${i.path.join(".")}: ${i.message}`);
    }
    const d = b.data;
    if (d.team && !validTeam(d.team)) throw fail(400, "Choose a support team from the list");
    if (d.assigneeId && !userStore.get(d.assigneeId)?.active) throw fail(400, "Choose an active agent");
    const vals = [d.subject, d.description, d.category, d.team, d.priority, d.type, d.assigneeId, d.frequency, d.nextRun, d.active ? 1 : 0];
    if (id) {
      const r = sqlite.prepare("UPDATE recurring_tickets SET subject=?,description=?,category=?,team=?,priority=?,type=?,assignee_id=?,frequency=?,next_run=?,active=? WHERE id=?").run(...vals, id);
      if (!r.changes) throw fail(404, "Schedule not found");
      return id;
    }
    return (sqlite.prepare("INSERT INTO recurring_tickets(subject,description,category,team,priority,type,assignee_id,frequency,next_run,active,created) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id").get(...vals, now()) as { id: number }).id;
  };
  app.post("/api/recurring", admin, (req, res, next) => {
    try {
      const id = saveRecurring(req.body);
      audit(req.user, "recurring.create", String(req.body?.subject ?? ""), req.ip);
      res.status(201).json(recView(sqlite.prepare("SELECT * FROM recurring_tickets WHERE id=?").get(id) as Recurring));
    } catch (e) {
      next(e);
    }
  });
  app.put("/api/recurring/:id", admin, (req, res, next) => {
    try {
      const id = saveRecurring(req.body, Number(req.params.id));
      audit(req.user, "recurring.update", String(req.body?.subject ?? ""), req.ip);
      res.json(recView(sqlite.prepare("SELECT * FROM recurring_tickets WHERE id=?").get(id) as Recurring));
    } catch (e) {
      next(e);
    }
  });
  app.delete("/api/recurring/:id", admin, (req, res) => {
    const r = sqlite.prepare("SELECT * FROM recurring_tickets WHERE id=?").get(req.params.id) as Recurring | undefined;
    if (!r) return res.status(404).json({ message: "Schedule not found" });
    sqlite.prepare("DELETE FROM recurring_tickets WHERE id=?").run(r.id);
    audit(req.user, "recurring.delete", r.subject, req.ip);
    res.json({ ok: true });
  });
  // Opens a ticket now without changing the schedule
  app.post("/api/recurring/:id/run", admin, async (req, res) => {
    const r = sqlite.prepare("SELECT * FROM recurring_tickets WHERE id=?").get(req.params.id) as Recurring | undefined;
    if (!r) return res.status(404).json({ message: "Schedule not found" });
    const id = await openRecurring(flows, r, { id: req.user!.id, name: req.user!.name });
    res.json({ ticket: id });
  });

  // ----- Major incidents -----
  const openMajors = () =>
    sqlite.prepare(`SELECT t.id, t.subject, t.major_note AS note, t.created_at AS createdAt, t.status, t.major_public AS pub, t.department,
      (SELECT COUNT(*) FROM tickets c WHERE c.linked_major=t.id) AS linked
      FROM tickets t WHERE t.major=1 AND t.merged_into IS NULL AND t.status NOT IN ('resolved','closed') ORDER BY t.id DESC`).all() as { id: number; subject: string; note: string; createdAt: string; linked: number; pub: number; department: string }[];

  app.get("/api/majors", agent, (req, res) => { const hid = new Set(hiddenIds(req.user)); res.json(openMajors().filter((m: any) => !hid.has(m.id))); });
  app.get("/api/public/known-issues", (req, res) => {
    if (!getSettings().portalEnabled) return res.json([]);
    res.json(openMajors().filter((m) => m.pub === 1 && knownIssueFilter(req)(m.department)).map((m) => ({ id: m.id, message: m.note, since: m.createdAt })));
  });

  app.get("/api/tickets/:id/major", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const linked = sqlite.prepare("SELECT id, subject, status, requester_name AS requesterName, created_at AS createdAt FROM tickets WHERE linked_major=? ORDER BY id").all(t.id);
    const parent = t.linkedMajor ? ticketStore.raw(t.linkedMajor) : undefined;
    res.json({ major: t.major, note: t.majorNote, public: (sqlite.prepare("SELECT major_public p FROM tickets WHERE id=?").get(t.id) as { p: number }).p === 1, linked, parent: parent ? { id: parent.id, subject: parent.subject, status: parent.status } : null });
  });

  app.post("/api/tickets/:id/major", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const pub = req.body?.public !== false;
    const note = (pub ? z.string().trim().min(5).max(500) : z.string().trim().max(500)).safeParse(req.body?.note ?? "");
    if (!note.success) return res.status(400).json({ message: "Write a short public message (at least 5 characters) for the request portal, or turn off Show on the request portal." });
    if (["resolved", "closed"].includes(t.status)) return res.status(400).json({ message: "Reopen the ticket before declaring a major incident." });
    if (t.linkedMajor) sqlite.prepare("UPDATE tickets SET linked_major=NULL WHERE id=?").run(t.id);
    const was = t.major;
    sqlite.prepare("UPDATE tickets SET major=1, major_note=?, major_public=?, priority=CASE WHEN priority IN ('low','normal') THEN 'high' ELSE priority END WHERE id=?").run(note.data, pub ? 1 : 0, t.id);
    ticketStore.update(t.id, {});
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: !pub ? (was ? "Major incident is now internal only. It is not shown on the request portal." : `${req.user!.name} declared a major incident, internal only. It is not shown on the request portal.`) : was ? `Public message updated: ${note.data}` : `${req.user!.name} declared a major incident. Public message: ${note.data}`, minutes: 0 });
    if (!was) notifyTeams(ticketStore.get(t.id)!, "major", { actor: req.user!.name, snippet: note.data || "Internal only, not shown on the request portal" });
    audit(req.user, was ? "major.update" : "major.declare", `#${t.id} ${t.subject}`, req.ip);
    res.json({ ok: true });
  });

  app.delete("/api/tickets/:id/major", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t?.major) return res.status(404).json({ message: "This ticket is not a major incident" });
    const linked = (sqlite.prepare("SELECT COUNT(*) c FROM tickets WHERE linked_major=?").get(t.id) as { c: number }).c;
    sqlite.prepare("UPDATE tickets SET major=0, major_note=NULL WHERE id=?").run(t.id);
    sqlite.prepare("UPDATE tickets SET linked_major=NULL WHERE linked_major=?").run(t.id);
    ticketStore.update(t.id, {});
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `Major incident cancelled${linked ? `. ${linked} linked ticket(s) were unlinked` : ""}`, minutes: 0 });
    audit(req.user, "major.cancel", `#${t.id}`, req.ip);
    res.json({ ok: true });
  });

  // Link this ticket to a major incident (majorId null unlinks)
  app.post("/api/tickets/:id/link-major", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const majorId = req.body?.majorId === null ? null : Number(req.body?.majorId);
    if (majorId !== null) {
      const m = ticketStore.raw(majorId);
      if (!m?.major || m.id === t.id || ["resolved", "closed"].includes(m.status)) return res.status(400).json({ message: "Choose an open major incident" });
      if (t.major) return res.status(400).json({ message: "A major incident cannot be linked to another one" });
      if (differentClients(t, m)) return res.status(409).json({ message: "Those tickets belong to different clients, so they can't be linked. Everyone linked gets the same update." });
    }
    sqlite.prepare("UPDATE tickets SET linked_major=? WHERE id=?").run(majorId, t.id);
    ticketStore.update(t.id, {});
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: majorId ? `Linked to major incident #${majorId}` : `Unlinked from major incident #${t.linkedMajor}`, minutes: 0 });
    if (majorId) commentStore.add({ ticketId: majorId, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `Ticket #${t.id} linked: ${t.subject}`, minutes: 0 });
    res.json({ ok: true });
  });

  // One update resolves the parent and every open linked ticket, with the same reply to each requester
  app.post("/api/tickets/:id/major/resolve", agent, (req, res, next) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t?.major) return res.status(404).json({ message: "This ticket is not a major incident" });
      const msg = z.string().trim().min(5).max(5000).safeParse(req.body?.message);
      if (!msg.success) return res.status(400).json({ message: "Write the update that requesters will receive." });
      const actor = { id: req.user!.id, name: req.user!.name };
      const children = sqlite.prepare("SELECT id FROM tickets WHERE linked_major=? AND merged_into IS NULL AND status NOT IN ('resolved','closed')").all(t.id) as { id: number }[];
      let resolved = 0;
      for (const id of [t.id, ...children.map((c) => c.id)]) {
        const x = ticketStore.raw(id)!;
        if (["resolved", "closed"].includes(x.status) || differentClients(t, x)) continue;
        commentStore.add({ ticketId: id, kind: "reply", authorId: actor.id, authorName: actor.name, body: msg.data, minutes: 0 });
        if (!x.firstResponseAt) ticketStore.update(id, { firstResponseAt: now() });
        flows.updateTicket(id, { status: "resolved" }, actor, { resolvedNote: msg.data });
        resolved++;
      }
      notifyTeams(ticketStore.get(t.id)!, "major_resolved", { actor: actor.name, snippet: `${msg.data}\n\n${resolved} ticket(s) resolved.` });
      audit(req.user, "major.resolve", `#${t.id} and ${resolved - 1} linked ticket(s)`, req.ip);
      res.json({ resolved });
    } catch (e) {
      next(e);
    }
  });

  // ----- Weekly report -----
  app.get("/api/ops/weekly-report", admin, (_req, res) => res.json({ lastRun: lastRun("weekly-report"), preview: weeklySummary() }));
  app.post("/api/ops/weekly-report/send", admin, async (req, res) => {
    const r = await sendWeeklyReport();
    audit(req.user, "report.send", `Email: ${r.email}. Teams: ${r.teams}`, req.ip);
    res.json(r);
  });

  // ----- Schedules -----
  every(60000, "recurring", () => runRecurring(flows), 10000);
  every(60 * 60000, "asset alerts", async () => {
    const last = lastRun("asset-alerts");
    if (!last || Date.now() - Date.parse(last) > 20 * 3600000) await runAssetAlerts(flows);
  }, 45000);
  every(10 * 60000, "weekly report", async () => {
    if (weeklyDue()) await sendWeeklyReport();
  }, 60000);
}
