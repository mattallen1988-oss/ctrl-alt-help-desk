// Automation: no-code rules, on-call paging with backup escalation, and SLA escalations.
import { isLocked } from "./visibility";
const shown = (t: { id: number; subject: string }) => (isLocked(t.id) ? "Restricted ticket" : t.subject);
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { PRIORITIES, TICKET_TYPES, type Ticket } from "@shared/schema";
import { sqlite, ticketStore, commentStore, getSettings, userStore, now } from "./storage";
import { notifyTeams, postTeamsCard, ticketUrl } from "./teams";
import { sendMail, layout, mailReady, appLink } from "./mailer";
import { initialDueDates, slaStates, isHoliday, resyncSla } from "./sla";
import { audit } from "./audit";
import { pushTo } from "./push";
import { phonePage } from "./publicsafety";
import { every, lastRun, markRun, localDate } from "./jobs";

const bad = (m: string) => Object.assign(new Error(m), { status: 400 });

sqlite.exec(`CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, trigger TEXT NOT NULL DEFAULT 'created',
  match TEXT NOT NULL DEFAULT 'all', conditions TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]',
  sort INTEGER NOT NULL DEFAULT 0, hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT
);
CREATE TABLE IF NOT EXISTS oncall_shifts (
  id INTEGER PRIMARY KEY, team TEXT NOT NULL DEFAULT '', user_id INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'primary',
  starts TEXT NOT NULL, ends TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oncall_pages (
  ticket_id INTEGER PRIMARY KEY, user_id INTEGER, paged_at TEXT NOT NULL, escalated INTEGER NOT NULL DEFAULT 0
);`);

// ---------------------------------------------------------------- config
const DEFAULTS = {
  oncallEnabled: true,
  oncallMinutes: 15,
  oncallPriorities: ["critical", "high"] as string[],
  oncallAfterHoursOnly: true,
  slaWarnPercent: 75,
  supervisorIds: [] as number[],
  dailySummary: true,
  summaryHour: 7,
};
export type AutoConfig = typeof DEFAULTS;
const configSchema = z.object({
  oncallEnabled: z.boolean(),
  oncallMinutes: z.number().int().min(5).max(240),
  oncallPriorities: z.array(z.enum(PRIORITIES)).max(4),
  oncallAfterHoursOnly: z.boolean(),
  slaWarnPercent: z.number().int().min(10).max(95),
  supervisorIds: z.array(z.number().int().positive()).max(20),
  dailySummary: z.boolean(),
  summaryHour: z.number().int().min(0).max(23),
}).partial();

export function autoConfig(): AutoConfig {
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const r of sqlite.prepare("SELECT k,v FROM auto_config").all() as { k: string; v: string }[]) {
    try { out[r.k] = JSON.parse(r.v); } catch { /* ignore */ }
  }
  return out as AutoConfig;
}

// ---------------------------------------------------------------- rules
export const FIELDS = ["subject", "description", "category", "priority", "type", "department", "team", "source", "requesterEmail", "workShift"] as const;
export const OPS = ["contains", "not_contains", "equals", "not_equals", "starts_with", "ends_with", "is_empty", "not_empty"] as const;
export const ACTIONS = ["set_priority", "set_category", "set_type", "set_team", "assign", "notify_teams", "email", "add_note"] as const;
export const TRIGGERS = ["created", "sla_breach"] as const;

const ruleSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  active: z.boolean().default(true),
  trigger: z.enum(TRIGGERS).default("created"),
  match: z.enum(["all", "any"]).default("all"),
  conditions: z.array(z.object({ field: z.enum(FIELDS), op: z.enum(OPS), value: z.string().trim().max(200).default("") })).max(8),
  actions: z.array(z.object({ type: z.enum(ACTIONS), value: z.string().trim().max(500).default("") })).min(1, "Add at least one action").max(6),
});
type RuleInput = z.infer<typeof ruleSchema>;
type RuleRow = { id: number; name: string; active: number; trigger: string; match: string; conditions: string; actions: string; sort: number; hits: number; last_hit: string | null };
const ruleView = (r: RuleRow) => ({ id: r.id, name: r.name, active: !!r.active, trigger: r.trigger, match: r.match, conditions: JSON.parse(r.conditions), actions: JSON.parse(r.actions), sort: r.sort, hits: r.hits, lastHit: r.last_hit });
const allRules = () => (sqlite.prepare("SELECT * FROM rules ORDER BY sort,id").all() as RuleRow[]).map(ruleView);

