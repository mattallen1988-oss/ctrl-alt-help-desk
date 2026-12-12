// Weekly review: one queue of tickets to step through, with a reviewed marker, snooze, and a saved summary.
// Reviewing never edits the ticket. A ticket comes back into the queue if it changes after it was reviewed or snoozed.
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now, wakeDay } from "./storage";
import { audit } from "./audit";
import { postTeamsCard, ticketUrl } from "./teams";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS ticket_reviews (
  ticket_id INTEGER PRIMARY KEY,
  reviewed_at TEXT NOT NULL,
  reviewer_id INTEGER,
  reviewer_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  snooze_until TEXT,
  updated_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS review_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL
);`);

const DAY = 86400000;
const STALE_DAYS = 5;
type Row = {
  id: number; subject: string; status: string; priority: string; team: string; category: string; requester_name: string;
  created_at: string; updated_at: string; resolved_at: string | null; resolution_due: string | null; sla_paused_at: string | null; csat: number | null;
  assignee: string | null; rv_at: string | null; rv_by: string | null; rv_note: string | null; rv_snooze: string | null; rv_seen: string | null;
};
const SELECT = `SELECT t.id,t.subject,t.status,t.priority,t.team,t.category,t.requester_name,t.created_at,t.updated_at,t.resolved_at,t.resolution_due,t.sla_paused_at,t.csat,
  u.name AS assignee, r.reviewed_at AS rv_at, r.reviewer_name AS rv_by, r.note AS rv_note, r.snooze_until AS rv_snooze, r.updated_seen AS rv_seen
  FROM tickets t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN ticket_reviews r ON r.ticket_id=t.id WHERE t.merged_into IS NULL`;
const RANK: Record<string, number> = { critical: 0, high: 1, normal: 2, low: 3 };

const snoozedIds = () => new Set((sqlite.prepare("SELECT ticket_id id FROM ticket_snoozes WHERE until_date IS NULL OR until_date > ?").all(wakeDay()) as { id: number }[]).map((x) => x.id));
function shape(r: Row, nowMs: number, snoozedSet = new Set<number>()) {
  const open = r.status !== "resolved" && r.status !== "closed";
  const idle = Math.floor((nowMs - Date.parse(r.updated_at)) / DAY);
  const flags: string[] = [];
  if (open && r.resolution_due && !r.sla_paused_at && Date.parse(r.resolution_due) < nowMs) flags.push("Past deadline");
  if (open && !r.assignee) flags.push("Unassigned");
  if (open && idle >= STALE_DAYS) flags.push(`No update in ${idle} days`);
  if (open && r.status === "pending") flags.push("Waiting");
  if (!open && r.csat === -1) flags.push("Unhappy requester");
  if (open && snoozedSet.has(r.id)) flags.push("Snoozed");
  const changed = !!r.rv_seen && r.updated_at > r.rv_seen;
  const snoozed = !!r.rv_snooze && r.rv_snooze > new Date(nowMs).toISOString() && !changed;
  const reviewed = !!r.rv_at && !changed && !r.rv_snooze;
  return {
    id: r.id, subject: r.subject, status: r.status, priority: r.priority, team: r.team, category: r.category, requester: r.requester_name,
    assignee: r.assignee, ageDays: Math.floor((nowMs - Date.parse(r.created_at)) / DAY), idleDays: idle, flags, open,
    state: snoozed ? "snoozed" : reviewed ? "reviewed" : "todo",
    review: r.rv_at && !changed ? { at: r.rv_at, by: r.rv_by, note: r.rv_note, snoozeUntil: r.rv_snooze } : null,
  };
}

export function reviewQueue(opts: { all: boolean; team: string; showDone: boolean }, hide: number[] = []) {
  const hid = new Set(hide);
  const nowMs = Date.now(), weekAgo = new Date(nowMs - 7 * DAY).toISOString();
  const sn = snoozedIds();
  const rows = (sqlite.prepare(SELECT + " AND (t.status IN ('new','open','pending') OR (t.csat=-1 AND t.resolved_at>=?))").all(weekAgo) as Row[])
    .filter((r) => !opts.team || r.team === opts.team)
    .filter((r) => !hid.has(r.id))
    .map((r) => shape(r, nowMs, sn))
    .filter((t) => (opts.all ? t.open : t.flags.some((f) => f !== "Snoozed") && !t.flags.includes("Snoozed")));
  const done = rows.filter((t) => t.state !== "todo");
  const items = (opts.showDone ? rows : rows.filter((t) => t.state === "todo"))
    .sort((a, b) => Number(b.flags.includes("Past deadline")) - Number(a.flags.includes("Past deadline")) || (RANK[a.priority] ?? 9) - (RANK[b.priority] ?? 9) || b.idleDays - a.idleDays || a.id - b.id);
  const teams = (sqlite.prepare("SELECT DISTINCT team FROM tickets WHERE team<>'' ORDER BY team").all() as { team: string }[]).map((r) => r.team);
  return {
    items, teams,
    counts: { total: rows.length, reviewed: rows.filter((t) => t.state === "reviewed").length, snoozed: rows.filter((t) => t.state === "snoozed").length, remaining: rows.length - done.length },
  };
}

export function reviewSummary() {
  const nowMs = Date.now(), weekAgo = new Date(nowMs - 7 * DAY).toISOString();
  const all = (sqlite.prepare(SELECT).all() as Row[]).map((r) => ({ r, s: shape(r, nowMs) }));
  const open = all.filter((x) => x.s.open);
  const reviewedWeek = sqlite.prepare("SELECT t.id,t.subject,r.note,r.reviewer_name,r.snooze_until FROM ticket_reviews r JOIN tickets t ON t.id=r.ticket_id WHERE r.reviewed_at>=? ORDER BY r.reviewed_at DESC").all(weekAgo) as { id: number; subject: string; note: string; reviewer_name: string; snooze_until: string | null }[];
  const oldest = open.slice().sort((a, b) => Date.parse(a.r.created_at) - Date.parse(b.r.created_at)).slice(0, 3).map((x) => ({ id: x.s.id, subject: x.s.subject, ageDays: x.s.ageDays }));
  return {
    generatedAt: new Date().toISOString(),
    opened: all.filter((x) => x.r.created_at >= weekAgo).length,
    resolved: all.filter((x) => x.r.resolved_at && x.r.resolved_at >= weekAgo).length,
    openNow: open.length,
    pastDeadline: open.filter((x) => x.s.flags.includes("Past deadline")).length,
    unassigned: open.filter((x) => x.s.flags.includes("Unassigned")).length,
    stale: open.filter((x) => x.s.idleDays >= STALE_DAYS).length,
    reviewed: reviewedWeek.filter((x) => !x.snooze_until).length,
    snoozed: reviewedWeek.filter((x) => x.snooze_until).length,
    oldest,
    notes: reviewedWeek.filter((x) => x.note).slice(0, 25).map((x) => ({ id: x.id, subject: x.subject, note: x.note, by: x.reviewer_name })),
  };
}

export function registerReview(app: Express, agent: RequestHandler) {
  const tid = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
  const find = (id: number) => sqlite.prepare("SELECT id, updated_at FROM tickets WHERE id=? AND merged_into IS NULL").get(id) as { id: number; updated_at: string } | undefined;

  app.get("/api/review", agent, (req, res) => {
    res.json(reviewQueue({ all: req.query.all === "1", team: typeof req.query.team === "string" ? req.query.team.slice(0, 60) : "", showDone: req.query.showDone === "1" }, hiddenIds(req.user)));
  });

  const mark = (id: number, who: { id: number; name: string }, note: string, snoozeDays: number | null) => {
    const t = find(id);
    if (!t) return false;
    const until = snoozeDays ? new Date(Date.now() + snoozeDays * DAY).toISOString() : null;
    sqlite.prepare(`INSERT INTO ticket_reviews(ticket_id,reviewed_at,reviewer_id,reviewer_name,note,snooze_until,updated_seen) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(ticket_id) DO UPDATE SET reviewed_at=excluded.reviewed_at, reviewer_id=excluded.reviewer_id, reviewer_name=excluded.reviewer_name, note=excluded.note, snooze_until=excluded.snooze_until, updated_seen=excluded.updated_seen`)
      .run(t.id, now(), who.id, who.name, note, until, t.updated_at);
    return true;
  };
  const noteBody = z.object({ note: z.string().trim().max(500).default("") });

  app.post("/api/review/:id/done", agent, (req, res) => {
    const b = noteBody.safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: "The note is too long" });
    if (!mark(tid(req.params.id), req.user!, b.data.note, null)) return res.status(404).json({ message: "Ticket not found" });
    res.json({ ok: true });
  });
  app.post("/api/review/:id/snooze", agent, (req, res) => {
    const b = noteBody.extend({ days: z.number().int().min(1).max(30).default(7) }).safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: "Choose 1 to 30 days" });
    if (!mark(tid(req.params.id), req.user!, b.data.note, b.data.days)) return res.status(404).json({ message: "Ticket not found" });
    res.json({ ok: true });
  });
  app.delete("/api/review/:id", agent, (req, res) => {
    sqlite.prepare("DELETE FROM ticket_reviews WHERE ticket_id=?").run(tid(req.params.id));
    res.json({ ok: true });
  });

  app.get("/api/review/summary", agent, (_req, res) => {
    res.json({ summary: reviewSummary(), runs: (sqlite.prepare("SELECT id,created_at,created_by,summary FROM review_runs ORDER BY id DESC LIMIT 12").all() as { id: number; created_at: string; created_by: string; summary: string }[]).map((r) => ({ id: r.id, createdAt: r.created_at, createdBy: r.created_by, summary: JSON.parse(r.summary) })) });
  });
  app.post("/api/review/runs", agent, async (req, res) => {
    const b = z.object({ teams: z.boolean().default(false) }).safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: "Invalid request" });
    const s = reviewSummary();
    const info = sqlite.prepare("INSERT INTO review_runs(created_at,created_by,summary) VALUES(?,?,?)").run(now(), req.user!.name, JSON.stringify(s));
    audit(req.user, "review.save", `Weekly review saved (${s.reviewed} reviewed, ${s.snoozed} snoozed)`, req.ip);
    let teamsError = "";
    if (b.data.teams) {
      try {
        const base = ticketUrl(0).replace(/\/tickets\/0$/, "");
        const link = base ? `${base}/review` : "";
        await postTeamsCard([
          { type: "TextBlock", text: "Weekly ticket review", weight: "Bolder", size: "Medium" },
          { type: "TextBlock", text: `Saved by ${req.user!.name}`, isSubtle: true, wrap: true },
          { type: "FactSet", facts: [
            { title: "Opened this week", value: String(s.opened) }, { title: "Resolved this week", value: String(s.resolved) }, { title: "Open now", value: String(s.openNow) },
            { title: "Past deadline", value: String(s.pastDeadline) }, { title: "Unassigned", value: String(s.unassigned) }, { title: "No update in 5+ days", value: String(s.stale) },
            { title: "Reviewed", value: String(s.reviewed) }, { title: "Snoozed", value: String(s.snoozed) },
          ] },
          ...s.notes.slice(0, 8).map((n) => ({ type: "TextBlock", text: `#${n.id} ${n.subject}: ${n.note}`, wrap: true, size: "Small" })),
        ] as any[], link ? [{ type: "Action.OpenUrl", title: "Open weekly review", url: link }] : []);
      } catch (e: any) { teamsError = String(e?.message || "Teams post failed").slice(0, 200); }
    }
    res.status(201).json({ id: info.lastInsertRowid, summary: s, teamsError });
  });
}
