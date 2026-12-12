// Manager dashboard: one read-only summary of backlog, SLA, satisfaction and workload,
// compared with the previous period, with plain-language highlights.
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { sqlite } from "./storage";
import { accessFor } from "./access-control";

type R = {
  id: number; subject: string; status: string; priority: string; category: string; team: string; department: string;
  created_at: string; resolved_at: string | null; first_response_at: string | null; first_response_due: string | null;
  resolution_due: string | null; sla_paused_at: string | null; csat: number | null; assignee: string | null;
};
const DAY = 86400000;
const t = (s: string | null) => (s ? Date.parse(s) : NaN);
const isOpen = (r: R) => r.status !== "resolved" && r.status !== "closed";
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

function stats(all: R[], from: number, to: number) {
  const made = all.filter((r) => t(r.created_at) >= from && t(r.created_at) < to);
  const done = all.filter((r) => r.resolved_at && t(r.resolved_at) >= from && t(r.resolved_at) < to);
  const resp = made.filter((r) => r.first_response_due);
  const respMet = resp.filter((r) => r.first_response_at && r.first_response_at <= r.first_response_due!);
  const reso = done.filter((r) => r.resolution_due);
  const resoMet = reso.filter((r) => r.resolved_at! <= r.resolution_due!);
  const rated = done.filter((r) => r.csat !== null);
  return {
    created: made.length, resolved: done.length,
    responseSla: pct(respMet.length, resp.length), resolutionSla: pct(resoMet.length, reso.length),
    avgFirstResponseMin: round1(avg(resp.filter((r) => r.first_response_at).map((r) => (t(r.first_response_at) - t(r.created_at)) / 60000))),
    avgResolutionHours: round1(avg(done.map((r) => (t(r.resolved_at) - t(r.created_at)) / 3600000))),
    satisfaction: pct(rated.filter((r) => r.csat === 1).length, rated.length), ratings: rated.length,
    made, done,
  };
}

function groupRows(all: R[], from: number, to: number, key: (r: R) => string, limit: number) {
  const s = stats(all, from, to), prev = stats(all, from - (to - from), from);
  const names = new Set<string>(); s.made.forEach((r) => names.add(key(r) || "(none)"));
  return Array.from(names).map((name) => {
    const k = (r: R) => (key(r) || "(none)") === name;
    const g = stats(all.filter(k), from, to);
    return { name, created: g.created, previous: prev.made.filter(k).length, resolved: g.resolved, open: all.filter((r) => k(r) && isOpen(r)).length, resolutionSla: g.resolutionSla, avgResolutionHours: g.avgResolutionHours };
  }).sort((a, b) => b.created - a.created).slice(0, limit);
}