function checkRule(r: RuleInput) {
  const s = getSettings();
  for (const c of r.conditions) if (!["is_empty", "not_empty"].includes(c.op) && !c.value) throw bad("conditions: Every condition needs a value");
  for (const a of r.actions) {
    if (!a.value) throw bad(`actions: "${a.type.replace(/_/g, " ")}" needs a value`);
    if (a.type === "set_priority" && !(PRIORITIES as readonly string[]).includes(a.value)) throw bad("actions: Choose a valid priority");
    if (a.type === "set_type" && !(TICKET_TYPES as readonly string[]).includes(a.value)) throw bad("actions: Choose a valid type");
    if (a.type === "set_category" && !s.categories.includes(a.value)) throw bad("actions: Choose a category from your list");
    if (a.type === "set_team" && !s.supportTeams.some((t) => t.name === a.value)) throw bad("actions: Choose a support team from your list");
    if (a.type === "assign" && !userStore.get(Number(a.value))?.active) throw bad("actions: Choose an active agent");
    if (a.type === "email" && !z.string().email().safeParse(a.value).success) throw bad("actions: Enter a valid email address");
  }
}

const norm = (x: unknown) => String(x ?? "").toLowerCase();
function conditionHolds(t: Ticket, c: RuleInput["conditions"][number]) {
  const v = norm((t as Record<string, unknown>)[c.field]);
  const w = c.value.toLowerCase();
  switch (c.op) {
    case "contains": return v.includes(w);
    case "not_contains": return !v.includes(w);
    case "equals": return v === w;
    case "not_equals": return v !== w;
    case "starts_with": return v.startsWith(w);
    case "ends_with": return v.endsWith(w);
    case "is_empty": return v.trim() === "";
    case "not_empty": return v.trim() !== "";
  }
}
const matches = (t: Ticket, r: ReturnType<typeof ruleView>) =>
  r.conditions.length === 0 || (r.match === "all" ? r.conditions.every((c: RuleInput["conditions"][number]) => conditionHolds(t, c)) : r.conditions.some((c: RuleInput["conditions"][number]) => conditionHolds(t, c)));

/** Applies every active rule for the trigger, in order. Each rule sees the changes the earlier ones made. */
export function applyRules(ticketId: number, trigger: (typeof TRIGGERS)[number]): string[] {
  const applied: string[] = [];
  for (const r of allRules().filter((x) => x.active && x.trigger === trigger)) {
    const t = ticketStore.raw(ticketId);
    if (!t || !matches(t, r)) continue;
    const did: string[] = [];
    for (const a of r.actions as RuleInput["actions"]) {
      const cur = ticketStore.raw(ticketId)!;
      try {
        if (a.type === "set_priority" && cur.priority !== a.value) {
          const due = initialDueDates(a.value, new Date(cur.createdAt), getSettings(), { category: cur.category, team: cur.team, department: cur.department, type: cur.type });
          ticketStore.update(ticketId, { priority: a.value, firstResponseDue: cur.firstResponseAt ? cur.firstResponseDue : due.firstResponseDue, resolutionDue: due.resolutionDue });
          did.push(`priority to ${a.value}`);
        } else if (a.type === "set_category" && cur.category !== a.value) { ticketStore.update(ticketId, { category: a.value }); did.push(`category to ${a.value}`); }
        else if (a.type === "set_type" && cur.type !== a.value) { ticketStore.update(ticketId, { type: a.value }); did.push(`type to ${a.value}`); }
        else if (a.type === "set_team" && cur.team !== a.value) { ticketStore.update(ticketId, { team: a.value }); did.push(`team to ${a.value}`); }
        else if (a.type === "assign" && cur.assigneeId !== Number(a.value)) {
          ticketStore.update(ticketId, { assigneeId: Number(a.value), ...(cur.status === "new" ? { status: "open" } : {}) });
          did.push(`assigned to ${userStore.get(Number(a.value))?.name}`);
        } else if (a.type === "notify_teams") { notifyTeams(ticketStore.get(ticketId)!, "rule", { snippet: `Rule "${r.name}": ${a.value}` }); did.push("alerted Teams"); }
        else if (a.type === "email" && mailReady()) {
          const link = appLink(`/tickets/${ticketId}`);
          void sendMail([a.value], `Ticket #${ticketId}: ${shown(cur)}`, layout(`Rule alert: ${r.name}`, [`Ticket #${ticketId}: ${shown(cur)}`, ...(a.value ? [] : [])], link ? { href: link, label: "Open ticket" } : undefined), "rule-alert");
          did.push(`emailed ${a.value}`);
        } else if (a.type === "add_note") { commentStore.add({ ticketId, kind: "note", authorId: null, authorName: "Automation", body: a.value, minutes: 0 }); did.push("added a note"); }
      } catch (e) {
        console.warn(`[rules] "${r.name}" ${a.type}:`, (e as Error).message);
      }
    }
    try { resyncSla(ticketId, getSettings()); } catch (e) { console.warn("[sla]", (e as Error).message); }
    sqlite.prepare("UPDATE rules SET hits=hits+1, last_hit=? WHERE id=?").run(now(), r.id);
    if (did.length) {
      commentStore.add({ ticketId, kind: "system", authorId: null, authorName: "Automation", body: `Rule "${r.name}": ${did.join(", ")}`, minutes: 0 });
      applied.push(r.name);
    }
  }
  return applied;
}

