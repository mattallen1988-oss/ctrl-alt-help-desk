// Multi-team ticket workflows (onboarding, offboarding and similar).
// A template is an ordered list of stages; each step belongs to a support team.
// Starting a workflow copies the steps onto the ticket as tasks. Only the earliest
// unfinished stage is open; later stages unlock when every task in it is done or skipped.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, getSettings, now, userStore } from "./storage";
import { notifyWorkflowStep } from "./teams";
import { workflowPersonSchema, type WorkflowPerson } from "@shared/schema";
import { snipeit, snipeConfigured } from "./snipeit";
import { accessHeldBy } from "./access";
import { today } from "./procurement";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS workflow_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  portal INTEGER NOT NULL DEFAULT 0,
  auto_resolve INTEGER NOT NULL DEFAULT 0,
  steps TEXT NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket INTEGER NOT NULL REFERENCES tickets(id),
  template INTEGER,
  name TEXT NOT NULL,
  auto_resolve INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Running',
  started_by INTEGER,
  started_by_name TEXT NOT NULL,
  created TEXT NOT NULL,
  completed TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_one_running ON workflow_runs(ticket) WHERE status='Running';
CREATE TABLE IF NOT EXISTS workflow_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run INTEGER NOT NULL REFERENCES workflow_runs(id),
  ticket INTEGER NOT NULL REFERENCES tickets(id),
  stage INTEGER NOT NULL,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL,
  assignee INTEGER,
  status TEXT NOT NULL DEFAULT 'waiting',
  note TEXT NOT NULL DEFAULT '',
  done_by INTEGER,
  done_by_name TEXT,
  done_at TEXT,
  opened_at TEXT
);
CREATE INDEX IF NOT EXISTS workflow_tasks_open ON workflow_tasks(status, team);
`);
for (const ddl of [
  "ALTER TABLE workflow_templates ADD COLUMN kind TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE workflow_runs ADD COLUMN person TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE workflow_runs ADD COLUMN person_email TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE workflow_runs ADD COLUMN event_date TEXT",
  "ALTER TABLE workflow_runs ADD COLUMN supervisor TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE workflow_tasks ADD COLUMN due TEXT",
]) { try { sqlite.exec(ddl); } catch { /* column already there */ } }
// Templates made before kinds existed: tag the two defaults once so the employee fields appear.
sqlite.prepare("UPDATE workflow_templates SET kind='onboarding' WHERE kind='' AND name='Employee onboarding'").run();
sqlite.prepare("UPDATE workflow_templates SET kind='offboarding' WHERE kind='' AND name='Employee offboarding'").run();

export const stepSchema = z.object({
  stage: z.number().int().min(1).max(20),
  title: z.string().trim().min(2, "Each step needs a title").max(200),
  team: z.string().trim().min(1, "Choose a team for each step").max(60),
  instructions: z.string().trim().max(2000).default(""),
  // Days from the start or last day when this step is due. Negative is before. Empty means no due date.
  dueDays: z.number().int().min(-60).max(60).nullable().default(null),
});
export const templateSchema = z.object({
  name: z.string().trim().min(2, "Name the workflow").max(120),
  description: z.string().trim().max(500).default(""),
  active: z.boolean().default(true),
  portal: z.boolean().default(false),
  autoResolve: z.boolean().default(false),
  kind: z.enum(["", "onboarding", "offboarding"]).default(""),
  steps: z.array(stepSchema).min(1, "Add at least one step").max(50),
});
type Step = z.infer<typeof stepSchema>;
type Actor = { id: number | null; name: string };
type TemplateRow = { kind: string; id: number; name: string; description: string; active: number; portal: number; auto_resolve: number; steps: string; created: string; updated: string };
type TaskRow = { id: number; run: number; ticket: number; stage: number; position: number; title: string; instructions: string; team: string; assignee: number | null; status: string; note: string; done_by: number | null; done_by_name: string | null; done_at: string | null; opened_at: string | null; due: string | null };
type RunRow = { person: string; person_email: string; event_date: string | null; supervisor: string; id: number; ticket: number; template: number | null; name: string; auto_resolve: number; status: string; started_by: number | null; started_by_name: string; created: string; completed: string | null };

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const view = (r: TemplateRow) => ({
  id: r.id, name: r.name, description: r.description, active: !!r.active, portal: !!r.portal, autoResolve: !!r.auto_resolve, kind: r.kind,
  steps: JSON.parse(r.steps) as Step[], updated: r.updated,
});
const teamNames = () => getSettings().supportTeams.map((t) => t.name);
const sortSteps = (steps: Step[]) => steps.map((s, i) => ({ s, i })).sort((a, b) => a.s.stage - b.s.stage || a.i - b.i).map((x) => x.s);

function checkTeams(steps: Step[]) {
  const names = teamNames();
  const missing = Array.from(new Set(steps.map((s) => s.team).filter((t) => !names.includes(t))));
  if (missing.length) throw fail(400, `Unknown support team: ${missing.join(", ")}. Add it under Settings > Support teams or pick another team.`);
}

// ---------- Default templates (created once, editable afterwards) ----------
const DEFAULTS: z.input<typeof templateSchema>[] = [
  {
    name: "Employee onboarding",
    description: "New hire or transfer. Include the employee's name, title, department, supervisor and start date.",
    portal: true,
    autoResolve: true,
    kind: "onboarding",
    steps: [
      { stage: 1, dueDays: -5, team: "Help Desk", title: "Create the Entra ID / Active Directory account and assign the Microsoft 365 license" },
      { stage: 1, dueDays: -5, team: "Security", title: "Add security groups and role-based access approved by the supervisor" },
      { stage: 2, dueDays: -2, team: "Help Desk", title: "Prepare the computer and check it out to the employee in Snipe-IT" },
      { stage: 2, dueDays: -2, team: "Telecom", title: "Set up the desk phone, extension and voicemail" },
      { stage: 2, dueDays: -2, team: "Applications", title: "Create department application accounts" },
      { stage: 2, dueDays: -2, team: "GIS", title: "Grant ArcGIS or GIS data access if the role needs it", instructions: "Skip with a note if the role does not use GIS." },
      { stage: 3, dueDays: 0, team: "Help Desk", title: "First-day setup with the employee: sign-in, MFA enrollment and printer mapping" },
    ],
  },
  {
    name: "Employee offboarding",
    description: "Separation or transfer out. Include the employee's name, last day and who should receive their files and mailbox.",
    portal: true,
    autoResolve: true,
    kind: "offboarding",
    steps: [
      { stage: 1, dueDays: 0, team: "Security", title: "Disable sign-in, revoke sessions and reset MFA at end of last shift" },
      { stage: 1, dueDays: 0, team: "Telecom", title: "Forward or reassign the extension and voicemail" },
      { stage: 2, dueDays: 0, team: "Applications", title: "Remove department application access" },
      { stage: 2, dueDays: 0, team: "GIS", title: "Release any ArcGIS license and transfer owned content", instructions: "Skip with a note if the employee had no GIS access." },
      { stage: 2, dueDays: 0, team: "Help Desk", title: "Collect the computer and accessories and check them in to Snipe-IT" },
      { stage: 3, dueDays: 3, team: "Help Desk", title: "Convert the mailbox to shared or retain it per the records schedule, then remove the license" },
    ],
  },
];
function seedTemplates() {
  const n = (sqlite.prepare("SELECT COUNT(*) AS c FROM workflow_templates").get() as { c: number }).c;
  if (n) return;
  const names = teamNames();
  for (const d of DEFAULTS) {
    const t = templateSchema.parse(d);
    const steps = t.steps.map((s) => (names.includes(s.team) ? s : { ...s, team: names[0] }));
    sqlite
      .prepare("INSERT INTO workflow_templates(name,description,active,portal,auto_resolve,kind,steps,created,updated) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(t.name, t.description, 1, t.portal ? 1 : 0, t.autoResolve ? 1 : 0, t.kind, JSON.stringify(sortSteps(steps)), now(), now());
  }
}

// ---------- Engine ----------
const getTemplate = (id: number) => sqlite.prepare("SELECT * FROM workflow_templates WHERE id=?").get(id) as TemplateRow | undefined;

/** Throws a 4xx error if the template cannot be started. Used before creating a ticket. */
export function assertStartable(templateId: number, opts: { portal?: boolean } = {}) {
  const t = getTemplate(templateId);
  if (!t || !t.active || (opts.portal && !t.portal)) throw fail(400, "That workflow is not available");
  checkTeams(JSON.parse(t.steps));
  return t;
}

function note(ticket: number, actor: Actor, body: string) {
  commentStore.add({ ticketId: ticket, kind: "system", authorId: actor.id, authorName: actor.name, body, minutes: 0 });
}

/** Opens the earliest unfinished stage, re-blocks anything later, and completes the run when nothing is left. */
function advance(runId: number, actor: Actor): { opened: TaskRow[]; completed: boolean } {
  const tasks = sqlite.prepare("SELECT * FROM workflow_tasks WHERE run=? ORDER BY stage, position").all(runId) as TaskRow[];
  const left = tasks.filter((t) => t.status === "waiting" || t.status === "open");
  const run = sqlite.prepare("SELECT * FROM workflow_runs WHERE id=?").get(runId) as RunRow;
  if (!left.length) {
    sqlite.prepare("UPDATE workflow_runs SET status='Complete', completed=? WHERE id=? AND status='Running'").run(now(), runId);
    note(run.ticket, actor, `Workflow complete: ${run.name}`);
    return { opened: [], completed: true };
  }
  const stage = Math.min(...left.map((t) => t.stage));
  sqlite.prepare("UPDATE workflow_tasks SET status='waiting', opened_at=NULL WHERE run=? AND status='open' AND stage>?").run(runId, stage);
  const opened = left.filter((t) => t.stage === stage && t.status === "waiting");
  const stamp = now();
  for (const t of opened) sqlite.prepare("UPDATE workflow_tasks SET status='open', opened_at=? WHERE id=?").run(stamp, t.id);
  const stages = Array.from(new Set(tasks.map((t) => t.stage)));
  if (opened.length) note(run.ticket, actor, `Workflow stage ${stages.indexOf(stage) + 1} of ${stages.length} is ready: ${opened.map((t) => `${t.title} (${t.team})`).join("; ")}`);
  return { opened, completed: false };
}

function announce(ticketId: number, runName: string, opened: TaskRow[]) {
  if (!opened.length || !getSettings().teamsNotifyWorkflow) return;
  const t = ticketStore.get(ticketId);
  if (!t) return;
  const all = sqlite.prepare("SELECT DISTINCT stage FROM workflow_tasks WHERE run=? ORDER BY stage").all(opened[0].run) as { stage: number }[];
  const stages = all.map((r) => r.stage);
  const stage = `${stages.indexOf(opened[0].stage) + 1} of ${stages.length}`;
  const byTeam = new Map<string, TaskRow[]>();
  for (const o of opened) byTeam.set(o.team, [...(byTeam.get(o.team) ?? []), o]);
  for (const [team, steps] of Array.from(byTeam)) {
    notifyWorkflowStep(t, {
      team,
      workflow: runName,
      stage,
      steps: steps.map((st) => ({ title: st.title, instructions: st.instructions, assignee: st.assignee ? userStore.get(st.assignee)?.name ?? null : null })),
    });
  }
}

const addDays = (date: string, n: number) => new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const nice = (date: string) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Offboarding: list what the person holds so nothing is missed. Best effort, never blocks the workflow. */
async function returnList(ticketId: number, person: WorkflowPerson, actor: Actor) {
  const lines: string[] = [];
  try {
    if (person.email && snipeConfigured()) {
      const assets = await snipeit.assetsForEmail(person.email);
      lines.push(assets.length ? `Equipment assigned in Snipe-IT to collect: ${assets.map((a) => `${a.assetTag} ${a.name || a.model}`.trim()).join("; ")}` : "No equipment is assigned to this email in Snipe-IT.");
    } else lines.push(person.email ? "Snipe-IT is not connected, so equipment could not be listed." : "No email was given, so equipment was not looked up in Snipe-IT.");
  } catch { lines.push("Equipment could not be looked up in Snipe-IT right now. Check the asset list by hand."); }
  try {
    const grants = accessHeldBy(person.email, person.name);
    lines.push(grants.length ? `Access on record to remove: ${grants.map((g: any) => `${g.access_level} on ${g.item}`).join("; ")}` : "No access is recorded for this person in the access register.");
  } catch { /* register unavailable */ }
  note(ticketId, actor, `Return list for ${person.name}. ${lines.join(". ")}.`);
}

export function startWorkflow(ticketId: number, templateId: number, actor: Actor, opts: { portal?: boolean; person?: WorkflowPerson | null } = {}) {
  const tpl = assertStartable(templateId, opts);
  if (!ticketStore.get(ticketId)) throw fail(404, "Ticket not found");
  const steps = sortSteps(JSON.parse(tpl.steps) as Step[]);
  const result = sqlite
    .transaction(() => {
      const running = sqlite.prepare("SELECT id FROM workflow_runs WHERE ticket=? AND status='Running'").get(ticketId);
      if (running) throw fail(409, "This ticket already has a workflow in progress. Finish or cancel it first.");
      const person = opts.person ?? null;
      const run = sqlite
        .prepare("INSERT INTO workflow_runs(ticket,template,name,auto_resolve,started_by,started_by_name,created,person,person_email,event_date,supervisor) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(ticketId, tpl.id, tpl.name, tpl.auto_resolve, actor.id, actor.name, now(), person?.name ?? "", person?.email ?? "", person?.date ?? null, person?.supervisor ?? "");
      const runId = Number(run.lastInsertRowid);
      const ins = sqlite.prepare("INSERT INTO workflow_tasks(run,ticket,stage,position,title,instructions,team,due) VALUES(?,?,?,?,?,?,?,?)");
      steps.forEach((s, i) => ins.run(runId, ticketId, s.stage, i, s.title, s.instructions, s.team, person && s.dueDays !== null && s.dueDays !== undefined ? addDays(person.date, s.dueDays) : null));
      if (person) note(ticketId, actor, `${tpl.kind === "offboarding" ? "Last day" : tpl.kind === "onboarding" ? "Start date" : "Date"}: ${nice(person.date)}. Employee: ${person.name}${person.supervisor ? `. Supervisor: ${person.supervisor}` : ""}.`);
      const stageCount = new Set(steps.map((s) => s.stage)).size;
      note(ticketId, actor, `Workflow started: ${tpl.name} (${steps.length} step${steps.length === 1 ? "" : "s"} across ${stageCount} stage${stageCount === 1 ? "" : "s"})`);
      return { runId, ...advance(runId, actor) };
    })
    .immediate();
  announce(ticketId, tpl.name, result.opened);
  if (tpl.kind === "offboarding" && opts.person) void returnList(ticketId, opts.person, actor);
  return result.runId;
}

function runsFor(ticketId: number) {
  const runs = sqlite.prepare("SELECT * FROM workflow_runs WHERE ticket=? ORDER BY id DESC").all(ticketId) as RunRow[];
  const names = new Map((sqlite.prepare("SELECT id,name FROM users").all() as { id: number; name: string }[]).map((u) => [u.id, u.name]));
  return runs.map((r) => {
    const tasks = sqlite.prepare("SELECT * FROM workflow_tasks WHERE run=? ORDER BY stage, position").all(r.id) as TaskRow[];
    return {
      person: r.person, personEmail: r.person_email, eventDate: r.event_date, supervisor: r.supervisor,
      id: r.id, name: r.name, status: r.status, startedBy: r.started_by_name, created: r.created, completed: r.completed, autoResolve: !!r.auto_resolve,
      tasks: tasks.map((t) => ({
        id: t.id, stage: t.stage, title: t.title, instructions: t.instructions, team: t.team, status: t.status, note: t.note,
        assigneeId: t.assignee, assigneeName: t.assignee ? names.get(t.assignee) ?? null : null, doneBy: t.done_by_name, doneAt: t.done_at, openedAt: t.opened_at, due: t.due, overdue: !!t.due && t.due < today() && (t.status === "open" || t.status === "waiting"),
      })),
    };
  });
}

const myTeams = (userId: number) => getSettings().supportTeams.filter((t) => t.members.includes(userId)).map((t) => t.name);
export function openTaskCount(userId: number) {
  const teams = myTeams(userId);
  const r = sqlite
    .prepare(`SELECT COUNT(*) AS c FROM workflow_tasks WHERE status='open' AND (assignee=? ${teams.length ? `OR team IN (${teams.map(() => "?").join(",")})` : ""})`)
    .get(userId, ...teams) as { c: number };
  return r.c;
}

// ---------- Routes ----------
const taskAction = z.object({
  action: z.enum(["complete", "skip", "reopen", "assign"]),
  note: z.string().trim().max(1000).default(""),
  assigneeId: z.number().int().positive().nullable().optional(),
});

export function registerWorkflows(
  app: Express,
  agent: RequestHandler,
  admin: RequestHandler,
  resolveTicket: (ticketId: number, actor: Actor) => void,
) {
  seedTemplates();
  const actorOf = (req: Request): Actor => ({ id: req.user!.id, name: req.user!.name });
  const isAdmin = (req: Request) => req.user!.role === "admin";
  const send = (res: any, e: any) => res.status(e.status || 500).json({ message: e.status ? e.message : "Workflow update failed" });

  app.get("/api/workflows", agent, (_req, res) => {
    res.json((sqlite.prepare("SELECT * FROM workflow_templates ORDER BY name").all() as TemplateRow[]).map(view));
  });
  app.get("/api/portal/workflows", (_req, res) => {
    if (!getSettings().portalEnabled) return res.json([]);
    res.json((sqlite.prepare("SELECT * FROM workflow_templates WHERE active=1 AND portal=1 ORDER BY name").all() as TemplateRow[]).map((r) => ({ id: r.id, name: r.name, description: r.description, kind: r.kind })));
  });
  const save = (id: number | null) => (req: Request, res: any) => {
    const b = templateSchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the workflow" });
    try {
      checkTeams(b.data.steps);
      const steps = JSON.stringify(sortSteps(b.data.steps));
      const v = [b.data.name, b.data.description, b.data.active ? 1 : 0, b.data.portal ? 1 : 0, b.data.autoResolve ? 1 : 0, b.data.kind, steps];
      if (id === null) {
        const r = sqlite.prepare("INSERT INTO workflow_templates(name,description,active,portal,auto_resolve,kind,steps,created,updated) VALUES(?,?,?,?,?,?,?,?,?)").run(...v, now(), now());
        return res.status(201).json(view(getTemplate(Number(r.lastInsertRowid))!));
      }
      const r = sqlite.prepare("UPDATE workflow_templates SET name=?,description=?,active=?,portal=?,auto_resolve=?,kind=?,steps=?,updated=? WHERE id=?").run(...v, now(), id);
      if (!r.changes) return res.status(404).json({ message: "Workflow not found" });
      res.json(view(getTemplate(id)!));
    } catch (e: any) {
      if (String(e.message).includes("UNIQUE")) return res.status(409).json({ message: "A workflow with that name already exists" });
      send(res, e);
    }
  };
  app.post("/api/workflows", admin, save(null));
  app.put("/api/workflows/:wid", admin, (req, res) => save(Number(req.params.wid))(req, res));
  app.delete("/api/workflows/:wid", admin, (req, res) => {
    // Running and past workflows keep their own copy of the steps
    sqlite.prepare("UPDATE workflow_runs SET template=NULL WHERE template=?").run(req.params.wid);
    sqlite.prepare("UPDATE ticket_templates SET workflow_id=NULL WHERE workflow_id=?").run(req.params.wid);
    const r = sqlite.prepare("DELETE FROM workflow_templates WHERE id=?").run(req.params.wid);
    if (!r.changes) return res.status(404).json({ message: "Workflow not found" });
    res.json({ ok: true });
  });

  app.get("/api/tickets/:id/workflows", agent, (req, res) => {
    if (!ticketStore.get(Number(req.params.id))) return res.status(404).json({ message: "Ticket not found" });
    res.json(runsFor(Number(req.params.id)));
  });
  app.post("/api/tickets/:id/workflows", agent, (req, res) => {
    const b = z.object({ templateId: z.number().int().positive(), person: workflowPersonSchema.nullable().optional() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.path[0] === "person" ? b.error.issues[0].message : "Choose a workflow" });
    try {
      startWorkflow(Number(req.params.id), b.data.templateId, actorOf(req), { person: b.data.person });
      res.status(201).json(runsFor(Number(req.params.id)));
    } catch (e) {
      send(res, e);
    }
  });
  app.post("/api/tickets/:id/workflows/:run/cancel", agent, (req, res) => {
    const t = ticketStore.get(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    if (!isAdmin(req) && t.assigneeId !== req.user!.id) return res.status(403).json({ message: "Only an admin or the ticket's assignee can cancel a workflow" });
    const reason = z.string().trim().max(500).catch("").parse(req.body?.reason);
    const done = sqlite
      .transaction(() => {
        const r = sqlite.prepare("UPDATE workflow_runs SET status='Cancelled', completed=? WHERE id=? AND ticket=? AND status='Running'").run(now(), req.params.run, t.id);
        if (!r.changes) return false;
        sqlite.prepare("UPDATE workflow_tasks SET status='cancelled' WHERE run=? AND status IN ('waiting','open')").run(req.params.run);
        note(t.id, actorOf(req), `Workflow cancelled${reason ? `: ${reason}` : ""}`);
        return true;
      })
      .immediate();
    if (!done) return res.status(409).json({ message: "This workflow is not running" });
    res.json(runsFor(t.id));
  });

  app.get("/api/workflow-tasks", agent, (req, res) => {
    const teams = myTeams(req.user!.id);
    const rows = sqlite
      .prepare(
        `SELECT w.id, w.ticket, w.title, w.team, w.stage, w.status, w.assignee, w.opened_at AS openedAt, w.due, r.person, r.event_date AS eventDate, r.name AS workflow, t.subject, t.priority, u.name AS assigneeName
         FROM workflow_tasks w JOIN workflow_runs r ON r.id=w.run JOIN tickets t ON t.id=w.ticket LEFT JOIN users u ON u.id=w.assignee
         WHERE w.status='open' AND (w.assignee=? ${teams.length ? `OR w.team IN (${teams.map(() => "?").join(",")})` : ""})
         ORDER BY (w.due IS NULL), w.due ASC, w.opened_at ASC, w.id ASC LIMIT 500`,
      )
      .all(req.user!.id, ...teams);
    res.json({ teams, tasks: (rows as { due: string | null }[]).map((r) => ({ ...r, overdue: !!r.due && r.due < today() })) });
  });

  /** Onboarding and offboarding checklists that have a date, soonest first. */
  app.get("/api/workflow-upcoming", agent, (_req, res) => {
    const rows = sqlite
      .prepare(
        `SELECT r.id AS run, r.ticket, r.name AS workflow, r.person, r.supervisor, r.event_date AS eventDate, tpl.kind,
           (SELECT COUNT(*) FROM workflow_tasks w WHERE w.run=r.id) AS total,
           (SELECT COUNT(*) FROM workflow_tasks w WHERE w.run=r.id AND w.status IN ('done','skipped')) AS finished,
           (SELECT COUNT(*) FROM workflow_tasks w WHERE w.run=r.id AND w.status IN ('open','waiting') AND w.due < ?) AS late
         FROM workflow_runs r LEFT JOIN workflow_templates tpl ON tpl.id=r.template
         WHERE r.status='Running' AND r.event_date IS NOT NULL ORDER BY r.event_date ASC, r.id ASC LIMIT 100`,
      )
      .all(today());
    res.json(rows);
  });

  app.post("/api/workflow-tasks/:task", agent, (req, res) => {
    const b = taskAction.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Invalid task update" });
    const { action, note: text, assigneeId } = b.data;
    const actor = actorOf(req);
    try {
      const out = sqlite
        .transaction(() => {
          const task = sqlite.prepare("SELECT * FROM workflow_tasks WHERE id=?").get(req.params.task) as TaskRow | undefined;
          if (!task) throw fail(404, "Task not found");
          const run = sqlite.prepare("SELECT * FROM workflow_runs WHERE id=?").get(task.run) as RunRow;
          if (run.status !== "Running") throw fail(409, "This workflow is no longer running");
          const member = myTeams(req.user!.id).includes(task.team);
          const allowed = isAdmin(req) || member || task.assignee === req.user!.id;
          if (!allowed) throw fail(403, `Only ${task.team} members, the task assignee or an admin can update this step`);
          if (action === "assign") {
            const target = assigneeId ?? null;
            if (target !== null && target !== req.user!.id && !isAdmin(req)) throw fail(403, "Only admins can assign a step to someone else");
            if (target !== null) {
              const u = sqlite.prepare("SELECT active FROM users WHERE id=?").get(target) as { active: number } | undefined;
              if (!u?.active) throw fail(400, "That agent does not exist or is inactive");
            }
            sqlite.prepare("UPDATE workflow_tasks SET assignee=? WHERE id=?").run(target, task.id);
            return { opened: [] as TaskRow[], completed: false, run };
          }
          if (action === "reopen") {
            if (task.status !== "done" && task.status !== "skipped") throw fail(409, "Only finished steps can be reopened");
            sqlite.prepare("UPDATE workflow_tasks SET status='waiting', done_by=NULL, done_by_name=NULL, done_at=NULL, note=? WHERE id=?").run(text, task.id);
            note(task.ticket, actor, `Workflow step reopened: ${task.title} (${task.team})${text ? ` - ${text}` : ""}`);
            return { ...advance(run.id, actor), run };
          }
          if (task.status !== "open") throw fail(409, task.status === "waiting" ? "This step is waiting on an earlier stage" : "This step is already finished");
          if (action === "skip" && !text) throw fail(400, "Add a short reason for skipping this step");
          const status = action === "complete" ? "done" : "skipped";
          const r = sqlite
            .prepare("UPDATE workflow_tasks SET status=?, note=?, done_by=?, done_by_name=?, done_at=? WHERE id=? AND status='open'")
            .run(status, text, actor.id, actor.name, now(), task.id);
          if (!r.changes) throw fail(409, "Someone else just updated this step");
          note(task.ticket, actor, `Workflow step ${status === "done" ? "completed" : "skipped"}: ${task.title} (${task.team})${text ? ` - ${text}` : ""}`);
          return { ...advance(run.id, actor), run };
        })
        .immediate();
      announce(out.run.ticket, out.run.name, out.opened);
      if (out.completed && out.run.auto_resolve) {
        try {
          resolveTicket(out.run.ticket, actor);
        } catch (e) {
          console.warn(`[workflow] could not auto-resolve ticket ${out.run.ticket}: ${(e as Error).message}`);
        }
      }
      res.json(runsFor(out.run.ticket));
    } catch (e) {
      send(res, e);
    }
  });
}

/** Demo only: show an onboarding workflow part-way through on the sample new-hire ticket. */
export function seedDemoWorkflow() {
  if (process.env.SEED_DEMO !== "true") return;
  if ((sqlite.prepare("SELECT COUNT(*) AS c FROM workflow_runs").get() as { c: number }).c) return;
  const ticket = sqlite.prepare("SELECT id FROM tickets WHERE subject LIKE 'New hire laptop%' LIMIT 1").get() as { id: number } | undefined;
  const tpl = sqlite.prepare("SELECT id FROM workflow_templates WHERE name='Employee onboarding'").get() as { id: number } | undefined;
  if (!ticket || !tpl) return;
  const actor = { id: null, name: "Demo data" };
  const runId = startWorkflow(ticket.id, tpl.id, actor);
  const first = sqlite.prepare("SELECT id FROM workflow_tasks WHERE run=? AND status='open' ORDER BY position LIMIT 1").get(runId) as { id: number };
  sqlite.prepare("UPDATE workflow_tasks SET status='done', note='Account jdoe created, E3 license assigned', done_by_name='Jordan Reyes', done_at=? WHERE id=?").run(now(), first.id);
  note(ticket.id, actor, "Workflow step completed: Create the Entra ID / Active Directory account and assign the Microsoft 365 license (Help Desk)");
}
