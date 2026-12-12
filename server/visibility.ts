// Who can see which tickets. Off by default, so every agent sees every ticket until an admin turns this on.
// When it is on, two rules apply. Tickets that belong to a restricted team are visible to that team's members,
// the ticket's assignee and admins. Tickets marked as touching a CJIS system (when the lock is on) are visible
// only to cleared people and admins. Hidden tickets are missing from lists and searches and answer "not found".
import type { NextFunction, Request, RequestHandler, Response, Express } from "express";
import { z } from "zod";
import { sqlite, getSettings, userStore } from "./storage";
import { audit } from "./audit";

sqlite.exec(`CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cjis_flags (ticket_id INTEGER PRIMARY KEY, system TEXT NOT NULL DEFAULT '', flagged_by TEXT NOT NULL, flagged_at TEXT NOT NULL);`);

export type Vis = { enabled: boolean; restrictedTeams: string[]; lockCjis: boolean; cleared: number[] };
type Viewer = { id: number; role: string } | null | undefined;
const DEFAULT: Vis = { enabled: false, restrictedTeams: [], lockCjis: false, cleared: [] };

export function getVis(): Vis {
  const r = sqlite.prepare("SELECT v FROM auto_config WHERE k='visibility'").get() as { v: string } | undefined;
  if (!r) return DEFAULT;
  try {
    const j = JSON.parse(r.v);
    return {
      enabled: j.enabled === true,
      restrictedTeams: Array.isArray(j.restrictedTeams) ? j.restrictedTeams.map(String) : [],
      lockCjis: j.lockCjis === true,
      cleared: Array.isArray(j.cleared) ? j.cleared.map(Number).filter(Number.isInteger) : [],
    };
  } catch { return DEFAULT; }
}
const saveVis = (v: Vis) => sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('visibility',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(v));

/** Admins always see everything. A missing viewer (a scheduled email, for example) is treated as someone with no team and no clearance. */
const bypass = (v: Vis, viewer: Viewer) => !v.enabled || viewer?.role === "admin" || (!v.restrictedTeams.length && !v.lockCjis);
export const isCleared = (viewer: Viewer) => { const v = getVis(); return !v.enabled || viewer?.role === "admin" || (!!viewer && v.cleared.includes(viewer.id)); };
const myTeams = (id: number) => getSettings().supportTeams.filter((t) => t.members.includes(id)).map((t) => t.name);

/** True when tickets of this team are hidden from people outside it. */
export const teamRestricted = (team: string) => { const v = getVis(); return v.enabled && v.restrictedTeams.includes(team); };

/** Ids of tickets this viewer must not see. */
export function hiddenIds(viewer: Viewer): number[] {
  const v = getVis();
  if (bypass(v, viewer)) return [];
  const out = new Set<number>();
  if (v.restrictedTeams.length) {
    const mine = viewer ? myTeams(viewer.id) : [];
    const rest = v.restrictedTeams.filter((t) => !mine.includes(t));
    if (rest.length) {
      const q = `SELECT id FROM tickets WHERE team IN (${rest.map(() => "?").join(",")}) AND COALESCE(assignee_id,-1) <> ?`;
      for (const r of sqlite.prepare(q).all(...rest, viewer?.id ?? -1) as { id: number }[]) out.add(r.id);
    }
  }
  if (v.lockCjis && !(viewer && v.cleared.includes(viewer.id))) for (const r of sqlite.prepare("SELECT ticket_id id FROM cjis_flags").all() as { id: number }[]) out.add(r.id);
  return Array.from(out);
}
/** A SQL fragment such as " AND t.id NOT IN (4,9)". Only integers are written into it. */
export function notHidden(viewer: Viewer, column = "tickets.id"): string {
  const ids = hiddenIds(viewer);
  return ids.length ? ` AND ${column} NOT IN (${ids.map((n) => Math.trunc(Number(n))).join(",")})` : "";
}
export function canSee(viewer: Viewer, ticketId: number): boolean {
  const v = getVis();
  if (bypass(v, viewer)) return true;
  return !hiddenIds(viewer).includes(ticketId);
}
export const canSeeUser = (userId: number, ticketId: number) => { const u = userStore.get(userId); return !!u && canSee({ id: u.id, role: u.role }, ticketId); };
/** True when the ticket is locked behind CJIS clearance, so alerts must not carry its text. */
export function isLocked(ticketId: number): boolean {
  const v = getVis();
  return v.enabled && v.lockCjis && !!sqlite.prepare("SELECT 1 FROM cjis_flags WHERE ticket_id=?").get(ticketId);
}
export const LOCKED_TEXT = "Restricted ticket. Open it in the help desk.";