// ---------------------------------------------------------------- on-call
const isAfterHours = (d = new Date()) => {
  const bh = getSettings().businessHours;
  if (!bh.enabled) return true; // with no business hours defined, someone always covers
  return !bh.days.includes(d.getDay()) || isHoliday(d, bh) || d.getHours() < bh.start || d.getHours() >= bh.end;
};

type Shift = { id: number; team: string; user_id: number; role: string; starts: string; ends: string };
export function onCallNow(team: string, role: "primary" | "backup", at = new Date()): number | null {
  const iso = at.toISOString();
  const rows = sqlite.prepare("SELECT * FROM oncall_shifts WHERE role=? AND starts<=? AND ends>? AND team IN (?, '') ORDER BY (team='') ASC, starts DESC").all(role, iso, iso, team) as Shift[];
  for (const r of rows) if (userStore.get(r.user_id)?.active) return r.user_id;
  return null;
}

function pageUser(ticketId: number, userId: number, escalated: boolean) {
  const u = userStore.get(userId);
  const t = ticketStore.get(ticketId);
  if (!u || !t) return;
  pushTo(userId, { title: escalated ? "Escalated page" : "You are on call", body: `#${ticketId} ${shown(t)}`, url: `./#/tickets/${ticketId}`, tag: `page-${ticketId}` }, "oncall");
  void phonePage(userId, ticketId, escalated ? "ESCALATED" : "On call", `#${ticketId} ${shown(t)} (${t.priority})`);
  notifyTeams(t, escalated ? "escalated" : "oncall", { snippet: escalated ? `No response. Paging backup ${u.name}.` : `Paging on-call ${u.name} for ${t.team || "the help desk"}.` });
  if (mailReady() && u.email) {
    const link = appLink(`/tickets/${ticketId}`);
    void sendMail([u.email], `[On-call] Ticket #${ticketId}: ${shown(t)}`, layout(escalated ? "Escalated page: no one has responded" : "You are on call: new ticket", [`#${ticketId} ${shown(t)}`, `Priority: ${t.priority}. Requester: ${t.requesterName || t.requesterEmail}.`], link ? { href: link, label: "Open ticket" } : undefined), "oncall");
  }
}

