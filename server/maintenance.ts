// Maintenance windows: planned downtime that shows a banner and, if chosen, stops SLA alerts while it lasts.
// When a window that pauses SLA ends, open tickets get their response and resolution due dates pushed out
// by the working time the window overlapped, and each one gets a note saying so.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings, commentStore, now } from "./storage";
import { audit } from "./audit";
import { noticeClient, noticeFilter } from "./clients";
import { addWorkingMinutes, workingMinutesBetween } from "./sla";

sqlite.exec(`CREATE TABLE IF NOT EXISTS maintenance_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, pause_sla INTEGER NOT NULL DEFAULT 1, show_banner INTEGER NOT NULL DEFAULT 1,
  cancelled INTEGER NOT NULL DEFAULT 0, applied INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
)`);

type Row = { id: number; title: string; message: string; starts_at: string; ends_at: string; pause_sla: number; show_banner: number; cancelled: number; applied: number; created_by: string; created_at: string; client: string };
const view = (r: Row) => ({
  id: r.id, title: r.title, message: r.message, startsAt: r.starts_at, endsAt: r.ends_at, pauseSla: !!r.pause_sla, showBanner: !!r.show_banner,
  cancelled: !!r.cancelled, createdBy: r.created_by, client: r.client,
  state: r.cancelled ? "cancelled" : r.ends_at <= now() ? "past" : r.starts_at <= now() ? "active" : "upcoming",
});

/** True while a window that pauses SLA alerts is running. */
export function slaPausedByMaintenance(): boolean {
  const t = now();
  return !!sqlite.prepare("SELECT 1 FROM maintenance_windows WHERE cancelled=0 AND pause_sla=1 AND starts_at<=? AND ends_at>?").get(t, t);
}
export function activeWindowTitles(): string[] {
  const t = now();
  return (sqlite.prepare("SELECT title FROM maintenance_windows WHERE cancelled=0 AND starts_at<=? AND ends_at>? ORDER BY starts_at").all(t, t) as { title: string }[]).map((r) => r.title);
}

/** Pushes due dates out for windows that have ended. Safe to call often; each window is applied once. */
export function applyEndedWindows(): number {
  const t = now();
  const ended = sqlite.prepare("SELECT * FROM maintenance_windows WHERE cancelled=0 AND pause_sla=1 AND applied=0 AND ends_at<=?").all(t) as Row[];
  let changed = 0;
  const bh = getSettings().businessHours;
  for (const w of ended) {
    const open = sqlite.prepare(
      `SELECT id, status, priority, created_at, first_response_at, first_response_due, resolution_due FROM tickets
       WHERE merged_into IS NULL AND status IN ('new','open','pending') AND created_at<?`,
    ).all(w.ends_at) as { id: number; status: string; priority: string; created_at: string; first_response_at: string | null; first_response_due: string | null; resolution_due: string | null }[];
    for (const tk of open) {
      const from = new Date(Math.max(Date.parse(w.starts_at), Date.parse(tk.created_at)));
      const minutes = Math.round(workingMinutesBetween(from, new Date(w.ends_at), bh, tk.priority));
      if (minutes <= 0) continue;
      // Only push out targets that were still ahead of us when the window began.
      const shift = (due: string | null) => (due && due > w.starts_at ? addWorkingMinutes(new Date(due), minutes, bh, tk.priority).toISOString() : due);
      const fr = tk.first_response_at ? tk.first_response_due : shift(tk.first_response_due);
      const re = tk.status === "pending" ? tk.resolution_due : shift(tk.resolution_due); // a paused clock resumes on its own
      if (fr === tk.first_response_due && re === tk.resolution_due) continue;
      sqlite.prepare("UPDATE tickets SET first_response_due=?, resolution_due=?, sla_warned=0 WHERE id=?").run(fr, re, tk.id);
      commentStore.add({ ticketId: tk.id, kind: "system", authorId: null, authorName: "SLA", body: `SLA targets extended by ${minutes} working minutes for the maintenance window "${w.title}"`, minutes: 0 });
      changed++;
    }
    sqlite.prepare("UPDATE maintenance_windows SET applied=1 WHERE id=?").run(w.id);
    audit(null, "maintenance.applied", `${w.title}: ${changed} ticket(s) extended`, "");
  }
  return changed;
}

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date and time").transform((v) => new Date(v).toISOString());
const schema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(120),
  message: z.string().trim().max(500).default(""),
  startsAt: iso, endsAt: iso,
  client: z.string().max(120).optional(),
  pauseSla: z.boolean().default(true), showBanner: z.boolean().default(true),
}).refine((b) => b.endsAt > b.startsAt, { message: "The end must be after the start", path: ["endsAt"] })
  .refine((b) => Date.parse(b.endsAt) - Date.parse(b.startsAt) <= 14 * 864e5, { message: "A window can last at most 14 days", path: ["endsAt"] });

