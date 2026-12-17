// Role-based access: each role gives each area of the help desk no access, view only, or edit.
// Admin always has everything. A middleware checks every /api request against the signed-in user's role,
// so a hidden menu item is never the only protection.
import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { sqlite, now } from "./storage";
import { audit } from "./audit";

export const AREAS = [
  { key: "tickets", label: "Tickets", help: "Queues, ticket detail, replies, merging, exports" },
  { key: "assets", label: "Assets (Snipe-IT)", help: "Asset lookups, checkout, check-in" },
  { key: "knowledge", label: "Knowledge base", help: "Articles and suggestions" },
  { key: "workflows", label: "Workflows and team tasks", help: "Onboarding and offboarding steps" },
  { key: "projects", label: "Projects, changes, problems", help: "Gantt, baselines, change calendar" },
  { key: "finance", label: "Budgets, quotes, contracts", help: "Costs, purchase approvals, vendors" },
  { key: "access", label: "Access register", help: "Licenses, reviews, removals" },
  { key: "publicsafety", label: "Public safety", help: "Paging, on-call, CJIS flag and report" },
  { key: "reports", label: "Reports", help: "SLA, cost and weekly reports" },
  { key: "automation", label: "Automation", help: "Rules, governance, recurring tickets" },
  { key: "canned", label: "Canned responses", help: "Saved replies" },
  { key: "wallboard", label: "Wallboard", help: "The big-screen view" },
] as const;
export type AreaKey = (typeof AREAS)[number]["key"];
export type Level = 0 | 1 | 2; // none, view, edit
export type Access = Record<AreaKey, Level>;

const all = (l: Level): Access => Object.fromEntries(AREAS.map((a) => [a.key, l])) as Access;
const mk = (o: Partial<Access>, base: Level = 0): Access => ({ ...all(base), ...o });

/** Ready-made roles. "agent" keeps today's behaviour: everything except admin-only settings. */
const PRESETS: { key: string; label: string; access: Access; locked?: boolean }[] = [
  { key: "agent", label: "Agent", access: all(2), locked: true },
  { key: "helpdesk", label: "Help desk technician", access: mk({ tickets: 2, assets: 2, knowledge: 2, workflows: 2, projects: 1, canned: 2, access: 1, wallboard: 1 }) },
  { key: "public_safety", label: "Public safety technician", access: mk({ tickets: 2, assets: 2, knowledge: 2, workflows: 2, publicsafety: 2, canned: 2, wallboard: 1, projects: 1 }) },
  { key: "manager", label: "Manager", access: mk({ tickets: 1, assets: 1, knowledge: 1, workflows: 1, projects: 2, finance: 1, access: 1, publicsafety: 1, reports: 2, wallboard: 1 }) },
  { key: "finance", label: "Finance", access: mk({ tickets: 1, finance: 2, reports: 1 }) },
  { key: "auditor", label: "Auditor (reports only)", access: mk({ reports: 1 }) },
  { key: "viewer", label: "Read-only", access: mk({ tickets: 1, knowledge: 1, wallboard: 1, workflows: 1, projects: 1 }) },
];

sqlite.exec(`CREATE TABLE IF NOT EXISTS roles (key TEXT PRIMARY KEY, label TEXT NOT NULL, access TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`);
const insertPreset = sqlite.prepare("INSERT OR IGNORE INTO roles(key,label,access,builtin,created_at) VALUES(?,?,?,1,?)");
for (const p of PRESETS) insertPreset.run(p.key, p.label, JSON.stringify(p.access), now());