/** Pages the primary on-call person for urgent tickets (after hours by default). */
export function pageOnCall(ticketId: number) {
  const c = autoConfig();
  const t = ticketStore.raw(ticketId);
  if (!c.oncallEnabled || !t || !c.oncallPriorities.includes(t.priority)) return;
  if (c.oncallAfterHoursOnly && !isAfterHours()) return;
  const primary = onCallNow(t.team, "primary");
  if (!primary) return;
  sqlite.prepare("INSERT OR IGNORE INTO oncall_pages(ticket_id,user_id,paged_at) VALUES(?,?,?)").run(ticketId, primary, now());
  if (!t.assigneeId) ticketStore.update(ticketId, { assigneeId: primary, ...(t.status === "new" ? { status: "open" } : {}) });
  commentStore.add({ ticketId, kind: "system", authorId: null, authorName: "On-call", body: `Paged ${userStore.get(primary)?.name} (on call)`, minutes: 0 });
  pageUser(ticketId, primary, false);
}

function escalatePages() {
  const c = autoConfig();
  const cutoff = new Date(Date.now() - c.oncallMinutes * 60000).toISOString();
  const rows = sqlite.prepare("SELECT * FROM oncall_pages WHERE escalated=0 AND paged_at<=?").all(cutoff) as { ticket_id: number; user_id: number }[];
  for (const p of rows) {
    const t = ticketStore.raw(p.ticket_id);
    // A first reply, a closed ticket, or any status beyond new counts as an answer
    const answered = !t || t.firstResponseAt || ["resolved", "closed"].includes(t.status) || t.status === "pending";
    sqlite.prepare("UPDATE oncall_pages SET escalated=1 WHERE ticket_id=?").run(p.ticket_id);
    if (answered || !t) continue;
    const backup = onCallNow(t.team, "backup");
    if (!backup || backup === p.user_id) continue;
    commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: "On-call", body: `No response in ${c.oncallMinutes} minutes. Paged backup ${userStore.get(backup)?.name}`, minutes: 0 });
    pageUser(t.id, backup, true);
  }
}

// ---------------------------------------------------------------- SLA escalation
const supervisors = () => autoConfig().supervisorIds.map((id) => userStore.get(id)).filter((u) => u?.active && u.email) as { name: string; email: string }[];

/** Tells supervisors by email when a ticket breaches. Teams already gets its own card. */
export function supervisorNotice(ticketId: number, what: string) {
  const t = ticketStore.raw(ticketId);
  const sup = supervisors();
  if (!t || !sup.length || !mailReady()) return;
  const link = appLink(`/tickets/${ticketId}`);
  void sendMail(sup.map((u) => u.email), `[SLA breach] Ticket #${t.id}: ${shown(t)}`, layout("An SLA was breached", [`#${t.id} ${shown(t)}`, what, `Priority ${t.priority}. Assigned to ${t.assigneeId ? userStore.get(t.assigneeId)?.name : "no one"}.`], link ? { href: link, label: "Open ticket" } : undefined), "sla-supervisor");
}

const pct = (created: string, due: string | null) => (due ? ((Date.now() - Date.parse(created)) / Math.max(1, Date.parse(due) - Date.parse(created))) * 100 : 0);

function percentWarnings() {
  const c = autoConfig();
  for (const t of ticketStore.slaCandidates()) {
    if (t.slaWarned || t.slaBreachNotified || t.slaPausedAt) continue;
    const st = slaStates(t, 0);
    if (st.responseSla === "breached" || st.resolutionSla === "breached") continue;
    const resp = !t.firstResponseAt && pct(t.createdAt, t.firstResponseDue) >= c.slaWarnPercent;
    const reso = pct(t.createdAt, t.resolutionDue) >= c.slaWarnPercent;
    if (!resp && !reso) continue;
    ticketStore.update(t.id, { slaWarned: true });
    notifyTeams(ticketStore.get(t.id)!, "sla_warning", { snippet: `${c.slaWarnPercent}% of the ${resp ? "first response" : "resolution"} time is used.` });
  }
}

