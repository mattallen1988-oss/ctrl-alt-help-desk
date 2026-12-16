// Saved views: a named set of queue filters (queue, search words, priority, type, category, team, tag).
// Everyone can save their own. An admin can share a view with all staff.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now } from "./storage";
import { audit } from "./audit";

const VIEWS = ["open", "mine", "myteams", "unassigned", "breaching", "overdue", "teamoverdue", "watching", "snoozed", "resolved", "all"] as const;
const MAX_PER_USER = 30, MAX_SHARED = 30;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, name TEXT NOT NULL, filters TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saved_views_owner ON saved_views(owner_id);
`);

const str = z.string().trim().max(100).default("");
const filters = z.object({
  view: z.enum(VIEWS).default("open"),
  q: z.string().trim().max(200).default(""),
  priority: str, type: str, category: str, team: str, tag: str,
});
const input = z.object({ name: z.string().trim().min(1, "Give the view a name").max(50), filters, shared: z.boolean().default(false) });
type Row = { id: number; owner_id: number; name: string; filters: string; shared: number; created: string };
const out = (r: Row, me: number, ownerName?: string) => ({ id: r.id, name: r.name, filters: JSON.parse(r.filters), shared: !!r.shared, mine: r.owner_id === me, ownerName: ownerName ?? null });

export function registerViews(app: Express, agent: RequestHandler) {
  app.get("/api/views", agent, (req, res) => {
    const me = req.user!.id;
    const rows = sqlite.prepare("SELECT v.*, u.name AS owner_name FROM saved_views v LEFT JOIN users u ON u.id=v.owner_id WHERE v.owner_id=? OR v.shared=1 ORDER BY v.shared DESC, lower(v.name)").all(me) as (Row & { owner_name: string | null })[];
    res.json(rows.map((r) => out(r, me, r.owner_name ?? undefined)));
  });

  app.post("/api/views", agent, (req, res) => {
    const b = input.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the view." });
    const me = req.user!;
    if (b.data.shared && me.role !== "admin") return res.status(403).json({ message: "Only an admin can share a view with everyone." });
    const mine = (sqlite.prepare("SELECT COUNT(*) n FROM saved_views WHERE owner_id=?").get(me.id) as { n: number }).n;
    if (mine >= MAX_PER_USER) return res.status(409).json({ message: `You can save up to ${MAX_PER_USER} views.` });
    if (b.data.shared && (sqlite.prepare("SELECT COUNT(*) n FROM saved_views WHERE shared=1").get() as { n: number }).n >= MAX_SHARED) return res.status(409).json({ message: `Up to ${MAX_SHARED} views can be shared.` });
    const id = sqlite.prepare("INSERT INTO saved_views(owner_id,name,filters,shared,created) VALUES(?,?,?,?,?)").run(me.id, b.data.name, JSON.stringify(b.data.filters), b.data.shared ? 1 : 0, now()).lastInsertRowid;
    if (b.data.shared) audit(req.user, "view.share", b.data.name, req.ip);
    res.status(201).json(out(sqlite.prepare("SELECT * FROM saved_views WHERE id=?").get(id) as Row, me.id));
  });

  app.put("/api/views/:id", agent, (req, res) => {
    const me = req.user!;
    const cur = sqlite.prepare("SELECT * FROM saved_views WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur || (cur.owner_id !== me.id && me.role !== "admin")) return res.status(404).json({ message: "View not found" });
    const b = input.partial().safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the view." });
    const shared = b.data.shared ?? !!cur.shared;
    if (shared && !cur.shared && me.role !== "admin") return res.status(403).json({ message: "Only an admin can share a view with everyone." });
    sqlite.prepare("UPDATE saved_views SET name=?, filters=?, shared=? WHERE id=?").run(b.data.name ?? cur.name, b.data.filters ? JSON.stringify(b.data.filters) : cur.filters, shared ? 1 : 0, cur.id);
    if (shared !== !!cur.shared) audit(req.user, shared ? "view.share" : "view.unshare", cur.name, req.ip);
    res.json(out(sqlite.prepare("SELECT * FROM saved_views WHERE id=?").get(cur.id) as Row, me.id));
  });

  app.delete("/api/views/:id", agent, (req, res) => {
    const me = req.user!;
    const cur = sqlite.prepare("SELECT * FROM saved_views WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur || (cur.owner_id !== me.id && me.role !== "admin")) return res.status(404).json({ message: "View not found" });
    sqlite.prepare("DELETE FROM saved_views WHERE id=?").run(cur.id);
    res.json({ ok: true });
  });
}
