import type { AppSettings, Priority, SlaState, Ticket } from "@shared/schema";

/**
 * SLA clock with optional business hours.
 * Times are computed in the server's local timezone (set TZ in docker-compose).
 * Critical tickets always run on a 24x7 clock, like most ITSM tools.
 */
type BH = AppSettings["businessHours"];

function use24x7(bh: BH, priority: string) {
  return !bh.enabled || priority === "critical" || bh.days.length === 0 || bh.end <= bh.start;
}

export const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** True when the day is on the holiday list (the SLA clock stops, like a weekend). */
export function isHoliday(day: Date, bh: BH): boolean {
  const ymd = ymdLocal(day);
  return (bh.holidays ?? []).some((h) => h.date === ymd);
}

function windowFor(day: Date, bh: BH): [number, number] | null {
  if (!bh.days.includes(day.getDay()) || isHoliday(day, bh)) return null;
  const s = new Date(day);
  s.setHours(bh.start, 0, 0, 0);
  const e = new Date(day);
  e.setHours(bh.end, 0, 0, 0);
  return [s.getTime(), e.getTime()];
}

/** Adds working minutes to a start time. */
export function addWorkingMinutes(start: Date, minutes: number, bh: BH, priority: string): Date {
  if (use24x7(bh, priority)) return new Date(start.getTime() + minutes * 60000);
  let remaining = minutes * 60000;
  let cursor = start.getTime();
  for (let guard = 0; guard < 800; guard++) {
    const day = new Date(cursor);
    const w = windowFor(day, bh);
    if (w) {
      const from = Math.max(cursor, w[0]);
      if (from < w[1]) {
        const avail = w[1] - from;
        if (remaining <= avail) return new Date(from + remaining);
        remaining -= avail;
      }
    }
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
    cursor = next.getTime();
  }
  return new Date(cursor);
}

/** Working minutes between two instants (used to resume a paused clock). */
export function workingMinutesBetween(a: Date, b: Date, bh: BH, priority: string): number {
  if (b <= a) return 0;
  if (use24x7(bh, priority)) return (b.getTime() - a.getTime()) / 60000;
  let total = 0;
  let cursor = a.getTime();
  for (let guard = 0; guard < 800 && cursor < b.getTime(); guard++) {
    const day = new Date(cursor);
    const w = windowFor(day, bh);
    if (w) {
      const from = Math.max(cursor, w[0]);
      const to = Math.min(b.getTime(), w[1]);
      if (to > from) total += to - from;
    }
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
    cursor = next.getTime();
  }
  return total / 60000;
}

export function initialDueDates(priority: Priority | string, created: Date, s: AppSettings) {
  const target = s.sla[priority as Priority] ?? s.sla.normal;
  return {
    firstResponseDue: target.response > 0 ? addWorkingMinutes(created, target.response * 60, s.businessHours, priority).toISOString() : null,
    resolutionDue: target.resolve > 0 ? addWorkingMinutes(created, target.resolve * 60, s.businessHours, priority).toISOString() : null,
  };
}

/**
 * Returns SLA field changes for a status / priority transition.
 * - Entering "pending" pauses the resolution clock (waiting on requester).
 * - Leaving "pending" shifts the resolution due date by the paused working time.
 * - Changing priority recalculates targets from the original creation time.
 */
export function slaTransition(
  before: Ticket,
  after: { status: string; priority: string },
  s: AppSettings,
): Partial<Ticket> {
  const patch: Partial<Ticket> = {};
  const nowD = new Date();

  if (after.priority !== before.priority) {
    const d = initialDueDates(after.priority, new Date(before.createdAt), s);
    if (!before.firstResponseAt) patch.firstResponseDue = d.firstResponseDue;
    patch.resolutionDue = d.resolutionDue;
    patch.slaWarned = false;
    patch.slaBreachNotified = false;
  }

  const wasPending = before.status === "pending";
  const isPending = after.status === "pending";
  if (!wasPending && isPending) {
    patch.slaPausedAt = nowD.toISOString();
  } else if (wasPending && !isPending && before.slaPausedAt) {
    const due = patch.resolutionDue ?? before.resolutionDue;
    if (due && !["resolved", "closed"].includes(after.status)) {
      const pausedMins = workingMinutesBetween(new Date(before.slaPausedAt), nowD, s.businessHours, after.priority);
      patch.resolutionDue = addWorkingMinutes(new Date(due), pausedMins, s.businessHours, after.priority).toISOString();
    }
    patch.slaPausedAt = null;
  }

  // Reopened: give the clock a fresh window
  if (["resolved", "closed"].includes(before.status) && !["resolved", "closed"].includes(after.status)) {
    const target = s.sla[after.priority as Priority] ?? s.sla.normal;
    patch.resolutionDue = target.resolve > 0 ? addWorkingMinutes(nowD, target.resolve * 60, s.businessHours, after.priority).toISOString() : null;
    patch.slaWarned = false;
    patch.slaBreachNotified = false;
  }
  return patch;
}

export function slaStates(t: Ticket, warnMinutes: number): { responseSla: SlaState; resolutionSla: SlaState } {
  const nowMs = Date.now();
  const warnMs = warnMinutes * 60000;
  const closed = ["resolved", "closed"].includes(t.status);

  const evalDue = (due: string | null, doneAt: string | null, paused: boolean): SlaState => {
    if (!due) return "none";
    const dueMs = new Date(due).getTime();
    if (doneAt) return new Date(doneAt).getTime() <= dueMs ? "met" : "breached";
    if (paused) return "paused";
    if (nowMs > dueMs) return "breached";
    if (dueMs - nowMs <= warnMs) return "warning";
    return "ok";
  };

  return {
    responseSla: evalDue(t.firstResponseDue, t.firstResponseAt ?? (closed ? t.resolvedAt : null), false),
    resolutionSla: evalDue(t.resolutionDue, closed ? t.resolvedAt : null, t.status === "pending"),
  };
}