async function dailySummary() {
  const c = autoConfig();
  if (!c.dailySummary || new Date().getHours() !== c.summaryHour) return;
  const today = localDate();
  if (lastRun("sla-summary")?.startsWith(today)) return;
  markRun("sla-summary", `${today}T${String(new Date().getHours()).padStart(2, "0")}:00:00.000Z`);
  const s = getSettings();
  const over = ticketStore.slaCandidates().filter((t) => { const st = slaStates(t, s.slaWarnMinutes); return st.responseSla === "breached" || st.resolutionSla === "breached"; });
  if (!over.length) return;
  const lines = over.slice(0, 25).map((t) => `#${t.id} ${shown(t)} (${t.priority}, ${t.assigneeId ? userStore.get(t.assigneeId)?.name : "unassigned"})`);
  if (s.teamsWebhookUrl) await postTeamsCard([{ type: "TextBlock", text: `Overdue tickets: ${over.length}`, weight: "Bolder", color: "Attention" }, { type: "TextBlock", text: lines.join("\n"), wrap: true }], ticketUrl(over[0].id) ? [{ type: "Action.OpenUrl", title: "Open help desk", url: ticketUrl(over[0].id).replace(/\/tickets\/\d+$/, "/") }] : []).catch((e) => console.warn("[summary]", (e as Error).message));
  const sup = supervisors();
  if (sup.length && mailReady()) void sendMail(sup.map((u) => u.email), `Overdue tickets: ${over.length}`, layout(`${over.length} overdue ticket${over.length === 1 ? "" : "s"}`, lines), "sla-summary");
}