type RoleRow = { key: string; label: string; access: string; builtin: number };
const clean = (raw: unknown): Access => {
  const out = all(0);
  if (raw && typeof raw === "object") for (const a of AREAS) { const v = (raw as Record<string, unknown>)[a.key]; if (v === 0 || v === 1 || v === 2) out[a.key] = v; }
  return out;
};
export function accessFor(role: string): Access {
  if (role === "admin") return all(2);
  const r = sqlite.prepare("SELECT access FROM roles WHERE key=?").get(role) as { access: string } | undefined;
  if (!r) return all(0); // a role that no longer exists gets nothing
  try { return clean(JSON.parse(r.access)); } catch { return all(0); }
}
export const roleExists = (key: string) => key === "admin" || !!sqlite.prepare("SELECT 1 FROM roles WHERE key=?").get(key);

// Which area each API path belongs to. The first match wins. Paths that match nothing are open to any signed-in user.
const MAP: [RegExp, AreaKey][] = [
  [/^\/tickets\/\d+\/cjis(\/|$)/, "publicsafety"],
  [/^\/tickets\/\d+\/(costs|quotes)(\/|$)/, "finance"],
  [/^\/tickets\/\d+\/(workflows)(\/|$)/, "workflows"],
  [/^\/tickets\/\d+\/asset-action$/, "assets"],
  [/^\/tickets\/\d+\/intune(\/|$)/, "assets"],
  [/^\/tickets\/\d+\/(project|convert-to-project)$/, "projects"],
  [/^\/tickets\/\d+\/problems$/, "projects"],
  [/^\/tickets(\/|$)/, "tickets"],
  [/^\/(holds|majors|outages|related|review|attachments|export\/tickets\.csv)(\/|$)/, "tickets"],
  [/^\/(tech-services|tech-expiries)(\/|$)/, "assets"],
  [/^\/snipeit(\/|$)/, "assets"],
  [/^\/portal\/assets/, "assets"],
  [/^\/kb\/\d+\/vote$/, "knowledge"],
  [/^\/kb(\/|$)/, "knowledge"],
  [/^\/(documents|doc-types|sharepoint)(\/|$)/, "knowledge"],
  [/^\/(workflows|workflow-tasks|workflow-upcoming)(\/|$)/, "workflows"],
  [/^\/(projects|changes|problems)(\/|$)/, "projects"],
  [/^\/(budgets|costs|contracts|vendors|approval-inbox)(\/|$)/, "finance"],
  [/^\/export\/(budgets|costs|vendors)\.csv$/, "finance"],
  [/^\/(access|permission-systems)(\/|$)/, "access"],
  [/^\/(paging|oncall|cjis)(\/|$)/, "publicsafety"],
  [/^\/export\/cjis\.csv$/, "publicsafety"],
  [/^\/(reports|ops)(\/|$)/, "reports"],
  [/^\/(rules|governance|recurring|report-schedules|templates|automation)(\/|$)/, "automation"],
  [/^\/canned(\/|$)/, "canned"],
  [/^\/wallboard(\/|$)/, "wallboard"],
];
// A few POST routes only read data or record a vote, so view access is enough.
const READ_ONLY_POSTS = [/^\/tickets\/\d+\/presence$/, /^\/kb\/\d+\/vote$/, /^\/rules\/test\//];
export function areaOf(path: string): AreaKey | null { for (const [re, a] of MAP) if (re.test(path)) return a; return null; }

/** Blocks the request when the user's role does not reach the area. Runs after sign-in is resolved. */
export function enforceAccess(req: Request, res: Response, next: NextFunction) {
  const u = req.user;
  if (!u || u.role === "admin") return next();
  const path = req.path; // mounted on /api
  const area = areaOf(path);
  if (!area) return next();
  const need: Level = req.method === "GET" || req.method === "HEAD" || READ_ONLY_POSTS.some((r) => r.test(path)) ? 1 : 2;
  if (accessFor(u.role)[area] >= need) return next();
  const label = AREAS.find((a) => a.key === area)!.label;
  res.status(403).json({ message: need === 2 && accessFor(u.role)[area] === 1 ? `Your role can view ${label} but not change it` : `Your role does not include ${label}` });
}

const accessSchema = z.record(z.string(), z.number().int().min(0).max(2));
const body = z.object({ label: z.string().trim().min(2, "Enter a name").max(60), access: accessSchema });

export function registerAccessControl(app: Express, admin: RequestHandler, agent: RequestHandler) {
  const view = (r: RoleRow) => ({ key: r.key, label: r.label, builtin: !!r.builtin, locked: r.key === "agent", access: clean(JSON.parse(r.access)), users: (sqlite.prepare("SELECT COUNT(*) n FROM users WHERE role=? AND active=1").get(r.key) as { n: number }).n });
  app.get("/api/roles", admin, (_req, res) => {
    const rows = sqlite.prepare("SELECT * FROM roles ORDER BY builtin DESC, label").all() as RoleRow[];
    res.json({ areas: AREAS, roles: [{ key: "admin", label: "Admin", builtin: true, locked: true, access: all(2), users: (sqlite.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1").get() as { n: number }).n }, ...rows.map(view)] });
  });
  // Names only, for the role pickers on the Agents page.
  app.get("/api/roles/names", agent, (_req, res) => res.json([{ key: "admin", label: "Admin" }, ...(sqlite.prepare("SELECT key,label FROM roles ORDER BY builtin DESC, label").all() as { key: string; label: string }[])]));

  app.post("/api/roles", admin, (req, res) => {
    const p = body.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "input"}: ${p.error.issues[0].message}` });
    if (sqlite.prepare("SELECT 1 FROM roles WHERE lower(label)=lower(?)").get(p.data.label) || p.data.label.toLowerCase() === "admin") return res.status(409).json({ message: "A role with that name already exists" });
    const key = "r_" + p.data.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) + "_" + Math.random().toString(36).slice(2, 6);
    sqlite.prepare("INSERT INTO roles(key,label,access,builtin,created_at) VALUES(?,?,?,0,?)").run(key, p.data.label, JSON.stringify(clean(p.data.access)), now());
    audit(req.user ?? null, "role.create", p.data.label, req.ip ?? "");
    res.status(201).json(view(sqlite.prepare("SELECT * FROM roles WHERE key=?").get(key) as RoleRow));
  });

  app.put("/api/roles/:key", admin, (req, res) => {
    const r = sqlite.prepare("SELECT * FROM roles WHERE key=?").get(req.params.key) as RoleRow | undefined;
    if (!r) return res.status(404).json({ message: "Role not found" });
    if (r.key === "agent") return res.status(409).json({ message: "The Agent role keeps full access and cannot be changed. Make a new role instead." });
    const p = body.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "input"}: ${p.error.issues[0].message}` });
    if (sqlite.prepare("SELECT 1 FROM roles WHERE lower(label)=lower(?) AND key<>?").get(p.data.label, r.key)) return res.status(409).json({ message: "A role with that name already exists" });
    sqlite.prepare("UPDATE roles SET label=?, access=? WHERE key=?").run(p.data.label, JSON.stringify(clean(p.data.access)), r.key);
    audit(req.user ?? null, "role.update", p.data.label, req.ip ?? "");
    res.json(view(sqlite.prepare("SELECT * FROM roles WHERE key=?").get(r.key) as RoleRow));
  });

  app.delete("/api/roles/:key", admin, (req, res) => {
    const r = sqlite.prepare("SELECT * FROM roles WHERE key=?").get(req.params.key) as RoleRow | undefined;
    if (!r) return res.status(404).json({ message: "Role not found" });
    if (r.builtin) return res.status(409).json({ message: "Ready-made roles cannot be deleted. Change what they allow instead." });
    const n = (sqlite.prepare("SELECT COUNT(*) n FROM users WHERE role=?").get(r.key) as { n: number }).n;
    if (n) return res.status(409).json({ message: `${n} account${n === 1 ? " uses" : "s use"} this role. Move them to another role first.` });
    sqlite.prepare("DELETE FROM roles WHERE key=?").run(r.key);
    audit(req.user ?? null, "role.delete", r.label, req.ip ?? "");
    res.json({ ok: true });
  });
}
