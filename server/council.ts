// Monthly council and auditor report: counts and percentages only, never ticket subjects or names of requesters.
import type { Express, RequestHandler } from "express";
import { sqlite } from "./storage";

type T = { created_at: string; resolved_at: string | null; first_response_at: string | null; first_response_due: string | null; resolution_due: string | null; csat: number | null; category: string; department: string; priority: string; major: number; status: string };
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
const top = (rows: string[], n = 6) => { const m = new Map<string, number>(); for (const r of rows) m.set(r || "Not set", (m.get(r || "Not set") ?? 0) + 1); return Array.from(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count })); };
const monthRange = (m: string) => {
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const key = ok ? m : new Date().toISOString().slice(0, 7);
  const [y, mo] = key.split("-").map(Number);
  return { key, from: new Date(Date.UTC(y, mo - 1, 1)).toISOString(), to: new Date(Date.UTC(y, mo, 1)).toISOString() };
};

export function councilReport(month: string) {
  const { key, from, to } = monthRange(month);
  const made = sqlite.prepare("SELECT * FROM tickets WHERE merged_into IS NULL AND created_at>=? AND created_at<?").all(from, to) as T[];
  const done = sqlite.prepare("SELECT * FROM tickets WHERE merged_into IS NULL AND resolved_at>=? AND resolved_at<?").all(from, to) as T[];
  const resp = made.filter((r) => r.first_response_due);
  const respMet = resp.filter((r) => r.first_response_at && r.first_response_at <= r.first_response_due!);
  const reso = done.filter((r) => r.resolution_due);
  const resoMet = reso.filter((r) => r.resolved_at! <= r.resolution_due!);
  const rated = done.filter((r) => r.csat !== null);
  const hrs = done.map((r) => (Date.parse(r.resolved_at!) - Date.parse(r.created_at)) / 3600000).filter((n) => n >= 0).sort((a, b) => a - b);
  const median = hrs.length ? Math.round(hrs[Math.floor(hrs.length / 2)] * 10) / 10 : null;
  const open = (sqlite.prepare("SELECT COUNT(*) c FROM tickets WHERE merged_into IS NULL AND status NOT IN ('resolved','closed') AND created_at<?").get(to) as { c: number }).c;
  const ch = sqlite.prepare("SELECT kind,status,outcome FROM changes WHERE starts>=? AND starts<?").all(from, to) as { kind: string; status: string; outcome: string }[];
  const pr = sqlite.prepare("SELECT status,created,resolved_at FROM problems").all() as { status: string; created: string; resolved_at: string | null }[];
  return {
    month: key, generated: new Date().toISOString(),
    tickets: { created: made.length, resolved: done.length, stillOpenAtMonthEnd: open, majorIncidents: made.filter((r) => r.major).length, medianResolutionHours: median },
    sla: { responseMetPct: pct(respMet.length, resp.length), responseTotal: resp.length, resolutionMetPct: pct(resoMet.length, reso.length), resolutionTotal: reso.length },
    satisfaction: { rated: rated.length, goodPct: pct(rated.filter((r) => r.csat === 1).length, rated.length) },
    topCategories: top(made.map((r) => r.category)), topDepartments: top(made.map((r) => r.department)), byPriority: top(made.map((r) => r.priority), 6),
    changes: { total: ch.length, emergency: ch.filter((c) => c.kind === "emergency").length, completed: ch.filter((c) => c.status === "completed").length, failed: ch.filter((c) => c.status === "failed").length, backedOut: ch.filter((c) => c.outcome === "backed_out").length, withIssues: ch.filter((c) => c.outcome === "issues").length },
    problems: { opened: pr.filter((p) => p.created >= from && p.created < to).length, resolved: pr.filter((p) => p.resolved_at && p.resolved_at >= from && p.resolved_at < to).length, knownErrors: pr.filter((p) => p.status === "known_error").length },
  };
}

export function councilCsv(r: ReturnType<typeof councilReport>) {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows: unknown[][] = [["Section", "Measure", "Value"],
    ["Tickets", "Created", r.tickets.created], ["Tickets", "Resolved", r.tickets.resolved], ["Tickets", "Still open at month end", r.tickets.stillOpenAtMonthEnd], ["Tickets", "Major incidents", r.tickets.majorIncidents], ["Tickets", "Median hours to resolve", r.tickets.medianResolutionHours],
    ["Service levels", "First response met (percent)", r.sla.responseMetPct], ["Service levels", "Resolution met (percent)", r.sla.resolutionMetPct],
    ["Satisfaction", "Rated tickets", r.satisfaction.rated], ["Satisfaction", "Good (percent)", r.satisfaction.goodPct],
    ...r.topCategories.map((c) => ["Top category", c.name, c.count]), ...r.topDepartments.map((c) => ["Top department", c.name, c.count]),
    ["Changes", "Total", r.changes.total], ["Changes", "Emergency", r.changes.emergency], ["Changes", "Completed", r.changes.completed], ["Changes", "Failed", r.changes.failed], ["Changes", "Backed out", r.changes.backedOut], ["Changes", "Completed with issues", r.changes.withIssues],
    ["Problems", "Opened", r.problems.opened], ["Problems", "Resolved", r.problems.resolved], ["Problems", "Known errors open", r.problems.knownErrors]];
  return rows.map((row) => row.map(q).join(",")).join("\r\n");
}

export function registerCouncil(app: Express, agent: RequestHandler) {
  app.get("/api/reports/council", agent, (req, res) => res.json(councilReport(String(req.query.month ?? ""))));
  app.get("/api/reports/council.csv", agent, (req, res) => {
    const r = councilReport(String(req.query.month ?? ""));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="council-report-${r.month}.csv"`);
    res.send(councilCsv(r));
  });
}