export function managerSummary(days: number, viewer: { id: number; role: string } | null = null) {
  const hid = new Set(hiddenIds(viewer));
  const nowMs = Date.now(), from = nowMs - days * DAY, to = nowMs + 1000;
  const all = sqlite.prepare(`SELECT t.id,t.subject,t.status,t.priority,t.category,t.team,t.department,t.created_at,t.resolved_at,t.first_response_at,t.first_response_due,t.resolution_due,t.sla_paused_at,t.csat,u.name AS assignee
    FROM tickets t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.merged_into IS NULL AND (t.created_at>=? OR t.resolved_at IS NULL OR t.resolved_at>=?)`)
    .all(new Date(nowMs - Math.max(2 * days, 57) * DAY).toISOString(), new Date(nowMs - Math.max(2 * days, 57) * DAY).toISOString()) as R[];
  const cur = stats(all, from, to), prev = stats(all, from - days * DAY, from);
  const open = all.filter(isOpen);
  const visibleOpen = open.filter((r) => !hid.has(r.id));
  const age = (r: R) => (nowMs - t(r.created_at)) / DAY;
  const breached = open.filter((r) => r.resolution_due && !r.sla_paused_at && t(r.resolution_due) < nowMs);
  const backlog = {
    open: open.length, unassigned: open.filter((r) => !r.assignee).length, urgent: open.filter((r) => r.priority === "critical" || r.priority === "high").length,
    over7: open.filter((r) => age(r) > 7).length, over30: open.filter((r) => age(r) > 30).length, breached: breached.length,
    oldest: visibleOpen.slice().sort((a, b) => t(a.created_at) - t(b.created_at)).slice(0, 5).map((r) => ({ id: r.id, subject: r.subject, priority: r.priority, status: r.status, assignee: r.assignee, ageDays: Math.floor(age(r)) })),
  };
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const end = to - (7 - i) * 7 * DAY, start = end - 7 * DAY;
    const w = stats(all, start, end);
    return { start: new Date(start).toISOString().slice(0, 10), created: w.created, resolved: w.resolved, resolutionSla: w.resolutionSla };
  });
  const agents = Array.from(new Set(all.map((r) => r.assignee).filter((x): x is string => !!x))).map((name) => {
    const mine = all.filter((r) => r.assignee === name), s = stats(mine, from, to);
    return { name, open: mine.filter(isOpen).length, resolved: s.resolved, avgResolutionHours: s.avgResolutionHours, satisfaction: s.satisfaction, ratings: s.ratings };
  }).filter((a) => a.open || a.resolved).sort((a, b) => b.open - a.open || b.resolved - a.resolved);

  const highlights: string[] = [];
  const diff = (a: number | null, b: number | null) => (a !== null && b !== null ? a - b : null);
  const d = diff(cur.resolutionSla, prev.resolutionSla);
  if (d !== null && Math.abs(d) >= 5) highlights.push(`Resolved on time ${d > 0 ? "improved" : "fell"} ${Math.abs(d)} points to ${cur.resolutionSla}%.`);
  if (prev.created >= 5 && Math.abs(cur.created - prev.created) / prev.created >= 0.25) highlights.push(`Ticket volume is ${cur.created > prev.created ? "up" : "down"} ${Math.round((Math.abs(cur.created - prev.created) / prev.created) * 100)}% on the previous period (${cur.created} against ${prev.created}).`);
  if (cur.created > cur.resolved + 2) highlights.push(`More tickets came in than were resolved (${cur.created} against ${cur.resolved}), so the backlog is growing.`);
  if (backlog.breached) highlights.push(`${backlog.breached} open ticket${backlog.breached === 1 ? " is" : "s are"} already past the resolution deadline.`);
  if (backlog.unassigned) highlights.push(`${backlog.unassigned} open ticket${backlog.unassigned === 1 ? " has" : "s have"} no assignee.`);
  if (backlog.over30) highlights.push(`${backlog.over30} open ticket${backlog.over30 === 1 ? " is" : "s are"} more than 30 days old.`);
  const load = agents.filter((a) => a.open > 0);
  if (load.length > 1 && load[0].open >= 2 * Math.max(1, load[load.length - 1].open) && load[0].open >= 6) highlights.push(`${load[0].name} holds ${load[0].open} open tickets, well above the rest of the team.`);
  if (cur.satisfaction !== null && cur.ratings >= 5 && cur.satisfaction < 80) highlights.push(`Satisfaction is ${cur.satisfaction}% over ${cur.ratings} ratings.`);
  if (!highlights.length) highlights.push("Nothing stands out. Volume, deadlines and backlog look steady.");

  const { made: _m, done: _d, ...c } = cur; const { made: _pm, done: _pd, ...p } = prev;
  return {
    days, generatedAt: new Date().toISOString(), current: c, previous: p, backlog, weeks, highlights,
    teams: groupRows(all, from, to, (r) => r.team, 10), categories: groupRows(all, from, to, (r) => r.category, 8),
    departments: groupRows(all, from, to, (r) => r.department, 8), agents,
  };
}

export function registerManager(app: Express, agent: RequestHandler) {
  app.get("/api/reports/manager", agent, (req, res) => {
    const days = Math.min(365, Math.max(7, Math.round(Number(req.query.days)) || 30));
    const sum = managerSummary(days, req.user ?? null);
    // Someone without ticket access (an auditor) gets counts but no ticket subjects
    if (req.user && req.user.role !== "admin" && accessFor(req.user.role).tickets < 1) sum.backlog.oldest = [];
    res.json(sum);
  });
}
