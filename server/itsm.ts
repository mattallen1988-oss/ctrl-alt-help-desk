// Projects (ticket conversion), change management, problem records and vendor contracts.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { PRIORITIES } from "@shared/schema";
import { sqlite, ticketStore, commentStore, getSettings, userStore, now } from "./storage";
import { notifyTeams, postTeamsCard } from "./teams";
import { sendMail, layout, mailReady, appLink } from "./mailer";
import { audit } from "./audit";
import { hiddenIds } from "./visibility";
import { every, lastRun, markRun, localDate, addDays } from "./jobs";
import { listAttachments } from "./attachments";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS project_baselines (project_id INTEGER PRIMARY KEY, saved_at TEXT NOT NULL, saved_by TEXT NOT NULL, start_date TEXT, target_date TEXT, tasks TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', owner_id INTEGER, priority TEXT NOT NULL DEFAULT 'normal',
  target_date TEXT, status TEXT NOT NULL DEFAULT 'planning', requester_name TEXT NOT NULL DEFAULT '', requester_email TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '', source_ticket INTEGER, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_tasks (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL, assignee_id INTEGER, due TEXT, done INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS project_updates (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, public INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_tickets (project_id INTEGER NOT NULL, ticket_id INTEGER NOT NULL, PRIMARY KEY(project_id, ticket_id));
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', risk TEXT NOT NULL DEFAULT 'low', rollback TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft', requester_id INTEGER, approver_id INTEGER, decided_at TEXT, decision_note TEXT NOT NULL DEFAULT '',
  starts TEXT NOT NULL, ends TEXT NOT NULL, ticket_id INTEGER, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'investigating',
  root_cause TEXT NOT NULL DEFAULT '', workaround TEXT NOT NULL DEFAULT '', owner_id INTEGER, created TEXT NOT NULL, updated TEXT NOT NULL, resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS problem_tickets (problem_id INTEGER NOT NULL, ticket_id INTEGER NOT NULL, PRIMARY KEY(problem_id, ticket_id));
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY, vendor TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'contract', renews TEXT NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0,
  notice_days INTEGER NOT NULL DEFAULT 60, owner_id INTEGER, notes TEXT NOT NULL DEFAULT '', asset_tag TEXT NOT NULL DEFAULT '', alerted TEXT, created TEXT NOT NULL
);`);
const addCol = (table: string, column: string, ddl: string) => { if (!(sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`); };
addCol("project_tasks", "start_date", "TEXT");
addCol("project_tasks", "pct", "INTEGER NOT NULL DEFAULT 0");
addCol("project_tasks", "depends_on", "INTEGER");
addCol("projects", "start_date", "TEXT");
addCol("projects", "budget_cents", "INTEGER");


const err = (status: number, message: string) => Object.assign(new Error(message), { status });
type Actor = { id: number | null; name: string };
const actorOf = (req: Request): Actor => ({ id: req.user?.id ?? null, name: req.user?.name ?? "System" });
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31").refine((d) => !Number.isNaN(Date.parse(d)), "Enter a real date");
const first = (r: { error: z.ZodError }) => `${r.error.issues[0].path.join(".") || "input"}: ${r.error.issues[0].message}`;
for (const stmt of [
  "ALTER TABLE changes ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'",
  "ALTER TABLE changes ADD COLUMN outcome TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE changes ADD COLUMN review_note TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE changes ADD COLUMN maintenance_id INTEGER",
  "ALTER TABLE problems ADD COLUMN kb_article_id INTEGER",
]) { try { sqlite.exec(stmt); } catch { /* column already there */ } }
const activeUser = (id: number | null | undefined) => { if (id && !userStore.get(id)?.active) throw err(400, "ownerId: Choose an active agent"); };

type Ctx = { updateTicket: (id: number, patch: Record<string, unknown>, actor: Actor, opts?: { quiet?: boolean }) => unknown };

