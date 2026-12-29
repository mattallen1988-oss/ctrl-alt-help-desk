// Outage status page. Staff post a notice ("CAD is slow"), add updates as things change, and resolve it.
// Requesters read the current state on a public page, with known issues and planned maintenance beside it.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings, now } from "./storage";
import { audit } from "./audit";
import { noticeClient, noticeFilter, knownIssueFilter } from "./clients";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS outage_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, impact TEXT NOT NULL DEFAULT 'degraded', state TEXT NOT NULL DEFAULT 'investigating',
  started_at TEXT NOT NULL, resolved_at TEXT, created_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outage_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outage_updates_post ON outage_updates(post_id);
`);

try { sqlite.exec("ALTER TABLE outage_posts ADD COLUMN portal INTEGER NOT NULL DEFAULT 1"); } catch { /* already there */ }
try { sqlite.exec("ALTER TABLE outage_posts ADD COLUMN service_id INTEGER"); } catch { /* already there */ }

const STATES = ["investigating", "identified", "monitoring", "resolved"] as const;
const create = z.object({ title: z.string().trim().min(3).max(120), impact: z.enum(["degraded", "outage"]), body: z.string().trim().min(3).max(1000), portal: z.boolean().default(true), serviceId: z.number().int().positive().nullable().optional(), client: z.string().max(120).optional() });
const update = z.object({ state: z.enum(STATES), body: z.string().trim().min(3).max(1000) });
type Post = { id: number; title: string; impact: string; state: string; started_at: string; resolved_at: string | null; created_by: string; portal: number; service_id?: number | null; client: string };
type Upd = { id: number; post_id: number; state: string; body: string; author: string; created_at: string };

function withUpdates(posts: Post[], withAuthor: boolean) {
  if (!posts.length) return [];
  const marks = posts.map(() => "?").join(",");
  const ups = sqlite.prepare(`SELECT * FROM outage_updates WHERE post_id IN (${marks}) ORDER BY id DESC`).all(...posts.map((p) => p.id)) as Upd[];
  return posts.map((p) => ({
    id: p.id, title: p.title, impact: p.impact, state: p.state, startedAt: p.started_at, resolvedAt: p.resolved_at, ...(withAuthor ? { createdBy: p.created_by, client: p.client, portal: !!p.portal, serviceId: p.service_id ?? null, serviceName: p.service_id ? (sqlite.prepare("SELECT name FROM tech_services WHERE id=?").get(p.service_id) as { name: string } | undefined)?.name ?? null : null } : {}),
    updates: ups.filter((u) => u.post_id === p.id).map((u) => ({ id: u.id, state: u.state, body: u.body, createdAt: u.created_at, ...(withAuthor ? { author: u.author } : {}) })),
  }));
}
const openPosts = (publicOnly = false) => sqlite.prepare(`SELECT * FROM outage_posts WHERE resolved_at IS NULL ${publicOnly ? "AND portal=1" : ""} ORDER BY id DESC`).all() as Post[];

/** Latest open notice, for canned reply variables. */
export function currentOutage() {
  const p = openPosts()[0];
  if (!p) return null;
  const u = sqlite.prepare("SELECT body FROM outage_updates WHERE post_id=? ORDER BY id DESC LIMIT 1").get(p.id) as { body: string } | undefined;
  return { title: p.title, update: u?.body ?? "" };
}

export function registerOutages(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const bad = (res: any, e: z.ZodError) => res.status(400).json({ message: `${e.issues[0]?.path.join(".") || "input"}: ${e.issues[0]?.message}` });

  app.get("/api/outages", agent, (_req, res) => {
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const recent = sqlite.prepare("SELECT * FROM outage_posts WHERE resolved_at IS NOT NULL AND resolved_at>=? ORDER BY resolved_at DESC LIMIT 30").all(since) as Post[];
    res.json({ open: withUpdates(openPosts(), true), resolved: withUpdates(recent, true) });
  });

  app.post("/api/outages", agent, (req, res) => {
    const p = create.safeParse(req.body);
    if (!p.success) return bad(res, p.error);
    const who = req.user!.name, t = now();
    let client: string;
    try { client = noticeClient(p.data.client); } catch (e) { return res.status(400).json({ message: (e as Error).message }); }
    if (p.data.serviceId && !sqlite.prepare("SELECT 1 FROM tech_services WHERE id=?").get(p.data.serviceId)) return res.status(400).json({ message: "serviceId: That service no longer exists" });
    const id = Number(sqlite.prepare("INSERT INTO outage_posts(title,impact,state,started_at,created_by,portal,service_id,client) VALUES(?,?,?,?,?,?,?,?)").run(p.data.title, p.data.impact, "investigating", t, who, p.data.portal ? 1 : 0, p.data.serviceId ?? null, client).lastInsertRowid);
    sqlite.prepare("INSERT INTO outage_updates(post_id,state,body,author,created_at) VALUES(?,?,?,?,?)").run(id, "investigating", p.data.body, who, t);
    audit(req.user ?? null, "outage.create", `${p.data.title}${p.data.portal ? "" : " (internal only)"}`, req.ip);
    res.status(201).json(withUpdates([sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(id) as Post], true)[0]);
  });

  app.post("/api/outages/:id/updates", agent, (req, res) => {
    const post = sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(Number(req.params.id)) as Post | undefined;
    if (!post) return res.status(404).json({ message: "Notice not found" });
    if (post.resolved_at) return res.status(409).json({ message: "This notice is already resolved. Post a new one if the problem is back." });
    const p = update.safeParse(req.body);
    if (!p.success) return bad(res, p.error);
    const t = now();
    sqlite.prepare("INSERT INTO outage_updates(post_id,state,body,author,created_at) VALUES(?,?,?,?,?)").run(post.id, p.data.state, p.data.body, req.user!.name, t);
    sqlite.prepare("UPDATE outage_posts SET state=?, resolved_at=? WHERE id=?").run(p.data.state, p.data.state === "resolved" ? t : null, post.id);
    audit(req.user ?? null, p.data.state === "resolved" ? "outage.resolve" : "outage.update", post.title, req.ip);
    res.json(withUpdates([sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(post.id) as Post], true)[0]);
  });

  // Show or hide a notice on the request portal and the public status page.
  app.patch("/api/outages/:id", agent, (req, res) => {
    const post = sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(Number(req.params.id)) as Post | undefined;
    if (!post) return res.status(404).json({ message: "Notice not found" });
    const p = z.object({ portal: z.boolean() }).safeParse(req.body);
    if (!p.success) return bad(res, p.error);
    sqlite.prepare("UPDATE outage_posts SET portal=? WHERE id=?").run(p.data.portal ? 1 : 0, post.id);
    audit(req.user ?? null, p.data.portal ? "outage.show" : "outage.hide", post.title, req.ip);
    res.json(withUpdates([sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(post.id) as Post], true)[0]);
  });

  app.delete("/api/outages/:id", admin, (req, res) => {
    const post = sqlite.prepare("SELECT * FROM outage_posts WHERE id=?").get(Number(req.params.id)) as Post | undefined;
    if (!post) return res.status(404).json({ message: "Notice not found" });
    sqlite.prepare("DELETE FROM outage_updates WHERE post_id=?").run(post.id);
    sqlite.prepare("DELETE FROM outage_posts WHERE id=?").run(post.id);
    audit(req.user ?? null, "outage.delete", post.title, req.ip);
    res.json({ ok: true });
  });

  // Public: no sign-in, nothing but the text staff chose to publish.
  app.get("/api/public/status", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!getSettings().portalEnabled) return res.json({ enabled: false, level: "ok", open: [], resolved: [], known: [], maintenance: [] });
    const sees = noticeFilter(req), seesKnown = knownIssueFilter(req);
    const open = withUpdates(openPosts(true).filter((p) => sees(p.client)), false);
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    const resolved = withUpdates((sqlite.prepare("SELECT * FROM outage_posts WHERE resolved_at IS NOT NULL AND resolved_at>=? AND portal=1 ORDER BY resolved_at DESC").all(since) as Post[]).filter((p) => sees(p.client)).slice(0, 10), false);
    const known = (sqlite.prepare("SELECT t.id, t.department, t.major_note AS message, t.created_at AS since FROM tickets t WHERE t.major=1 AND t.major_public=1 AND t.merged_into IS NULL AND t.status NOT IN ('resolved','closed') ORDER BY t.id DESC").all() as { id: number; department: string; message: string; since: string }[]).filter((k) => seesKnown(k.department)).slice(0, 10).map((k) => ({ message: k.message, since: k.since }));
    const t = now(), horizon = new Date(Date.now() + 14 * 864e5).toISOString();
    const maintenance = (sqlite.prepare("SELECT title,message,starts_at,ends_at,client FROM maintenance_windows WHERE cancelled=0 AND show_banner=1 AND ends_at>? AND starts_at<=? ORDER BY starts_at").all(t, horizon) as { title: string; message: string; starts_at: string; ends_at: string; client: string }[])
      .filter((m) => sees(m.client)).slice(0, 5)
      .map((m) => ({ title: m.title, message: m.message, startsAt: m.starts_at, endsAt: m.ends_at, active: m.starts_at <= t }));
    const level = open.some((p) => p.impact === "outage") ? "outage" : open.length || known.length ? "degraded" : "ok";
    res.json({ enabled: true, level, open, resolved, known, maintenance });
  });
}
