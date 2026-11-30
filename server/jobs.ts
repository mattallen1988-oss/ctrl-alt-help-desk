// Last-run bookkeeping for scheduled jobs, so restarts do not repeat or skip work.
import { sqlite, now } from "./storage";

sqlite.exec("CREATE TABLE IF NOT EXISTS job_state (name TEXT PRIMARY KEY, last_run TEXT NOT NULL)");

export function lastRun(name: string): string | null {
  return (sqlite.prepare("SELECT last_run FROM job_state WHERE name=?").get(name) as { last_run: string } | undefined)?.last_run ?? null;
}
export function markRun(name: string, at = now()) {
  sqlite.prepare("INSERT INTO job_state(name,last_run) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET last_run=excluded.last_run").run(name, at);
}

/** Runs `fn` every `ms`, never overlapping itself. Errors are logged, not thrown. */
export function every(ms: number, label: string, fn: () => unknown | Promise<unknown>, firstDelay = 15000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.warn(`[${label}]`, (e as Error).message);
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, firstDelay).unref();
  setInterval(tick, ms).unref();
}

/** Local calendar date as YYYY-MM-DD (server time zone; set TZ to change it). */
export const localDate = (d = new Date()) => d.toLocaleDateString("en-CA");
export const addDays = (d: string, n: number) => {
  const x = new Date(d + "T12:00:00");
  x.setDate(x.getDate() + n);
  return localDate(x);
};
