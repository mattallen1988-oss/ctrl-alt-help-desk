export const usd = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export type Level = "none" | "ok" | "warn" | "over";
export const LEVEL_TEXT: Record<Level, string> = { none: "No budget set", ok: "On track", warn: "Over 80 percent used", over: "Over budget" };
const TONE: Record<Level, string> = { none: "bg-muted-foreground/40", ok: "bg-emerald-600", warn: "bg-amber-500", over: "bg-red-600" };

/** Stacked bar: spent, then committed (approved purchases), against the plan. */
export function Meter({ planned, spent, committed, level }: { planned: number; spent: number; committed: number; level: Level }) {
  const base = Math.max(planned, spent + committed, 1);
  const sp = Math.min(100, (spent / base) * 100), co = Math.min(100 - sp, (committed / base) * 100);
  return (
    <div className="h-2.5 overflow-hidden rounded bg-muted" role="img" aria-label={`${LEVEL_TEXT[level]}: ${usd(spent)} spent and ${usd(committed)} committed of ${usd(planned)}`}>
      <div className="flex h-full"><div className={TONE[level]} style={{ width: `${sp}%` }} /><div className={`${TONE[level]} opacity-50`} style={{ width: `${co}%` }} /></div>
    </div>
  );
}
export const LevelPill = ({ level }: { level: Level }) => level === "none" ? null : <span className={`rounded border px-2 py-0.5 text-xs ${level === "over" ? "border-red-500 text-red-700 dark:text-red-300" : level === "warn" ? "border-amber-500 text-amber-700 dark:text-amber-300" : "border-emerald-600 text-emerald-700 dark:text-emerald-300"}`}>{LEVEL_TEXT[level]}</span>;