// ---------------------------------------------------------------- routes
export function registerAutomation(app: Express, agent: RequestHandler, admin: RequestHandler) {
  every(60000, "oncall", escalatePages, 20000);
  every(60000, "sla-percent", percentWarnings, 25000);
  every(300000, "sla-summary", dailySummary, 30000);

  const fail = (res: Parameters<RequestHandler>[1], e: unknown) => res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message });
  const body = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => {
    const r = ruleSchema.safeParse(req.body);
    if (!r.success) { const i = r.error.issues[0]; res.status(400).json({ message: `${i.path.join(".") || "input"}: ${i.message}` }); return; }
    try { checkRule(r.data); } catch (e) { fail(res, e); return; }
    return r.data;
  };
  const cols = (r: RuleInput) => [r.name, r.active ? 1 : 0, r.trigger, r.match, JSON.stringify(r.conditions), JSON.stringify(r.actions)] as const;

  app.get("/api/rules", agent, (_req, res) => res.json(allRules()));
  app.post("/api/rules", admin, (req, res) => {
    const r = body(req, res); if (!r) return;
    const n = (sqlite.prepare("SELECT COALESCE(MAX(sort),-1)+1 n FROM rules").get() as { n: number }).n;
    const id = Number(sqlite.prepare("INSERT INTO rules(name,active,trigger,match,conditions,actions,sort) VALUES(?,?,?,?,?,?,?)").run(...cols(r), n).lastInsertRowid);
    audit(req.user, "rule.create", r.name, req.ip);
    res.status(201).json(ruleView(sqlite.prepare("SELECT * FROM rules WHERE id=?").get(id) as RuleRow));
  });
  app.put("/api/rules/order", admin, (req, res) => {
    const r = z.object({ ids: z.array(z.number().int()).max(200) }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "ids: Send the rule ids in order" });
    const set = sqlite.prepare("UPDATE rules SET sort=? WHERE id=?");
    sqlite.transaction(() => r.data.ids.forEach((id, i) => set.run(i, id)))();
    res.json(allRules());
  });
  app.put("/api/rules/:id", admin, (req, res) => {
    const id = Number(req.params.id);
    if (!sqlite.prepare("SELECT 1 FROM rules WHERE id=?").get(id)) return res.status(404).json({ message: "Rule not found" });
    const r = body(req, res); if (!r) return;
    sqlite.prepare("UPDATE rules SET name=?,active=?,trigger=?,match=?,conditions=?,actions=? WHERE id=?").run(...cols(r), id);
    audit(req.user, "rule.update", r.name, req.ip);
    res.json(ruleView(sqlite.prepare("SELECT * FROM rules WHERE id=?").get(id) as RuleRow));
  });
  app.delete("/api/rules/:id", admin, (req, res) => {
    const row = sqlite.prepare("SELECT name FROM rules WHERE id=?").get(Number(req.params.id)) as { name: string } | undefined;
    if (!row) return res.status(404).json({ message: "Rule not found" });
    sqlite.prepare("DELETE FROM rules WHERE id=?").run(Number(req.params.id));
    audit(req.user, "rule.delete", row.name, req.ip);
    res.json({ ok: true });
  });
  /** Shows which rules a ticket would match, without changing anything. */
  app.get("/api/rules/test/:ticketId", admin, (req, res) => {
    const t = ticketStore.raw(Number(req.params.ticketId));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(allRules().filter((r) => matches(t, r)).map((r) => ({ id: r.id, name: r.name, active: r.active, trigger: r.trigger })));
  });

  app.get("/api/automation/config", agent, (_req, res) => res.json(autoConfig()));
  app.put("/api/automation/config", admin, (req, res) => {
    const r = configSchema.safeParse(req.body);
    if (!r.success) { const i = r.error.issues[0]; return res.status(400).json({ message: `${i.path.join(".")}: ${i.message}` }); }
    if (r.data.supervisorIds?.some((id) => !userStore.get(id)?.active)) return res.status(400).json({ message: "supervisorIds: Choose active agents" });
    const set = sqlite.prepare("INSERT INTO auto_config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v");
    for (const [k, v] of Object.entries(r.data)) set.run(k, JSON.stringify(v));
    audit(req.user, "automation.config", Object.keys(r.data).join(","), req.ip);
    res.json(autoConfig());
  });

  const shiftSchema = z.object({ team: z.string().trim().max(60).default(""), userId: z.number().int().positive(), role: z.enum(["primary", "backup"]), starts: z.string().datetime(), ends: z.string().datetime() });
  app.get("/api/oncall/shifts", agent, (_req, res) => {
    const iso = new Date(Date.now() - 86400000).toISOString();
    const rows = sqlite.prepare("SELECT * FROM oncall_shifts WHERE ends>? ORDER BY starts").all(iso) as Shift[];
    res.json(rows.map((r) => ({ id: r.id, team: r.team, userId: r.user_id, userName: userStore.get(r.user_id)?.name ?? "Unknown", role: r.role, starts: r.starts, ends: r.ends })));
  });
  app.get("/api/oncall/now", agent, (_req, res) => {
    const teams = ["", ...getSettings().supportTeams.map((t) => t.name)];
    res.json(teams.map((team) => ({ team: team || "Everyone", primary: userStore.get(onCallNow(team, "primary") ?? 0)?.name ?? null, backup: userStore.get(onCallNow(team, "backup") ?? 0)?.name ?? null })));
  });
  app.post("/api/oncall/shifts", admin, (req, res) => {
    const r = shiftSchema.safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: `${r.error.issues[0].path.join(".")}: ${r.error.issues[0].message}` });
    const v = r.data;
    if (Date.parse(v.ends) <= Date.parse(v.starts)) return res.status(400).json({ message: "ends: The end must be after the start" });
    if (Date.parse(v.ends) - Date.parse(v.starts) > 31 * 86400000) return res.status(400).json({ message: "ends: A shift can be at most 31 days" });
    if (v.team && !getSettings().supportTeams.some((t) => t.name === v.team)) return res.status(400).json({ message: "team: Choose a support team or leave it for everyone" });
    if (!userStore.get(v.userId)?.active) return res.status(400).json({ message: "userId: Choose an active agent" });
    if (sqlite.prepare("SELECT 1 FROM oncall_shifts WHERE team=? AND role=? AND starts<? AND ends>?").get(v.team, v.role, v.ends, v.starts)) return res.status(400).json({ message: "starts: That overlaps another shift for the same team and role" });
    const id = Number(sqlite.prepare("INSERT INTO oncall_shifts(team,user_id,role,starts,ends) VALUES(?,?,?,?,?)").run(v.team, v.userId, v.role, v.starts, v.ends).lastInsertRowid);
    audit(req.user, "oncall.create", `${v.role} ${userStore.get(v.userId)?.name} ${v.team || "everyone"}`, req.ip);
    res.status(201).json({ id });
  });
  app.delete("/api/oncall/shifts/:id", admin, (req, res) => {
    const r = sqlite.prepare("DELETE FROM oncall_shifts WHERE id=?").run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ message: "Shift not found" });
    audit(req.user, "oncall.delete", `#${req.params.id}`, req.ip);
    res.json({ ok: true });
  });
}