export function registerItsm(app: Express, agent: RequestHandler, admin: RequestHandler, ctx: Ctx) {
  const wrap = (fn: (req: Request) => unknown, code = 200): RequestHandler => (req, res) => {
    try { res.status(code).json(fn(req)); } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); }
  };
  const parse = <T extends z.ZodTypeAny>(s: T, b: unknown): z.infer<T> => { const r = s.safeParse(b); if (!r.success) throw err(400, first(r)); return r.data; };

  // ================================================================ projects
  type P = { id: number; name: string; description: string; owner_id: number | null; priority: string; target_date: string | null; start_date: string | null; budget_cents: number | null; status: string; requester_name: string; requester_email: string; department: string; source_ticket: number | null; created: string; updated: string };
  const pView = (p: P) => {
    const tasks = sqlite.prepare("SELECT * FROM project_tasks WHERE project_id=? ORDER BY sort,id").all(p.id) as { id: number; title: string; assignee_id: number | null; due: string | null; done: number; start_date: string | null; pct: number; depends_on: number | null }[];
    return {
      id: p.id, name: p.name, description: p.description, ownerId: p.owner_id, ownerName: p.owner_id ? userStore.get(p.owner_id)?.name ?? null : null, priority: p.priority, targetDate: p.target_date, startDate: p.start_date, budgetCents: p.budget_cents, status: p.status,
      requesterName: p.requester_name, requesterEmail: p.requester_email, department: p.department, sourceTicket: p.source_ticket, created: p.created, updated: p.updated,
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, assigneeId: t.assignee_id, assigneeName: t.assignee_id ? userStore.get(t.assignee_id)?.name ?? null : null, due: t.due, done: !!t.done, start: t.start_date, pct: t.done ? 100 : t.pct, dependsOn: t.depends_on })),
      progress: tasks.length ? Math.round(tasks.reduce((n, t) => n + (t.done ? 100 : t.pct), 0) / tasks.length) : 0,
    };
  };
  const pGet = (id: number) => { const p = sqlite.prepare("SELECT * FROM projects WHERE id=?").get(id) as P | undefined; if (!p) throw err(404, "Project not found"); return p; };
  const pDetail = (id: number) => {
    const p = pGet(id);
    const linked = (sqlite.prepare("SELECT ticket_id FROM project_tickets WHERE project_id=?").all(id) as { ticket_id: number }[]).map((r) => ticketStore.raw(r.ticket_id)).filter(Boolean);
    const approvals = linked.length ? sqlite.prepare(`SELECT id,ticket,kind,item,cents,status FROM purchase_approvals WHERE ticket IN (${linked.map(() => "?").join(",")}) ORDER BY id DESC`).all(...linked.map((t) => t!.id)) : [];
    return {
      ...pView(p),
      updates: sqlite.prepare("SELECT id,author,body,public,created FROM project_updates WHERE project_id=? ORDER BY id DESC").all(id),
      tickets: linked.map((t) => ({ id: t!.id, subject: t!.subject, status: t!.status })),
      files: linked.flatMap((t) => listAttachments(t!.id).map((a) => ({ ...a, ticketId: t!.id }))),
      approvals,
    };
  };
  const postUpdate = (id: number, author: string, body: string, pub: boolean) => {
    sqlite.prepare("INSERT INTO project_updates(project_id,author,body,public,created) VALUES(?,?,?,?,?)").run(id, author, body, pub ? 1 : 0, now());
    sqlite.prepare("UPDATE projects SET updated=? WHERE id=?").run(now(), id);
  };
  const teamsProject = (id: number, text: string) => {
    if (!getSettings().teamsWebhookUrl) return;
    const p = pGet(id);
    void postTeamsCard([{ type: "TextBlock", text: `Project: ${p.name}`, weight: "Bolder" }, { type: "TextBlock", text, wrap: true }], appLink(`/projects/${id}`) ? [{ type: "Action.OpenUrl", title: "Open project", url: appLink(`/projects/${id}`)! }] : []).catch((e) => console.warn("[projects]", (e as Error).message));
  };

  const projectBody = z.object({
    name: z.string().trim().min(2, "Enter a name").max(120), description: z.string().trim().max(5000).default(""),
    ownerId: z.number().int().positive().nullable().default(null), priority: z.enum(PRIORITIES).default("normal"),
    targetDate: dateStr.nullable().default(null), startDate: dateStr.nullable().optional(), budgetDollars: z.number().min(0).max(100000000).nullable().optional(), status: z.enum(["planning", "active", "on_hold", "done", "cancelled"]).default("planning"),
  });

  app.get("/api/projects", agent, wrap(() => (sqlite.prepare("SELECT * FROM projects ORDER BY (status IN ('done','cancelled')), COALESCE(target_date,'9999'), id DESC").all() as P[]).map((p) => { const v = pView(p); return { ...v, tasks: undefined, taskCount: v.tasks.length }; })));
  // Portfolio timeline: every open project with its dated tasks, for the all-projects Gantt chart.
  app.get("/api/projects/timeline", agent, wrap((req) => {
    const dept = String(req.query.department ?? ""), owner = req.query.owner ? Number(req.query.owner) : 0;
    return (sqlite.prepare("SELECT * FROM projects WHERE status NOT IN ('done','cancelled') ORDER BY COALESCE(start_date,target_date,'9999'), id").all() as P[])
      .filter((p) => (!dept || p.department === dept) && (!owner || p.owner_id === owner))
      .map((p) => { const v = pView(p); return { id: v.id, name: v.name, ownerName: v.ownerName, ownerId: v.ownerId, department: v.department, status: v.status, startDate: v.startDate, targetDate: v.targetDate, progress: v.progress,
        tasks: v.tasks.filter((t) => t.due || t.start).map((t) => ({ id: t.id, title: t.title, start: t.start ?? t.due, end: t.due ?? t.start, done: t.done, pct: t.pct, dependsOn: t.dependsOn })) }; });
  }));
  // Baseline: a saved copy of the plan to compare against. One per project; saving again replaces it.
  type BaseTask = { id: number; title: string; start: string; end: string };
  const baselineView = (id: number) => {
    const b = sqlite.prepare("SELECT * FROM project_baselines WHERE project_id=?").get(id) as { saved_at: string; saved_by: string; start_date: string | null; target_date: string | null; tasks: string } | undefined;
    if (!b) return null;
    const base = JSON.parse(b.tasks) as BaseTask[];
    const cur = pView(pGet(id)).tasks;
    const byId = new Map(cur.map((t) => [t.id, t]));
    const tasks = base.map((bt) => {
      const t = byId.get(bt.id);
      const end = t ? (t.due ?? t.start) : null;
      return { ...bt, removed: !t, slipDays: end ? dayN(end) - dayN(bt.end) : null };
    });
    const slips = tasks.filter((t) => t.slipDays !== null && t.slipDays > 0);
    const added = cur.filter((t) => (t.due || t.start) && !base.some((bt) => bt.id === t.id)).length;
    const tp = pGet(id).target_date;
    return {
      savedAt: b.saved_at, savedBy: b.saved_by, startDate: b.start_date, targetDate: b.target_date, tasks,
      summary: {
        slipped: slips.length, maxSlipDays: slips.reduce((m, t) => Math.max(m, t.slipDays!), 0), added, removed: tasks.filter((t) => t.removed).length,
        targetShiftDays: b.target_date && tp ? dayN(tp) - dayN(b.target_date) : 0,
      },
    };
  };
  app.get("/api/projects/:id/baseline", agent, wrap((req) => { const id = Number(req.params.id); pGet(id); return baselineView(id); }));
  app.put("/api/projects/:id/baseline", agent, wrap((req) => {
    const id = Number(req.params.id); const p = pGet(id);
    const tasks: BaseTask[] = pView(p).tasks.filter((t) => t.due || t.start).map((t) => ({ id: t.id, title: t.title, start: (t.start ?? t.due)!, end: (t.due ?? t.start)! }));
    if (!tasks.length) throw err(400, "Give at least one task a start or due date before saving a baseline");
    const had = !!sqlite.prepare("SELECT 1 FROM project_baselines WHERE project_id=?").get(id);
    sqlite.prepare("INSERT INTO project_baselines(project_id,saved_at,saved_by,start_date,target_date,tasks) VALUES(?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET saved_at=excluded.saved_at, saved_by=excluded.saved_by, start_date=excluded.start_date, target_date=excluded.target_date, tasks=excluded.tasks")
      .run(id, now(), actorOf(req).name, p.start_date, p.target_date, JSON.stringify(tasks));
    postUpdate(id, actorOf(req).name, had ? "Baseline replaced with the current schedule" : "Baseline saved from the current schedule", false);
    audit(req.user, had ? "project.baseline_reset" : "project.baseline_save", p.name, req.ip);
    return baselineView(id);
  }));
  app.delete("/api/projects/:id/baseline", agent, wrap((req) => {
    const id = Number(req.params.id); const p = pGet(id);
    if (!sqlite.prepare("DELETE FROM project_baselines WHERE project_id=?").run(id).changes) throw err(404, "No baseline saved");
    postUpdate(id, actorOf(req).name, "Baseline removed", false);
    audit(req.user, "project.baseline_remove", p.name, req.ip);
    return { ok: true };
  }));
  app.get("/api/projects/:id", agent, wrap((req) => pDetail(Number(req.params.id))));
  app.post("/api/projects", agent, wrap((req) => {
    const b = parse(projectBody, req.body); activeUser(b.ownerId);
    if (b.startDate && b.targetDate && b.startDate > b.targetDate) throw err(400, "startDate: The start must be before the target date");
    const id = Number(sqlite.prepare("INSERT INTO projects(name,description,owner_id,priority,target_date,start_date,budget_cents,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)").run(b.name, b.description, b.ownerId, b.priority, b.targetDate, b.startDate ?? null, b.budgetDollars == null ? null : Math.round(b.budgetDollars * 100), b.status, now(), now()).lastInsertRowid);
    audit(req.user, "project.create", b.name, req.ip);
    return pDetail(id);
  }, 201));
  app.put("/api/projects/:id", agent, wrap((req) => {
    const id = Number(req.params.id); const old = pGet(id);
    const b = parse(projectBody, req.body); activeUser(b.ownerId);
    if (b.startDate && b.targetDate && b.startDate > b.targetDate) throw err(400, "startDate: The start must be before the target date");
    sqlite.prepare("UPDATE projects SET name=?,description=?,owner_id=?,priority=?,target_date=?,start_date=?,budget_cents=?,status=?,updated=? WHERE id=?").run(b.name, b.description, b.ownerId, b.priority, b.targetDate, b.startDate === undefined ? old.start_date : b.startDate, b.budgetDollars === undefined ? old.budget_cents : b.budgetDollars === null ? null : Math.round(b.budgetDollars * 100), b.status, now(), id);
    if (old.status !== b.status) { const text = `Status changed to ${b.status.replace("_", " ")}`; postUpdate(id, actorOf(req).name, text, true); teamsProject(id, text); }
    return pDetail(id);
  }));
  app.delete("/api/projects/:id", admin, wrap((req) => {
    const id = Number(req.params.id); const p = pGet(id);
    sqlite.transaction(() => { for (const t of ["project_tasks", "project_updates", "project_tickets", "project_baselines"]) sqlite.prepare(`DELETE FROM ${t} WHERE project_id=?`).run(id); sqlite.prepare("DELETE FROM projects WHERE id=?").run(id); })();
    audit(req.user, "project.delete", p.name, req.ip);
    return { ok: true };
  }));
  const taskBody = z.object({
    title: z.string().trim().min(2, "Enter a task").max(200), assigneeId: z.number().int().positive().nullable().default(null), due: dateStr.nullable().default(null), done: z.boolean().default(false),
    start: dateStr.nullable().optional(), pct: z.number().int().min(0).max(100).optional(), dependsOn: z.number().int().positive().nullable().optional(),
  });
  type TRowDb = { id: number; project_id: number; title: string; due: string | null; start_date: string | null; depends_on: number | null; done: number; pct: number };
  const dayN = (d: string) => Math.round(Date.parse(d + "T00:00:00Z") / 86400000);
  const shiftDate = (d: string, n: number) => new Date((dayN(d) + n) * 86400000).toISOString().slice(0, 10);
  // A task may not start before the task it depends on ends. Moving a task pushes its dependents later, keeping their length.
  const cascade = (projectId: number, from: number, notes: string[], seen = new Set<number>()) => {
    if (seen.has(from)) return; seen.add(from);
    const pred = sqlite.prepare("SELECT * FROM project_tasks WHERE id=?").get(from) as TRowDb | undefined;
    if (!pred?.due) return;
    for (const d of sqlite.prepare("SELECT * FROM project_tasks WHERE project_id=? AND depends_on=? AND done=0").all(projectId, from) as TRowDb[]) {
      const start = d.start_date ?? d.due; if (!start) continue;
      if (dayN(start) >= dayN(pred.due)) continue;
      const delta = dayN(pred.due) - dayN(start);
      sqlite.prepare("UPDATE project_tasks SET start_date=?, due=? WHERE id=?").run(shiftDate(start, delta), d.due ? shiftDate(d.due, delta) : null, d.id);
      notes.push(`${d.title} moved ${delta} day${delta === 1 ? "" : "s"} later`);
      cascade(projectId, d.id, notes, seen);
    }
  };
  const checkTask = (projectId: number, taskId: number | null, b: z.infer<typeof taskBody>) => {
    if (b.start && b.due && b.start > b.due) throw err(400, "start: The start must be on or before the end");
    if (b.dependsOn) {
      if (b.dependsOn === taskId) throw err(400, "dependsOn: A task cannot depend on itself");
      if (!sqlite.prepare("SELECT 1 FROM project_tasks WHERE id=? AND project_id=?").get(b.dependsOn, projectId)) throw err(400, "dependsOn: Choose a task in this project");
      for (let cur: number | null = b.dependsOn, n = 0; cur && n < 300; n++) {
        if (cur === taskId) throw err(400, "dependsOn: That would make a loop of tasks");
        cur = (sqlite.prepare("SELECT depends_on FROM project_tasks WHERE id=?").get(cur) as { depends_on: number | null } | undefined)?.depends_on ?? null;
      }
    }
  };
  // Pull a start forward to the end of its predecessor when the user saves one that is too early.
  const fitStart = (b: z.infer<typeof taskBody>) => {
    if (!b.dependsOn) return { start: b.start ?? null, due: b.due };
    const pd = (sqlite.prepare("SELECT due FROM project_tasks WHERE id=?").get(b.dependsOn) as { due: string | null }).due;
    let { start, due } = { start: b.start ?? null, due: b.due };
    if (pd && (start ?? due) && dayN((start ?? due)!) < dayN(pd)) { const delta = dayN(pd) - dayN((start ?? due)!); if (start) start = shiftDate(start, delta); if (due) due = shiftDate(due, delta); }
    return { start, due };
  };
  app.post("/api/projects/:id/tasks", agent, wrap((req) => {
    const id = Number(req.params.id); pGet(id);
    const b = parse(taskBody, req.body); activeUser(b.assigneeId); checkTask(id, null, b);
    const n = (sqlite.prepare("SELECT COUNT(*) n FROM project_tasks WHERE project_id=?").get(id) as { n: number }).n;
    if (n >= 200) throw err(400, "A project can hold 200 tasks");
    const f = fitStart(b);
    sqlite.prepare("INSERT INTO project_tasks(project_id,title,assignee_id,due,done,sort,start_date,pct,depends_on) VALUES(?,?,?,?,?,?,?,?,?)").run(id, b.title, b.assigneeId, f.due, b.done ? 1 : 0, n, f.start, b.done ? 100 : b.pct ?? 0, b.dependsOn ?? null);
    return pDetail(id);
  }, 201));
  app.put("/api/projects/:id/tasks/:task", agent, wrap((req) => {
    const id = Number(req.params.id); pGet(id);
    const old = sqlite.prepare("SELECT * FROM project_tasks WHERE id=? AND project_id=?").get(Number(req.params.task), id) as TRowDb | undefined;
    if (!old) throw err(404, "Task not found");
    const b = parse(taskBody, req.body); activeUser(b.assigneeId);
    // Fields the caller leaves out keep their stored values, so older clients do not wipe the schedule.
    const merged = { ...b, start: b.start === undefined ? old.start_date : b.start, dependsOn: b.dependsOn === undefined ? old.depends_on : b.dependsOn };
    checkTask(id, old.id, merged);
    const f = fitStart(merged);
    sqlite.prepare("UPDATE project_tasks SET title=?,assignee_id=?,due=?,done=?,start_date=?,pct=?,depends_on=? WHERE id=?").run(b.title, b.assigneeId, f.due, b.done ? 1 : 0, f.start, b.done ? 100 : b.pct ?? old.pct, merged.dependsOn ?? null, old.id);
    const moved: string[] = []; cascade(id, old.id, moved);
    if (moved.length) { const text = `Schedule slipped after "${b.title}" changed: ${moved.slice(0, 5).join("; ")}`; postUpdate(id, actorOf(req).name, text, false); teamsProject(id, text); }
    if (!!old.done !== b.done) { const text = `${b.done ? "Finished" : "Reopened"}: ${b.title}`; postUpdate(id, actorOf(req).name, text, true); if (b.done) teamsProject(id, text); }
    return pDetail(id);
  }));
  app.delete("/api/projects/:id/tasks/:task", agent, wrap((req) => {
    const id = Number(req.params.id); pGet(id);
    if (!sqlite.prepare("DELETE FROM project_tasks WHERE id=? AND project_id=?").run(Number(req.params.task), id).changes) throw err(404, "Task not found");
    sqlite.prepare("UPDATE project_tasks SET depends_on=NULL WHERE project_id=? AND depends_on=?").run(id, Number(req.params.task));
    return pDetail(id);
  }));
  app.post("/api/projects/:id/updates", agent, wrap((req) => {
    const id = Number(req.params.id); pGet(id);
    const b = parse(z.object({ body: z.string().trim().min(1, "Write an update").max(3000), public: z.boolean().default(true), teams: z.boolean().default(true) }), req.body);
    postUpdate(id, actorOf(req).name, b.body, b.public);
    if (b.teams) teamsProject(id, b.body);
    return pDetail(id);
  }, 201));
  app.post("/api/projects/:id/tickets", agent, wrap((req) => {
    const id = Number(req.params.id); pGet(id);
    const b = parse(z.object({ ticketId: z.number().int().positive() }), req.body);
    if (!ticketStore.raw(b.ticketId)) throw err(404, "Ticket not found");
    sqlite.prepare("INSERT OR IGNORE INTO project_tickets(project_id,ticket_id) VALUES(?,?)").run(id, b.ticketId);
    return pDetail(id);
  }));
  app.delete("/api/projects/:id/tickets/:ticket", agent, wrap((req) => { sqlite.prepare("DELETE FROM project_tickets WHERE project_id=? AND ticket_id=?").run(Number(req.params.id), Number(req.params.ticket)); return pDetail(Number(req.params.id)); }));

  /** Converts a ticket: copies its details into a new project, closes the ticket and points the requester to it. */
  app.post("/api/tickets/:id/convert-to-project", agent, wrap((req) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) throw err(404, "Ticket not found");
    if (t.mergedInto) throw err(409, `Ticket #${t.id} was merged into #${t.mergedInto}. Convert that one.`);
    if (sqlite.prepare("SELECT 1 FROM projects WHERE source_ticket=?").get(t.id)) throw err(409, "This ticket was already converted to a project");
    const b = parse(z.object({
      name: z.string().trim().min(2, "Enter a name").max(120).optional(), ownerId: z.number().int().positive().nullable().optional(),
      targetDate: dateStr.nullable().default(null), priority: z.enum(PRIORITIES).optional(), workflowId: z.number().int().positive().nullable().default(null),
    }), req.body);
    const owner = b.ownerId === undefined ? req.user?.id ?? null : b.ownerId; activeUser(owner);
    const steps = b.workflowId ? (() => { const w = sqlite.prepare("SELECT steps FROM workflow_templates WHERE id=? AND active=1").get(b.workflowId) as { steps: string } | undefined; if (!w) throw err(400, "workflowId: Choose an active workflow"); return JSON.parse(w.steps) as { stage: number; title: string }[]; })() : [];
    const actor = actorOf(req);
    const id = sqlite.transaction(() => {
      const pid = Number(sqlite.prepare("INSERT INTO projects(name,description,owner_id,priority,target_date,status,requester_name,requester_email,department,source_ticket,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(b.name ?? t.subject, t.description, owner, b.priority ?? t.priority, b.targetDate, "planning", t.requesterName, t.requesterEmail, t.department, t.id, now(), now()).lastInsertRowid);
      sqlite.prepare("INSERT INTO project_tickets(project_id,ticket_id) VALUES(?,?)").run(pid, t.id);
      steps.sort((x, y) => x.stage - y.stage).forEach((s, i) => sqlite.prepare("INSERT INTO project_tasks(project_id,title,sort) VALUES(?,?,?)").run(pid, s.title, i));
      postUpdate(pid, actor.name, `Created from ticket #${t.id}`, true);
      return pid;
    })();
    const link = appLink(`/status/${t.id}/${t.accessKey}`);
    commentStore.add({ ticketId: t.id, kind: "reply", authorId: actor.id, authorName: actor.name, body: `This request is now a project: "${b.name ?? t.subject}". We will post progress on your request page${link ? ` (${link})` : ""}. This ticket is closed.`, minutes: 0 });
    if (!["resolved", "closed"].includes(t.status)) ctx.updateTicket(t.id, { status: "closed" }, actor, { quiet: true });
    audit(req.user, "project.convert", `#${t.id} to project ${id}`, req.ip);
    teamsProject(id, `Created from ticket #${t.id}: ${t.subject}`);
    return pDetail(id);
  }, 201));
  /** The project a ticket became, for the agent view. */
  app.get("/api/tickets/:id/project", agent, wrap((req) => {
    const r = sqlite.prepare("SELECT id,name,status FROM projects WHERE id IN (SELECT project_id FROM project_tickets WHERE ticket_id=?) ORDER BY id LIMIT 1").get(Number(req.params.id));
    return r ?? null;
  }));
  /** Requester view: reached with the ticket's private link, shows public progress only. */
  app.get("/api/portal/tickets/:id/:key/project", (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t || t.accessKey !== req.params.key) return res.status(404).json({ message: "Not found" });
    const p = sqlite.prepare("SELECT * FROM projects WHERE source_ticket=?").get(t.id) as P | undefined;
    if (!p) return res.json(null);
    const v = pView(p);
    res.json({ name: v.name, status: v.status, startDate: v.startDate ?? (v.tasks.map((t) => t.start ?? t.due).filter(Boolean).sort()[0] ?? null), targetDate: v.targetDate, progress: v.progress, taskCount: v.tasks.length, doneCount: v.tasks.filter((x) => x.done).length,
      updates: sqlite.prepare("SELECT author,body,created FROM project_updates WHERE project_id=? AND public=1 ORDER BY id DESC LIMIT 30").all(p.id) });
  });

  // ================================================================ changes
  type C = { id: number; title: string; description: string; risk: string; rollback: string; status: string; requester_id: number | null; approver_id: number | null; decided_at: string | null; decision_note: string; starts: string; ends: string; ticket_id: number | null; created: string; updated: string; kind: string; outcome: string; review_note: string; maintenance_id: number | null };
  const cView = (c: C) => ({ id: c.id, title: c.title, description: c.description, risk: c.risk, rollback: c.rollback, status: c.status, requesterName: c.requester_id ? userStore.get(c.requester_id)?.name ?? null : null,
    approverName: c.approver_id ? userStore.get(c.approver_id)?.name ?? null : null, decidedAt: c.decided_at, decisionNote: c.decision_note, starts: c.starts, ends: c.ends, ticketId: c.ticket_id, kind: c.kind, outcome: c.outcome, reviewNote: c.review_note, maintenanceId: c.maintenance_id, conflicts: conflicts(c) });
  const conflicts = (c: { id: number; starts: string; ends: string }) =>
    (sqlite.prepare("SELECT id,title FROM changes WHERE id<>? AND status IN ('submitted','approved','scheduled') AND starts<? AND ends>?").all(c.id, c.ends, c.starts) as { id: number; title: string }[]);
  const cGet = (id: number) => { const c = sqlite.prepare("SELECT * FROM changes WHERE id=?").get(id) as C | undefined; if (!c) throw err(404, "Change not found"); return c; };
  const changeBody = z.object({
    title: z.string().trim().min(2, "Enter a title").max(150), description: z.string().trim().max(5000).default(""),
    risk: z.enum(["low", "medium", "high"]), rollback: z.string().trim().max(3000).default(""),
    kind: z.enum(["standard", "normal", "emergency"]).default("normal"), starts: z.string().datetime({ offset: true }), ends: z.string().datetime({ offset: true }), ticketId: z.number().int().positive().nullable().default(null),
  }).superRefine((v, c) => {
    if (Date.parse(v.ends) <= Date.parse(v.starts)) c.addIssue({ code: "custom", path: ["ends"], message: "The window must end after it starts" });
    if (v.kind === "emergency" && v.description.length < 5) c.addIssue({ code: "custom", path: ["description"], message: "Say why this is an emergency" });
    if (v.risk !== "low" && v.rollback.length < 5) c.addIssue({ code: "custom", path: ["rollback"], message: "Medium and high risk changes need a rollback plan" });
  });
  app.get("/api/changes", agent, wrap(() => (sqlite.prepare("SELECT * FROM changes ORDER BY starts DESC LIMIT 300").all() as C[]).map(cView)));
  app.post("/api/changes", agent, wrap((req) => {
    const b = parse(changeBody, req.body);
    if (b.ticketId && !ticketStore.raw(b.ticketId)) throw err(400, "ticketId: Ticket not found");
    const id = Number(sqlite.prepare("INSERT INTO changes(title,description,risk,rollback,status,requester_id,starts,ends,ticket_id,created,updated,kind) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(b.title, b.description, b.risk, b.rollback, "draft", req.user?.id ?? null, b.starts, b.ends, b.ticketId, now(), now(), b.kind).lastInsertRowid);
    audit(req.user, "change.create", b.title, req.ip);
    return cView(cGet(id));
  }, 201));
  app.put("/api/changes/:id", agent, wrap((req) => {
    const c = cGet(Number(req.params.id));
    if (!["draft", "rejected"].includes(c.status)) throw err(409, "Only a draft or rejected change can be edited");
    const b = parse(changeBody, req.body);
    sqlite.prepare("UPDATE changes SET title=?,description=?,risk=?,rollback=?,starts=?,ends=?,ticket_id=?,kind=?,updated=? WHERE id=?").run(b.title, b.description, b.risk, b.rollback, b.starts, b.ends, b.ticketId, b.kind, now(), c.id);
    return cView(cGet(c.id));
  }));
  app.post("/api/changes/:id/submit", agent, wrap((req) => {
    const c = cGet(Number(req.params.id));
    if (!["draft", "rejected"].includes(c.status)) throw err(409, "This change was already submitted");
    sqlite.prepare("UPDATE changes SET status='submitted',updated=? WHERE id=?").run(now(), c.id);
    audit(req.user, "change.submit", c.title, req.ip);
    if (getSettings().teamsWebhookUrl) void postTeamsCard([{ type: "TextBlock", text: `${c.kind === "emergency" ? "EMERGENCY change" : "Change"} awaiting approval: ${c.title}`, weight: "Bolder" }, { type: "TextBlock", text: `Risk ${c.risk}. Window ${c.starts} to ${c.ends}.`, wrap: true }], appLink("/changes") ? [{ type: "Action.OpenUrl", title: "Review changes", url: appLink("/changes")! }] : []).catch(() => {});
    return cView(cGet(c.id));
  }));
  app.post("/api/changes/:id/decision", admin, wrap((req) => {
    const c = cGet(Number(req.params.id));
    if (c.status !== "submitted") throw err(409, "Only a submitted change can be decided");
    const b = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(1000).default("") }), req.body);
    if (!b.approve && !b.note) throw err(400, "note: Say why it was rejected");
    if (b.approve && c.kind === "emergency" && !b.note) throw err(400, "note: An emergency approval needs a note saying why");
    if (b.approve && c.requester_id === req.user?.id && c.risk !== "low" && c.kind !== "emergency") throw err(403, "Another administrator must approve a medium or high risk change you requested");
    sqlite.prepare("UPDATE changes SET status=?,approver_id=?,decided_at=?,decision_note=?,updated=? WHERE id=?").run(b.approve ? "approved" : "rejected", req.user!.id, now(), b.note, now(), c.id);
    audit(req.user, b.approve ? (c.kind === "emergency" ? "change.emergency_approve" : "change.approve") : "change.reject", c.title, req.ip);
    return cView(cGet(c.id));
  }));
  app.post("/api/changes/:id/status", agent, wrap((req) => {
    const c = cGet(Number(req.params.id));
    const b = parse(z.object({ status: z.enum(["scheduled", "completed", "failed", "cancelled"]), outcome: z.enum(["successful", "issues", "backed_out", "failed"]).optional(), reviewNote: z.string().trim().max(2000).default("") }), req.body);
    const ok: Record<string, string[]> = { scheduled: ["approved"], completed: ["approved", "scheduled"], failed: ["approved", "scheduled"], cancelled: ["draft", "submitted", "approved", "scheduled", "rejected"] };
    if (!ok[b.status].includes(c.status)) throw err(409, `A ${c.status} change cannot be marked ${b.status}`);
    let outcome = c.outcome;
    if (b.status === "completed" || b.status === "failed") {
      outcome = b.outcome ?? "";
      const allowed = b.status === "completed" ? ["successful", "issues", "backed_out"] : ["failed", "backed_out"];
      if (!allowed.includes(outcome)) throw err(400, "outcome: Record how it went before closing the change");
      if (outcome !== "successful" && b.reviewNote.length < 3) throw err(400, "reviewNote: Say what went wrong");
    }
    sqlite.prepare("UPDATE changes SET status=?,outcome=?,review_note=?,updated=? WHERE id=?").run(b.status, outcome, b.status === "completed" || b.status === "failed" ? b.reviewNote : c.review_note, now(), c.id);
    if (b.status === "completed" || b.status === "failed") audit(req.user, "change.review", `${c.title}: ${outcome}`, req.ip);
    return cView(cGet(c.id));
  }));
  /** Agenda for the change advisory board (CAB) meeting, with text to paste into an email or the meeting invite. */
  app.get("/api/changes/cab", agent, wrap(() => {
    const all = (sqlite.prepare("SELECT * FROM changes ORDER BY starts").all() as C[]).map(cView);
    const rank = (c: { kind: string }) => (c.kind === "emergency" ? 0 : 1);
    const awaiting = all.filter((c) => c.status === "submitted").sort((a, b) => rank(a) - rank(b) || Date.parse(a.starts) - Date.parse(b.starts));
    const soon = Date.now() + 14 * 86400000;
    const upcoming = all.filter((c) => ["approved", "scheduled"].includes(c.status) && Date.parse(c.ends) > Date.now() && Date.parse(c.starts) < soon);
    const review = all.filter((c) => ["approved", "scheduled"].includes(c.status) && Date.parse(c.ends) <= Date.now());
    const fmt = (c: ReturnType<typeof cView>) => `#${c.id} ${c.kind === "emergency" ? "[EMERGENCY] " : ""}${c.title} (${c.risk} risk, ${new Date(c.starts).toLocaleString("en-US")} to ${new Date(c.ends).toLocaleString("en-US")}, requested by ${c.requesterName ?? "unknown"})${c.conflicts.length ? ` OVERLAPS ${c.conflicts.map((x) => "#" + x.id).join(", ")}` : ""}${c.rollback ? `\n    Rollback: ${c.rollback}` : ""}`;
    const part = (h: string, rows: ReturnType<typeof cView>[], none: string) => `${h}\n${rows.length ? rows.map((r, i) => `${i + 1}. ${fmt(r)}`).join("\n") : none}`;
    const text = [`Change advisory board agenda, ${new Date().toLocaleDateString("en-US")}`, part("Awaiting a decision", awaiting, "None."), part("Approved, next 14 days", upcoming, "None."), part("Past their window, still need to be closed with an outcome", review, "None.")].join("\n\n");
    return { awaiting, upcoming, review, text };
  }));
  /** Publishes an approved change as a maintenance window: shows the banner and pauses SLA clocks. */
  app.post("/api/changes/:id/maintenance", admin, wrap((req) => {
    const c = cGet(Number(req.params.id));
    if (!["approved", "scheduled"].includes(c.status)) throw err(409, "Only an approved change can be published as a maintenance window");
    if (c.maintenance_id) throw err(409, "This change already has a maintenance window");
    if (Date.parse(c.ends) - Date.parse(c.starts) > 14 * 86400000) throw err(400, "A window can last at most 14 days");
    const r = sqlite.prepare("INSERT INTO maintenance_windows(title,message,starts_at,ends_at,pause_sla,show_banner,created_by,created_at) VALUES(?,?,?,?,1,1,?,?)").run(c.title.slice(0, 120), "", new Date(c.starts).toISOString(), new Date(c.ends).toISOString(), req.user!.name, now());
    sqlite.prepare("UPDATE changes SET maintenance_id=?,updated=? WHERE id=?").run(Number(r.lastInsertRowid), now(), c.id);
    audit(req.user, "change.maintenance", c.title, req.ip);
    return cView(cGet(c.id));
  }));
  app.delete("/api/changes/:id", admin, wrap((req) => { cGet(Number(req.params.id)); sqlite.prepare("DELETE FROM changes WHERE id=?").run(Number(req.params.id)); return { ok: true }; }));

  // ================================================================ problems
  type PR = { id: number; title: string; description: string; status: string; root_cause: string; workaround: string; owner_id: number | null; created: string; updated: string; resolved_at: string | null; kb_article_id: number | null };
  const prView = (p: PR, viewer: { id: number; role: string } | null = null) => ({ kbArticleId: p.kb_article_id, id: p.id, title: p.title, description: p.description, status: p.status, rootCause: p.root_cause, workaround: p.workaround, ownerId: p.owner_id, ownerName: p.owner_id ? userStore.get(p.owner_id)?.name ?? null : null, created: p.created, resolvedAt: p.resolved_at,
    tickets: (sqlite.prepare("SELECT ticket_id FROM problem_tickets WHERE problem_id=?").all(p.id) as { ticket_id: number }[]).filter((r) => !hiddenIds(viewer).includes(r.ticket_id)).map((r) => { const t = ticketStore.raw(r.ticket_id); return { id: r.ticket_id, subject: t?.subject ?? "", status: t?.status ?? "" }; }) });
  const prGet = (id: number) => { const p = sqlite.prepare("SELECT * FROM problems WHERE id=?").get(id) as PR | undefined; if (!p) throw err(404, "Problem not found"); return p; };
  const problemBody = z.object({ title: z.string().trim().min(2, "Enter a title").max(150), description: z.string().trim().max(5000).default(""), status: z.enum(["investigating", "known_error", "resolved"]).default("investigating"),
    rootCause: z.string().trim().max(3000).default(""), workaround: z.string().trim().max(3000).default(""), ownerId: z.number().int().positive().nullable().default(null), ticketIds: z.array(z.number().int().positive()).max(100).default([]) });
  app.get("/api/problems", agent, wrap((req) => (sqlite.prepare("SELECT * FROM problems ORDER BY (status='resolved'), id DESC").all() as PR[]).map((p) => prView(p, req.user ?? null))));
  app.post("/api/problems", agent, wrap((req) => {
    const b = parse(problemBody, req.body); activeUser(b.ownerId);
    for (const id of b.ticketIds) if (!ticketStore.raw(id)) throw err(400, `ticketIds: Ticket #${id} not found`);
    const id = sqlite.transaction(() => {
      const pid = Number(sqlite.prepare("INSERT INTO problems(title,description,status,root_cause,workaround,owner_id,created,updated,resolved_at) VALUES(?,?,?,?,?,?,?,?,?)").run(b.title, b.description, b.status, b.rootCause, b.workaround, b.ownerId, now(), now(), b.status === "resolved" ? now() : null).lastInsertRowid);
      for (const t of b.ticketIds) sqlite.prepare("INSERT OR IGNORE INTO problem_tickets VALUES(?,?)").run(pid, t);
      return pid;
    })();
    audit(req.user, "problem.create", b.title, req.ip);
    return prView(prGet(id), req.user ?? null);
  }, 201));
  app.put("/api/problems/:id", agent, wrap((req) => {
    const p = prGet(Number(req.params.id));
    const b = parse(problemBody.omit({ ticketIds: true }), req.body); activeUser(b.ownerId);
    if (b.status === "known_error" && !b.workaround) throw err(400, "workaround: A known error needs a workaround");
    if (b.status === "resolved" && !b.rootCause) throw err(400, "rootCause: Record the root cause before resolving");
    sqlite.prepare("UPDATE problems SET title=?,description=?,status=?,root_cause=?,workaround=?,owner_id=?,updated=?,resolved_at=? WHERE id=?").run(b.title, b.description, b.status, b.rootCause, b.workaround, b.ownerId, now(), b.status === "resolved" ? p.resolved_at ?? now() : null, p.id);
    return prView(prGet(p.id), req.user ?? null);
  }));
  app.post("/api/problems/:id/tickets", agent, wrap((req) => {
    const p = prGet(Number(req.params.id));
    const b = parse(z.object({ ticketId: z.number().int().positive() }), req.body);
    if (!ticketStore.raw(b.ticketId)) throw err(404, "Ticket not found");
    sqlite.prepare("INSERT OR IGNORE INTO problem_tickets VALUES(?,?)").run(p.id, b.ticketId);
    return prView(prGet(p.id), req.user ?? null);
  }));
  app.delete("/api/problems/:id/tickets/:ticket", agent, wrap((req) => { sqlite.prepare("DELETE FROM problem_tickets WHERE problem_id=? AND ticket_id=?").run(Number(req.params.id), Number(req.params.ticket)); return prView(prGet(Number(req.params.id)), req.user ?? null); }));
  /** Resolves every linked open ticket with a note pointing to the root cause. */
  app.post("/api/problems/:id/resolve-tickets", agent, wrap((req) => {
    const p = prGet(Number(req.params.id));
    if (p.status !== "resolved") throw err(409, "Resolve the problem first");
    const actor = actorOf(req); let n = 0;
    for (const r of sqlite.prepare("SELECT ticket_id FROM problem_tickets WHERE problem_id=?").all(p.id) as { ticket_id: number }[]) {
      const t = ticketStore.raw(r.ticket_id);
      if (!t || t.mergedInto || ["resolved", "closed"].includes(t.status)) continue;
      commentStore.add({ ticketId: t.id, kind: "reply", authorId: actor.id, authorName: actor.name, body: `The underlying cause was found and fixed: ${p.root_cause}`, minutes: 0 });
      ctx.updateTicket(t.id, { status: "resolved" }, actor); n++;
    }
    return { resolved: n };
  }));
  app.get("/api/tickets/:id/problems", agent, wrap((req) => (sqlite.prepare("SELECT p.* FROM problems p JOIN problem_tickets l ON l.problem_id=p.id WHERE l.ticket_id=?").all(Number(req.params.id)) as PR[]).map((p) => ({ id: p.id, title: p.title, status: p.status, workaround: p.status === "known_error" ? p.workaround : "" }))));
  /** Known errors with a workaround, newest first. Used for the list and the banner on a matching ticket. */
  app.get("/api/known-errors", agent, wrap(() => (sqlite.prepare("SELECT * FROM problems WHERE status='known_error' ORDER BY updated DESC").all() as PR[]).map((p) => ({ id: p.id, title: p.title, workaround: p.workaround, kbArticleId: p.kb_article_id }))));
  /** Copies the workaround into the knowledge base as a draft article that someone reviews before it goes public. */
  app.post("/api/problems/:id/publish-kb", agent, wrap((req) => {
    const p = prGet(Number(req.params.id));
    if (!p.workaround) throw err(400, "workaround: Write the workaround first");
    if (p.kb_article_id && sqlite.prepare("SELECT id FROM kb_articles WHERE id=?").get(p.kb_article_id)) throw err(409, "A knowledge base draft already exists for this problem");
    const kw = Array.from(new Set(p.title.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])).slice(0, 12).join(" ");
    const id = Number(sqlite.prepare("INSERT INTO kb_articles(title,keywords,body,audience) VALUES(?,?,?,'draft')").run(`Known issue: ${p.title}`.slice(0, 150), kw, `Workaround:\n${p.workaround}${p.description ? `\n\nAbout the issue:\n${p.description}` : ""}`).lastInsertRowid);
    sqlite.prepare("UPDATE problems SET kb_article_id=?,updated=? WHERE id=?").run(id, now(), p.id);
    audit(req.user, "problem.publish_kb", p.title, req.ip);
    return prView(prGet(p.id), req.user ?? null);
  }));

  // ================================================================ contracts
  type K = { id: number; vendor: string; name: string; kind: string; renews: string; cost_cents: number; notice_days: number; owner_id: number | null; notes: string; asset_tag: string; alerted: string | null };
  const kView = (k: K) => ({ id: k.id, vendor: k.vendor, name: k.name, kind: k.kind, renews: k.renews, costCents: k.cost_cents, noticeDays: k.notice_days, ownerId: k.owner_id, ownerName: k.owner_id ? userStore.get(k.owner_id)?.name ?? null : null, notes: k.notes, assetTag: k.asset_tag,
    daysLeft: Math.round((Date.parse(k.renews + "T12:00:00") - Date.now()) / 86400000) });
  const contractBody = z.object({ vendor: z.string().trim().min(2, "Enter the vendor").max(100), name: z.string().trim().min(2, "Enter a name").max(120), kind: z.enum(["contract", "warranty", "license", "support"]).default("contract"),
    renews: dateStr, costCents: z.number().int().min(0).max(1_000_000_000).default(0), noticeDays: z.number().int().min(0).max(365).default(60), ownerId: z.number().int().positive().nullable().default(null), notes: z.string().trim().max(2000).default(""), assetTag: z.string().trim().max(60).default("") });
  const kRow = (b: z.infer<typeof contractBody>) => [b.vendor, b.name, b.kind, b.renews, b.costCents, b.noticeDays, b.ownerId, b.notes, b.assetTag] as const;
  app.get("/api/contracts", agent, wrap(() => (sqlite.prepare("SELECT * FROM contracts ORDER BY renews").all() as K[]).map(kView)));
  app.post("/api/contracts", admin, wrap((req) => {
    const b = parse(contractBody, req.body); activeUser(b.ownerId);
    const id = Number(sqlite.prepare("INSERT INTO contracts(vendor,name,kind,renews,cost_cents,notice_days,owner_id,notes,asset_tag,created) VALUES(?,?,?,?,?,?,?,?,?,?)").run(...kRow(b), now()).lastInsertRowid);
    audit(req.user, "contract.create", `${b.vendor} ${b.name}`, req.ip);
    return kView(sqlite.prepare("SELECT * FROM contracts WHERE id=?").get(id) as K);
  }, 201));
  app.put("/api/contracts/:id", admin, wrap((req) => {
    const id = Number(req.params.id);
    if (!sqlite.prepare("SELECT 1 FROM contracts WHERE id=?").get(id)) throw err(404, "Contract not found");
    const b = parse(contractBody, req.body); activeUser(b.ownerId);
    sqlite.prepare("UPDATE contracts SET vendor=?,name=?,kind=?,renews=?,cost_cents=?,notice_days=?,owner_id=?,notes=?,asset_tag=?,alerted=NULL WHERE id=?").run(...kRow(b), id);
    return kView(sqlite.prepare("SELECT * FROM contracts WHERE id=?").get(id) as K);
  }));
  app.delete("/api/contracts/:id", admin, wrap((req) => { if (!sqlite.prepare("DELETE FROM contracts WHERE id=?").run(Number(req.params.id)).changes) throw err(404, "Contract not found"); return { ok: true }; }));

  /** Alerts once when a renewal enters its notice window, and again 7 days before. */
  every(3600000, "contract-renewals", async () => {
    const today = localDate();
    for (const k of sqlite.prepare("SELECT * FROM contracts").all() as K[]) {
      const left = Math.round((Date.parse(k.renews + "T12:00:00") - Date.parse(today + "T12:00:00")) / 86400000);
      const stage = left < 0 ? null : left <= 7 ? "7" : left <= k.notice_days ? "notice" : null;
      if (!stage || k.alerted === stage || (k.alerted === "7" && stage === "notice")) continue;
      sqlite.prepare("UPDATE contracts SET alerted=? WHERE id=?").run(stage, k.id);
      const text = `${k.vendor}: ${k.name} renews ${k.renews} (${left} day${left === 1 ? "" : "s"}).${k.cost_cents ? ` Cost $${(k.cost_cents / 100).toFixed(2)}.` : ""}`;
      if (getSettings().teamsWebhookUrl) await postTeamsCard([{ type: "TextBlock", text: "Renewal coming up", weight: "Bolder", color: "Warning" }, { type: "TextBlock", text, wrap: true }], []).catch(() => {});
      const to = k.owner_id ? userStore.get(k.owner_id)?.email : undefined;
      if (to && mailReady()) void sendMail([to], `Renewal: ${k.vendor} ${k.name}`, layout("A renewal is coming up", [text]), "contract-renewal");
    }
  }, 40000);

  // Schedule alerts: a task starting tomorrow or overdue, sent once per task per day to Teams and the assignee.
  sqlite.exec("CREATE TABLE IF NOT EXISTS schedule_alerts (k TEXT PRIMARY KEY, at TEXT NOT NULL)");
  every(3600000, "schedule-alerts", async () => {
    const today = localDate(), tomorrow = addDays(today, 1);
    const rows = sqlite.prepare("SELECT t.*, p.name pname FROM project_tasks t JOIN projects p ON p.id=t.project_id WHERE t.done=0 AND p.status IN ('planning','active')").all() as (TRowDb & { pname: string; assignee_id: number | null })[];
    for (const t of rows) {
      const kind = t.start_date === tomorrow ? "starts" : t.due && t.due < today ? "overdue" : null;
      if (!kind) continue;
      const key = `${t.id}:${kind}:${kind === "overdue" ? today : tomorrow}`;
      if (sqlite.prepare("INSERT OR IGNORE INTO schedule_alerts(k,at) VALUES(?,?)").run(key, now()).changes === 0) continue;
      const text = kind === "starts" ? `Starts tomorrow: ${t.title} (${t.pname})` : `Overdue since ${t.due}: ${t.title} (${t.pname})`;
      if (getSettings().teamsWebhookUrl) await postTeamsCard([{ type: "TextBlock", text: kind === "starts" ? "Task starting soon" : "Task overdue", weight: "Bolder", color: kind === "starts" ? "Default" : "Attention" }, { type: "TextBlock", text, wrap: true }], []).catch(() => {});
      const to = t.assignee_id ? userStore.get(t.assignee_id)?.email : undefined;
      if (to && mailReady()) void sendMail([to], text, layout(kind === "starts" ? "A task starts tomorrow" : "A task is overdue", [text]), "schedule-alert");
    }
    sqlite.prepare("DELETE FROM schedule_alerts WHERE at < ?").run(new Date(Date.now() - 14 * 86400000).toISOString());
  }, 50000);
}
