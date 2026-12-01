// Budgets: department and category plans by fiscal year, project budgets, spend roll-ups, warnings and threshold alerts.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings, now } from "./storage";
import { getCfg, setCfg, toCsv } from "./governance";
import { postTeamsCard } from "./teams";
import { audit } from "./audit";
import { every, localDate } from "./jobs";
import { appLink, layout, sendMail, mailReady } from "./mailer";

export const BUDGET_CATEGORIES = ["hardware", "software", "services", "labor", "other"] as const;
const LINES = ["all", ...BUDGET_CATEGORIES] as const;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS budgets (id INTEGER PRIMARY KEY, fy INTEGER NOT NULL, department TEXT NOT NULL, category TEXT NOT NULL, cents INTEGER NOT NULL, updated TEXT NOT NULL, UNIQUE(fy, department, category));
CREATE TABLE IF NOT EXISTS budget_alerts (k TEXT PRIMARY KEY, at TEXT NOT NULL);
`);
// Each purchase approval carries its own budget category (older rows count as other).
if (!(sqlite.prepare("PRAGMA table_info(purchase_approvals)").all() as { name: string }[]).some((c) => c.name === "category")) sqlite.exec("ALTER TABLE purchase_approvals ADD COLUMN category TEXT NOT NULL DEFAULT 'other'");

const emailsSaved = () => { const r = sqlite.prepare("SELECT v FROM auto_config WHERE k='budgetAlertEmails'").get() as { v: string } | undefined; try { return r ? String(JSON.parse(r.v)) : ""; } catch { return ""; } };
const emailsSave = (v: string) => sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('budgetAlertEmails',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(v));
const err = (status: number, message: string) => Object.assign(new Error(message), { status });
const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Fiscal year is named for the calendar year it ends in, unless it starts in January. */
export const startMonth = () => Math.min(12, Math.max(1, getCfg("fiscalStartMonth", 7)));
export function fyOf(date: string, sm = startMonth()) {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  return sm === 1 ? y : m >= sm ? y + 1 : y;
}
export function fyRange(fy: number, sm = startMonth()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const sy = sm === 1 ? fy : fy - 1;
  const start = `${sy}-${pad(sm)}-01`;
  const end = new Date(Date.UTC(sy + 1, sm - 1, 1) - 86400000).toISOString().slice(0, 10);
  return { start, end, a: new Date(start + "T00:00:00").toISOString(), b: new Date(end + "T23:59:59.999").toISOString() };
}

type Bucket = Record<(typeof BUDGET_CATEGORIES)[number], { spent: number; committed: number }>;
const emptyBucket = (): Bucket => Object.fromEntries(BUDGET_CATEGORIES.map((c) => [c, { spent: 0, committed: 0 }])) as Bucket;
const catOf = (c: string) => ((BUDGET_CATEGORIES as readonly string[]).includes(c) ? c : "other") as keyof Bucket;


/** Approved purchases still waiting on a real cost. Costs recorded on the same ticket and category are netted off, so one purchase is never counted twice. */
function committedNet(range?: { a: string; b: string }, ticketIds?: number[]) {
  const where = ["p.kind='purchase'", "p.status='Approved'"], args: unknown[] = [];
  if (range) { where.push("COALESCE(p.decided,p.created)>=? AND COALESCE(p.decided,p.created)<=?"); args.push(range.a, range.b); }
  if (ticketIds) { if (!ticketIds.length) return []; where.push(`p.ticket IN (${ticketIds.map(() => "?").join(",")})`); args.push(...ticketIds); }
  const approved = sqlite.prepare(`SELECT p.ticket ticket, t.department d, p.category cat, SUM(p.cents) s FROM purchase_approvals p JOIN tickets t ON t.id=p.ticket WHERE ${where.join(" AND ")} GROUP BY p.ticket, p.category`).all(...args) as { ticket: number; d: string; cat: string; s: number }[];
  const costs = new Map((sqlite.prepare("SELECT ticket_id t, category cat, SUM(cents) s FROM ticket_costs GROUP BY ticket_id, category").all() as { t: number; cat: string; s: number }[]).map((r) => [`${r.t}:${catOf(r.cat)}`, r.s]));
  return approved.map((r) => ({ d: r.d, cat: catOf(r.cat), net: Math.max(0, r.s - (costs.get(`${r.ticket}:${catOf(r.cat)}`) ?? 0)) })).filter((r) => r.net > 0);
}

/** Actual spend by department and category inside a date range. Labor uses the configured hourly rate. */
export function actualsByDepartment(a: string, b: string) {
  const rate = getCfg("laborRateCents", 0);
  const out = new Map<string, Bucket>();
  const get = (d: string) => { const k = d || "(none)"; if (!out.has(k)) out.set(k, emptyBucket()); return out.get(k)!; };
  for (const r of sqlite.prepare("SELECT t.department d, c.category cat, SUM(c.cents) s FROM ticket_costs c JOIN tickets t ON t.id=c.ticket_id WHERE c.created>=? AND c.created<=? GROUP BY t.department, c.category").all(a, b) as { d: string; cat: string; s: number }[]) get(r.d)[catOf(r.cat)].spent += r.s;
  for (const r of sqlite.prepare("SELECT t.department d, SUM(c.minutes) m FROM comments c JOIN tickets t ON t.id=c.ticket_id WHERE c.created_at>=? AND c.created_at<=? GROUP BY t.department").all(a, b) as { d: string; m: number }[]) get(r.d).labor.spent += Math.round(((r.m ?? 0) / 60) * rate);
  for (const r of committedNet({ a, b })) get(r.d)[r.cat].committed += r.net;
  return out;
}

/** Spend for one project: costs, labor and approved purchases on every linked ticket. */
export function projectSpend(projectId: number) {
  const rate = getCfg("laborRateCents", 0);
  const ids = (sqlite.prepare("SELECT ticket_id FROM project_tickets WHERE project_id=?").all(projectId) as { ticket_id: number }[]).map((r) => r.ticket_id);
  const bucket = emptyBucket();
  if (ids.length) {
    const q = ids.map(() => "?").join(",");
    for (const r of sqlite.prepare(`SELECT category cat, SUM(cents) s FROM ticket_costs WHERE ticket_id IN (${q}) GROUP BY category`).all(...ids) as { cat: string; s: number }[]) bucket[catOf(r.cat)].spent += r.s;
    bucket.labor.spent += Math.round((((sqlite.prepare(`SELECT COALESCE(SUM(minutes),0) m FROM comments WHERE ticket_id IN (${q})`).get(...ids) as { m: number }).m) / 60) * rate);
    for (const r of committedNet(undefined, ids)) bucket[r.cat].committed += r.net;
  }
  const spent = BUDGET_CATEGORIES.reduce((n, c) => n + bucket[c].spent, 0), committed = BUDGET_CATEGORIES.reduce((n, c) => n + bucket[c].committed, 0);
  return { bucket, spent, committed };
}
/** Who gets budget emails: the addresses an admin saved, or every active admin when none are saved. */
export function alertEmails(): string[] {
  const saved = emailsSaved().split(/[,;\s]+/).filter(Boolean);
  return saved.length ? saved : (sqlite.prepare("SELECT email FROM users WHERE role='admin' AND active=1").all() as { email: string }[]).map((r) => r.email);
}
const level = (planned: number, used: number) => (planned <= 0 ? "none" : used > planned ? "over" : used >= planned * 0.8 ? "warn" : "ok");

export function projectBudget(projectId: number) {
  const p = sqlite.prepare("SELECT name,budget_cents FROM projects WHERE id=?").get(projectId) as { name: string; budget_cents: number | null } | undefined;
  if (!p) throw err(404, "Project not found");
  const s = projectSpend(projectId), planned = p.budget_cents ?? 0, used = s.spent + s.committed;
  return { name: p.name, budgetCents: p.budget_cents, spent: s.spent, committed: s.committed, remaining: planned - used, pct: planned ? Math.round((used / planned) * 100) : 0, level: level(planned, used), byCategory: s.bucket };
}

function deptTable(fy: number) {
  const r = fyRange(fy), actual = actualsByDepartment(r.a, r.b);
  const plans = sqlite.prepare("SELECT department, category, cents FROM budgets WHERE fy=?").all(fy) as { department: string; category: string; cents: number }[];
  const names = new Set<string>([...plans.map((p) => p.department), ...Array.from(actual.keys())]);
  const today = localDate(), elapsed = Math.max(1, Math.round((Date.parse(today > r.end ? r.end : today < r.start ? r.start : today) - Date.parse(r.start)) / 86400000) + 1);
  const total = Math.round((Date.parse(r.end) - Date.parse(r.start)) / 86400000) + 1;
  const rows = Array.from(names).sort().map((department) => {
    const bk = actual.get(department) ?? emptyBucket(), pl = (c: string) => plans.find((p) => p.department === department && p.category === c)?.cents ?? 0;
    const lines = BUDGET_CATEGORIES.map((category) => ({ category, planned: pl(category), spent: bk[category].spent, committed: bk[category].committed }));
    const spent = lines.reduce((n, l) => n + l.spent, 0), committed = lines.reduce((n, l) => n + l.committed, 0);
    const cap = pl("all"), catSum = lines.reduce((n, l) => n + l.planned, 0), planned = cap || catSum;
    const forecast = elapsed >= 14 && today <= r.end ? Math.round(((spent + committed) / elapsed) * total) : spent + committed;
    return { department, planned, overall: cap, lines, spent, committed, remaining: planned - spent - committed, pct: planned ? Math.round(((spent + committed) / planned) * 100) : 0, forecast, level: level(planned, spent + committed) };
  });
  const sum = rows.reduce((t, r) => ({ planned: t.planned + r.planned, spent: t.spent + r.spent, committed: t.committed + r.committed }), { planned: 0, spent: 0, committed: 0 });
  return { fy, startMonth: startMonth(), start: r.start, end: r.end, rows, totals: { ...sum, remaining: sum.planned - sum.spent - sum.committed } };
}

/** Warnings shown to an approver before they approve a purchase: would it push a project or department over plan? */
export function budgetWarnings(ticketId: number, cents: number, category = "other"): string[] {
  if (cents <= 0) return [];
  const out: string[] = [];
  for (const l of sqlite.prepare("SELECT project_id FROM project_tickets WHERE ticket_id=?").all(ticketId) as { project_id: number }[]) {
    const b = projectBudget(l.project_id);
    if (b.budgetCents && b.spent + b.committed + cents > b.budgetCents) out.push(`This would put project "${b.name}" over its ${usd(b.budgetCents)} budget by ${usd(b.spent + b.committed + cents - b.budgetCents)}.`);
  }
  const t = sqlite.prepare("SELECT department FROM tickets WHERE id=?").get(ticketId) as { department: string } | undefined;
  if (t?.department) {
    const fy = fyOf(localDate()), row = deptTable(fy).rows.find((r) => r.department === t.department);
    const line = row?.lines.find((l) => l.category === catOf(category));
    if (row && line && line.planned > 0 && line.spent + line.committed + cents > line.planned) out.push(`This would put ${t.department} over its FY${fy} ${catOf(category)} line of ${usd(line.planned)} by ${usd(line.spent + line.committed + cents - line.planned)}.`);
    if (row && row.planned > 0 && row.spent + row.committed + cents > row.planned) out.push(`This would put ${t.department} over its FY${fy} budget of ${usd(row.planned)} by ${usd(row.spent + row.committed + cents - row.planned)}.`);
  }
  return out;
}

export function registerPlanning(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const wrap = (fn: (req: Request) => unknown): RequestHandler => (req, res) => {
    try { res.json(fn(req)); } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); }
  };
  const fyParam = (q: unknown) => { const v = q === undefined || q === "" ? fyOf(localDate()) : Number(q); if (!Number.isInteger(v) || v < 2000 || v > 2100) throw err(400, "fy: Use a year like 2027"); return v; };

  app.get("/api/budgets", agent, wrap((req) => ({ ...deptTable(fyParam(req.query.fy)), categories: BUDGET_CATEGORIES, departments: getSettings().departments, alertEmails: emailsSaved(), currentFy: fyOf(localDate()) })));
  app.put("/api/budgets", admin, wrap((req) => {
    const b = z.object({ fy: z.number().int().min(2000).max(2100), department: z.string().trim().min(1, "Choose a department").max(120), category: z.enum(LINES).default("all"), dollars: z.number().min(0).max(1_000_000_000) }).safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".") || "input"}: ${b.error.issues[0].message}`);
    const d = b.data;
    if (d.dollars === 0) sqlite.prepare("DELETE FROM budgets WHERE fy=? AND department=? AND category=?").run(d.fy, d.department, d.category);
    else sqlite.prepare("INSERT INTO budgets(fy,department,category,cents,updated) VALUES(?,?,?,?,?) ON CONFLICT(fy,department,category) DO UPDATE SET cents=excluded.cents, updated=excluded.updated").run(d.fy, d.department, d.category, Math.round(d.dollars * 100), now());
    audit(req.user, "budget.set", `FY${d.fy} ${d.department} ${d.category} ${usd(Math.round(d.dollars * 100))}`, req.ip);
    return deptTable(d.fy);
  }));
  app.put("/api/budgets/settings", admin, wrap((req) => {
    const b = z.object({ startMonth: z.number().int().min(1).max(12).optional(), alertEmails: z.string().max(1000).optional() }).safeParse(req.body);
    if (!b.success) throw err(400, "startMonth: Choose a month from 1 to 12");
    if (b.data.startMonth !== undefined) { setCfg("fiscalStartMonth", b.data.startMonth); audit(req.user, "budget.settings", `Fiscal year starts in month ${b.data.startMonth}`, req.ip); }
    if (b.data.alertEmails !== undefined) {
      const list = b.data.alertEmails.split(/[,;\s]+/).filter(Boolean);
      const bad = list.find((e) => !z.email().safeParse(e).success);
      if (bad) throw err(400, `alertEmails: ${bad} is not an email address`);
      emailsSave(list.join(", "));
      audit(req.user, "budget.alert-emails", list.length ? list.join(", ") : "Default: all admins", req.ip);
    }
    return { startMonth: startMonth(), alertEmails: emailsSaved(), currentFy: fyOf(localDate()) };
  }));
  app.get("/api/projects/:id/budget", agent, wrap((req) => projectBudget(Number(req.params.id))));
  app.get("/api/export/budgets.csv", agent, (req, res) => {
    try {
      const t = deptTable(fyParam(req.query.fy));
      const rows = t.rows.flatMap((r) => [[r.department, "All categories", r.planned, r.spent, r.committed, r.remaining, r.forecast], ...r.lines.filter((l) => l.planned || l.spent || l.committed).map((l) => [r.department, l.category, l.planned, l.spent, l.committed, l.planned - l.spent - l.committed, ""])]);
      const m = (c: unknown) => (c === "" ? "" : `$${(Number(c) / 100).toFixed(2)}`);
      res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="budgets-FY${t.fy}.csv"`);
      res.send("\ufeff" + toCsv(["Department", "Category", "Planned", "Spent", "Committed", "Remaining", "Forecast"], rows.map((r) => [r[0], r[1], m(r[2]), m(r[3]), m(r[4]), m(r[5]), m(r[6])])));
    } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); }
  });

  // Alerts once when a project or department reaches 80 percent of plan, and once when it goes over.
  every(3600000, "budget-alerts", async () => {
    const fy = fyOf(localDate());
    const checks: { key: string; name: string; planned: number; used: number; href: string; owner?: string }[] = [];
    for (const p of sqlite.prepare("SELECT p.id,p.name,u.email owner FROM projects p LEFT JOIN users u ON u.id=p.owner_id WHERE p.budget_cents>0 AND p.status IN ('planning','active','on_hold')").all() as { id: number; name: string; owner: string | null }[]) { const b = projectBudget(p.id); checks.push({ owner: p.owner ?? undefined, key: `p${p.id}`, name: `Project ${p.name}`, planned: b.budgetCents ?? 0, used: b.spent + b.committed, href: `/projects/${p.id}` }); }
    for (const r of deptTable(fy).rows) if (r.planned > 0) checks.push({ key: `d${fy}:${r.department}`, name: `${r.department} FY${fy}`, planned: r.planned, used: r.spent + r.committed, href: "/budgets" });
    for (const c of checks) {
      const lv = c.used > c.planned ? "100" : c.used >= c.planned * 0.8 ? "80" : null;
      if (!lv) continue;
      const order = lv === "100" ? ["80", "100"] : ["80"];
      const fresh = order.filter((l) => sqlite.prepare("INSERT OR IGNORE INTO budget_alerts(k,at) VALUES(?,?)").run(`${c.key}:${l}`, now()).changes > 0);
      if (!fresh.length) continue;
      const text = `${c.name} has used ${usd(c.used)} of ${usd(c.planned)} (${Math.round((c.used / c.planned) * 100)} percent).`;
      const link = appLink(c.href);
      if (mailReady()) {
        const to = [...alertEmails(), ...(c.owner ? [c.owner] : [])];
        const title = lv === "100" ? "Budget exceeded" : "Budget at 80 percent";
        if (to.length) void sendMail(to, `${title}: ${c.name}`, layout(title, [text], link ? { href: link, label: "Open" } : undefined), "budget-alert");
      }
      if (!getSettings().teamsWebhookUrl) continue;
      await postTeamsCard([{ type: "TextBlock", text: lv === "100" ? "Budget exceeded" : "Budget at 80 percent", weight: "Bolder", color: lv === "100" ? "Attention" : "Warning" }, { type: "TextBlock", text, wrap: true }], link ? [{ type: "Action.OpenUrl", title: "Open", url: link }] : []).catch(() => {});
    }
  }, 60000);
}

/** Sample schedule and budgets for the demo, created only when the demo seed is on and nothing exists yet. */
export function seedPlanningDemo() {
  if (process.env.SEED_DEMO !== "true") return;
  if ((sqlite.prepare("SELECT COUNT(*) n FROM projects").get() as { n: number }).n || (sqlite.prepare("SELECT COUNT(*) n FROM budgets").get() as { n: number }).n) return;
  const today = localDate(), day = (d: number) => new Date(Date.parse(today + "T12:00:00Z") + d * 86400000).toISOString().slice(0, 10);
  const owner = (sqlite.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id ?? null;
  const pid = Number(sqlite.prepare("INSERT INTO projects(name,description,owner_id,priority,target_date,start_date,budget_cents,status,department,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("Town Hall Wi-Fi refresh", "Replace aging access points and add coverage in the council chambers.", owner, "high", day(48), day(-12), 1200000, "active", "Administration", now(), now()).lastInsertRowid);
  const task = (title: string, s: number, e: number, pct: number, done: number, dep: number | null, sort: number) =>
    Number(sqlite.prepare("INSERT INTO project_tasks(project_id,title,assignee_id,due,done,sort,start_date,pct,depends_on) VALUES(?,?,?,?,?,?,?,?,?)").run(pid, title, owner, day(e), done, sort, day(s), done ? 100 : pct, dep).lastInsertRowid);
  const t1 = task("Site survey", -12, -6, 100, 1, null, 0), t2 = task("Order access points", -6, 2, 60, 0, t1, 1), t3 = task("Run cabling", -3, 9, 40, 0, t1, 2);
  const t4 = task("Install access points", 9, 20, 0, 0, t3, 3); task("Test coverage and tune", 20, 27, 0, 0, t4, 4); task("Hand over to the help desk", 27, 31, 0, 0, t4, 5);
  const tickets = sqlite.prepare("SELECT id, department FROM tickets WHERE department<>'' ORDER BY id LIMIT 12").all() as { id: number; department: string }[];
  const depts = Array.from(new Set(tickets.map((t) => t.department))).slice(0, 3);
  const fy = fyOf(today);
  depts.forEach((d, i) => { sqlite.prepare("INSERT OR IGNORE INTO budgets(fy,department,category,cents,updated) VALUES(?,?,?,?,?)").run(fy, d, "all", [900000, 600000, 350000][i], now()); if (i === 0) sqlite.prepare("INSERT OR IGNORE INTO budgets(fy,department,category,cents,updated) VALUES(?,?,?,?,?)").run(fy, d, "hardware", 500000, now()); });
  const cost = (t: { id: number }, cents: number, note: string, category: string) => sqlite.prepare("INSERT INTO ticket_costs(ticket_id,cents,note,by_name,created,category) VALUES(?,?,?,?,?,?)").run(t.id, cents, note, "Seed", now(), category);
  tickets.slice(0, 6).forEach((t, i) => cost(t, [64900, 189900, 24500, 120000, 8900, 45000][i], ["Replacement dock", "Access points (3)", "Cable and ends", "Switch support renewal", "Adapter", "Licence"][i], ["hardware", "hardware", "hardware", "services", "hardware", "software"][i]));
  if (tickets[1]) sqlite.prepare("INSERT OR IGNORE INTO project_tickets(project_id,ticket_id) VALUES(?,?)").run(pid, tickets[1].id);
  if (tickets[2]) sqlite.prepare("INSERT OR IGNORE INTO project_tickets(project_id,ticket_id) VALUES(?,?)").run(pid, tickets[2].id);
}
