// Wallboard: a read-only summary for a wall display. It never returns requester names, emails or ticket text.
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { sqlite, getSettings } from "./storage";
import { activeWindowTitles } from "./maintenance";

type Row = { id: number; subject: string; priority: string; status: string; team: string; assignee: string | null; created_at: string; fr_due: string | null; res_due: string | null; fr_at: string | null; major: number; cjis: number | null };

export function registerWallboard(app: Express, agent: RequestHandler) {
  app.get("/api/wallboard", agent, (req, res) => {
    const nowMs = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const soon = iso(nowMs + getSettings().slaWarnMinutes * 60000);
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const hideSubjects = req.query.subjects === "0";
    const hid = new Set(hiddenIds(req.user));
    const one = <T,>(sql: string, ...a: unknown[]) => sqlite.prepare(sql).get(...a) as T;
    const OPEN = "t.merged_into IS NULL AND t.status IN ('new','open','pending')";

    const c = one<Record<string, number | null>>(
      `SELECT
         SUM(CASE WHEN ${OPEN} THEN 1 ELSE 0 END) open,
         SUM(CASE WHEN ${OPEN} AND t.assignee_id IS NULL THEN 1 ELSE 0 END) unassigned,
         SUM(CASE WHEN ${OPEN} AND t.priority IN ('critical','high') THEN 1 ELSE 0 END) urgent,
         SUM(CASE WHEN ${OPEN} AND ((t.first_response_at IS NULL AND t.first_response_due <= ?) OR (t.status != 'pending' AND t.resolution_due <= ?)) THEN 1 ELSE 0 END) atRisk,
         SUM(CASE WHEN ${OPEN} AND ((t.first_response_at IS NULL AND t.first_response_due < ?) OR (t.status != 'pending' AND t.resolution_due < ?)) THEN 1 ELSE 0 END) breached,
         SUM(CASE WHEN t.merged_into IS NULL AND t.created_at >= ? THEN 1 ELSE 0 END) createdToday,
         SUM(CASE WHEN t.resolved_at >= ? THEN 1 ELSE 0 END) resolvedToday
       FROM tickets t`, soon, soon, iso(nowMs), iso(nowMs), startOfDay.toISOString(), startOfDay.toISOString());

    const rows = sqlite.prepare(
      `SELECT t.id, t.subject, t.priority, t.status, t.team, u.name assignee, t.created_at, t.first_response_due fr_due, t.resolution_due res_due,
              t.first_response_at fr_at, t.major, (SELECT 1 FROM cjis_flags f WHERE f.ticket_id=t.id) cjis
       FROM tickets t LEFT JOIN users u ON u.id=t.assignee_id WHERE ${OPEN}`).all() as Row[];

    const slaOf = (r: Row): "breached" | "soon" | "ok" => {
      const due = [r.fr_at ? null : r.fr_due, r.status === "pending" ? null : r.res_due].filter(Boolean) as string[];
      if (due.some((d) => d < iso(nowMs))) return "breached";
      if (due.some((d) => d <= soon)) return "soon";
      return "ok";
    };
    const rank = { critical: 0, high: 1, normal: 2, low: 3 } as Record<string, number>;
    const score = (r: Row, s: string) => (r.major ? 0 : s === "breached" ? 1 : r.priority === "critical" ? 2 : s === "soon" ? 3 : r.priority === "high" ? 4 : !r.assignee ? 5 : 6);
    const attention = rows.map((r) => ({ r, s: slaOf(r) }))
      .sort((a, b) => score(a.r, a.s) - score(b.r, b.s) || (rank[a.r.priority] ?? 2) - (rank[b.r.priority] ?? 2) || a.r.created_at.localeCompare(b.r.created_at))
      .slice(0, 10)
      .map(({ r, s }) => ({
        id: r.id, priority: r.priority, status: r.status, team: r.team, assignee: r.assignee, sla: s, major: !!r.major,
        ageMinutes: Math.max(0, Math.round((nowMs - Date.parse(r.created_at)) / 60000)),
        subject: hideSubjects ? "" : r.cjis || hid.has(r.id) ? "Restricted ticket" : r.subject.slice(0, 90),
      }));

    const tally = (key: (r: Row) => string | null) => {
      const m = new Map<string, number>();
      for (const r of rows) { const k = key(r); if (k) m.set(k, (m.get(k) || 0) + 1); }
      return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count }));
    };
    const oldest = rows.reduce((m, r) => Math.min(m, Date.parse(r.created_at)), nowMs);
    res.json({
      generatedAt: iso(nowMs), appName: getSettings().appName, maintenance: activeWindowTitles(),
      counts: { open: c.open ?? 0, unassigned: c.unassigned ?? 0, urgent: c.urgent ?? 0, atRisk: c.atRisk ?? 0, breached: c.breached ?? 0, createdToday: c.createdToday ?? 0, resolvedToday: c.resolvedToday ?? 0, oldestHours: rows.length ? Math.floor((nowMs - oldest) / 3600000) : 0 },
      major: rows.filter((r) => r.major).map((r) => ({ id: r.id, subject: hideSubjects ? "" : r.cjis ? "Restricted ticket" : r.subject.slice(0, 90) })),
      attention, teams: tally((r) => r.team || "No team"), agents: tally((r) => r.assignee),
    });
  });
}