export function registerMaintenance(app: Express, agent: RequestHandler, admin: RequestHandler) {
  // Shown on the portal and the agent screens. No sign-in needed, and nothing private in it.
  app.get("/api/public/maintenance", (req, res) => {
    const t = now(), horizon = new Date(Date.now() + 14 * 864e5).toISOString();
    const sees = noticeFilter(req);
    const rows = (sqlite.prepare("SELECT * FROM maintenance_windows WHERE cancelled=0 AND show_banner=1 AND ends_at>? AND starts_at<=? ORDER BY starts_at").all(t, horizon) as Row[]).filter((r) => sees(r.client)).slice(0, 5);
    res.set("Cache-Control", "no-store");
    res.json(rows.map((r) => { const v = view(r); return { id: v.id, title: v.title, message: v.message, startsAt: v.startsAt, endsAt: v.endsAt, state: v.state }; }));
  });

  app.get("/api/maintenance", agent, (_req, res) => {
    const rows = sqlite.prepare("SELECT * FROM maintenance_windows ORDER BY starts_at DESC LIMIT 100").all() as Row[];
    res.json(rows.map(view));
  });

  const parse = (body: unknown, res: any) => {
    const p = schema.safeParse(body);
    if (!p.success) { const i = p.error.issues[0]; res.status(400).json({ message: `${i?.path.join(".") || "input"}: ${i?.message}` }); return null; }
    try { return { ...p.data, client: noticeClient(p.data.client) }; } catch (e) { res.status(400).json({ message: (e as Error).message }); return null; }
  };

  app.post("/api/maintenance", admin, (req, res) => {
    const b = parse(req.body, res); if (!b) return;
    const r = sqlite.prepare("INSERT INTO maintenance_windows(title,message,starts_at,ends_at,pause_sla,show_banner,created_by,created_at,client) VALUES(?,?,?,?,?,?,?,?,?) RETURNING *")
      .get(b.title, b.message, b.startsAt, b.endsAt, b.pauseSla ? 1 : 0, b.showBanner ? 1 : 0, req.user!.name, now(), b.client) as Row;
    audit(req.user ?? null, "maintenance.create", `${b.title} ${b.startsAt} to ${b.endsAt}`, req.ip ?? "");
    res.status(201).json(view(r));
  });

  app.put("/api/maintenance/:id", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM maintenance_windows WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur) return res.status(404).json({ message: "Window not found" });
    if (cur.cancelled || cur.ends_at <= now()) return res.status(409).json({ message: "A window that has ended or was cancelled cannot be changed" });
    const b = parse(req.body, res); if (!b) return;
    sqlite.prepare("UPDATE maintenance_windows SET title=?,message=?,starts_at=?,ends_at=?,pause_sla=?,show_banner=?,client=? WHERE id=?")
      .run(b.title, b.message, b.startsAt, b.endsAt, b.pauseSla ? 1 : 0, b.showBanner ? 1 : 0, b.client, cur.id);
    audit(req.user ?? null, "maintenance.update", `${b.title} ${b.startsAt} to ${b.endsAt}`, req.ip ?? "");
    res.json(view(sqlite.prepare("SELECT * FROM maintenance_windows WHERE id=?").get(cur.id) as Row));
  });

  // Cancelling keeps the record. A window that already ended cannot be cancelled, because its targets were already moved.
  app.delete("/api/maintenance/:id", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM maintenance_windows WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur) return res.status(404).json({ message: "Window not found" });
    if (cur.ends_at <= now()) return res.status(409).json({ message: "That window has already ended" });
    sqlite.prepare("UPDATE maintenance_windows SET cancelled=1 WHERE id=?").run(cur.id);
    audit(req.user ?? null, "maintenance.cancel", cur.title, req.ip ?? "");
    res.json({ ok: true });
  });
}