/** Blocks any request that names a ticket the signed-in person may not see. */
export function visibilityGuard(req: Request, res: Response, next: NextFunction) {
  const u = req.user;
  if (!u) return next();
  const v = getVis();
  if (bypass(v, u)) return next();
  const path = req.path;
  const notFound = () => res.status(404).json({ message: "Ticket not found" });
  const m = path.match(/^\/tickets\/(\d+)(\/|$)/) || path.match(/^\/related\/(\d+)$/) || path.match(/^\/review\/(\d+)(\/|$)/);
  if (m && !canSee(u, Number(m[1]))) return notFound();
  if (/^\/tickets\/\d+\/cjis$/.test(path) && req.method !== "GET" && v.lockCjis && !isCleared(u)) return res.status(403).json({ message: "Only cleared staff can change the CJIS mark" });
  if (req.method !== "GET" && /^\/tickets\/bulk$/.test(path) && Array.isArray(req.body?.ids)) {
    const hid = new Set(hiddenIds(u));
    req.body.ids = req.body.ids.filter((n: unknown) => !hid.has(Number(n)));
    if (!req.body.ids.length) return notFound();
  }
  if (/^\/tickets\/\d+\/merge$/.test(path) && Array.isArray(req.body?.sourceIds)) {
    const hid = new Set(hiddenIds(u));
    if (req.body.sourceIds.some((n: unknown) => hid.has(Number(n)))) return notFound();
  }
  if (/^\/(cjis\/report|export\/cjis\.csv)$/.test(path) && v.lockCjis && !isCleared(u)) return res.status(403).json({ message: "Only cleared staff can open the CJIS report" });
  const att = path.match(/^\/attachments\/(\d+)/);
  if (att) {
    const row = sqlite.prepare("SELECT ticket_id t FROM attachments WHERE id=?").get(Number(att[1])) as { t: number } | undefined;
    if (row && !canSee(u, row.t)) return res.status(404).json({ message: "File not found" });
  }
  next();
}

export function registerVisibility(app: Express, admin: RequestHandler) {
  const view = () => {
    const v = getVis();
    return { ...v, teams: getSettings().supportTeams.map((t) => t.name), people: userStore.list().filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, role: u.role })), hiddenFromAdmins: 0 };
  };
  app.get("/api/settings/visibility", admin, (_req, res) => res.json(view()));
  app.put("/api/settings/visibility", admin, (req, res) => {
    const teams = getSettings().supportTeams.map((t) => t.name);
    const p = z.object({
      enabled: z.boolean(), lockCjis: z.boolean(),
      restrictedTeams: z.array(z.string()).max(50).refine((a) => a.every((t) => teams.includes(t)), "Choose teams from your list"),
      cleared: z.array(z.number().int()).max(500),
    }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "input"}: ${p.error.issues[0].message}` });
    const active = new Set(userStore.list().filter((u) => u.active).map((u) => u.id));
    const next: Vis = { ...p.data, cleared: Array.from(new Set(p.data.cleared.filter((n) => active.has(n)))) };
    saveVis(next);
    audit(req.user, "visibility.save", `${next.enabled ? "on" : "off"}; restricted teams: ${next.restrictedTeams.join(", ") || "none"}; CJIS lock ${next.lockCjis ? "on" : "off"}; cleared ${next.cleared.length}`, req.ip);
    res.json(view());
  });
}
