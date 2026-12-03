// A small Gantt chart with no chart library: day, week and month zoom, a today line, dependency arrows,
// and drag to move or resize a bar (or use the arrow keys on a focused bar).
import { useMemo, useRef, useState } from "react";

export type GRow = { key: string; label: string; sub?: string; start: string | null; end: string | null; done?: boolean; pct?: number; dependsOn?: string | null; group?: boolean; baseStart?: string | null; baseEnd?: string | null };
export type Marker = { date: string; label: string };
type Zoom = "day" | "week" | "month";

const DAY = 86400000;
const n = (d: string) => Math.round(Date.parse(d + "T00:00:00Z") / DAY);
const iso = (x: number) => new Date(x * DAY).toISOString().slice(0, 10);
const todayStr = () => new Date().toLocaleDateString("en-CA");
const PX: Record<Zoom, number> = { day: 28, week: 10, month: 3.5 };
const ROW = 34;
const fmt = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function Gantt({ rows, markers = [], editable = false, onMove, zoom: zoomProp, onZoom, bare = false, onLabel, empty = "No dated tasks yet. Add a start and end date to a task to see it here." }: {
  rows: GRow[]; markers?: Marker[]; editable?: boolean; onMove?: (key: string, start: string, end: string) => void; zoom?: Zoom; onZoom?: (z: Zoom) => void; bare?: boolean; onLabel?: (key: string) => void; empty?: string;
}) {
  const [zl, setZl] = useState<Zoom>("week");
  const zoom = zoomProp ?? zl;
  const dw = PX[zoom];
  const [drag, setDrag] = useState<{ key: string; mode: "move" | "start" | "end"; dx: number } | null>(null);
  const origin = useRef(0);
  const today = todayStr();

  const dated = rows.filter((r) => r.start || r.end);
  const bounds = useMemo(() => {
    const all = [...dated.flatMap((r) => [r.start ?? r.end!, r.end ?? r.start!, ...(r.baseStart && r.baseEnd ? [r.baseStart, r.baseEnd] : [])]), ...markers.map((m) => m.date), today].map(n);
    const lo = Math.min(...all) - 3, hi = Math.max(...all) + 10;
    return { lo, days: Math.max(hi - lo, 28) };
  }, [dated.map((r) => r.start + "" + r.end + (r.baseStart ?? "") + (r.baseEnd ?? "")).join("|"), markers.map((m) => m.date).join("|")]);
  const x = (d: number) => (d - bounds.lo) * dw;
  const width = bounds.days * dw;
  const idx = new Map(rows.map((r, i) => [r.key, i]));

  const live = (r: GRow) => {
    let s = n(r.start ?? r.end!), e = n(r.end ?? r.start!);
    if (drag?.key === r.key) { const d = Math.round(drag.dx / dw); if (drag.mode === "move") { s += d; e += d; } else if (drag.mode === "start") s = Math.min(s + d, e); else e = Math.max(e + d, s); }
    return { s, e };
  };

  const ticks = useMemo(() => {
    const out: { at: number; label: string; major: boolean }[] = [];
    for (let d = bounds.lo; d < bounds.lo + bounds.days; d++) {
      const dt = new Date(d * DAY), dom = dt.getUTCDate(), dow = dt.getUTCDay();
      if (zoom === "day") out.push({ at: d, label: dom === 1 || d === bounds.lo ? dt.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : String(dom), major: dom === 1 });
      else if (zoom === "week" && dow === 1) out.push({ at: d, label: dt.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }), major: dom <= 7 });
      else if (zoom === "month" && dom === 1) out.push({ at: d, label: dt.toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" }), major: dt.getUTCMonth() === 0 });
    }
    return out;
  }, [bounds, zoom]);

  const begin = (e: React.PointerEvent, r: GRow, mode: "move" | "start" | "end") => {
    if (!editable || r.group || !onMove) return;
    e.preventDefault(); e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    origin.current = e.clientX; setDrag({ key: r.key, mode, dx: 0 });
  };
  const finish = (r: GRow) => {
    if (!drag) return;
    const { s, e } = live(r);
    const changed = s !== n(r.start ?? r.end!) || e !== n(r.end ?? r.start!);
    setDrag(null);
    if (changed) onMove?.(r.key, iso(s), iso(e));
  };
  const keys = (e: React.KeyboardEvent, r: GRow) => {
    if (!editable || r.group || !onMove || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const d = e.key === "ArrowRight" ? 1 : -1, s = n(r.start ?? r.end!), en = n(r.end ?? r.start!);
    if (e.shiftKey) { const ne = Math.max(en + d, s); onMove(r.key, iso(s), iso(ne)); } else onMove(r.key, iso(s + d), iso(en + d));
  };

  if (!dated.length) return <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground" data-testid="gantt-empty">{empty}</p>;

  return (
    <div className="rounded-md border" data-testid="gantt">
      {bare ? null : <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
        <span>{editable ? "Drag a bar to move it, drag an end to resize it, or focus a bar and use the arrow keys." : "Read-only timeline."}{rows.some((r) => r.baseStart) ? " The thin dark bar under a task is its baseline." : ""}</span>
        <div className="flex gap-1" role="group" aria-label="Zoom">
          {(["day", "week", "month"] as Zoom[]).map((z) => <button key={z} type="button" aria-pressed={zoom === z} onClick={() => (onZoom ? onZoom(z) : setZl(z))} className={`rounded border px-2 py-0.5 ${zoom === z ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} data-testid={`gantt-zoom-${z}`}>{z === "day" ? "Days" : z === "week" ? "Weeks" : "Months"}</button>)}
        </div>
      </div>}
      <div className="flex">
        <div className="w-36 shrink-0 border-r sm:w-52">
          <div className="h-8 border-b" />
          {rows.map((r) => <div key={r.key} className={`flex items-center overflow-hidden border-b px-2 text-sm ${r.group ? "bg-muted/50 font-semibold" : ""}`} style={{ height: ROW }} title={r.label}>{onLabel ? <button type="button" className={`truncate text-left hover:underline ${r.done ? "text-muted-foreground line-through" : ""}`} onClick={() => onLabel(r.key)}>{r.label}</button> : <span className={`truncate ${r.done ? "text-muted-foreground line-through" : ""}`}>{r.label}</span>}</div>)}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div className="relative" style={{ width, minHeight: 32 + rows.length * ROW }}>
            <div className="relative h-8 border-b">
              {ticks.map((t) => <div key={t.at} className={`absolute top-0 h-8 border-l pl-1 text-[11px] leading-8 text-muted-foreground ${t.major ? "border-foreground/30 font-medium" : "border-border"}`} style={{ left: x(t.at) }}>{t.label}</div>)}
            </div>
            {ticks.map((t) => <div key={"g" + t.at} className="absolute top-8 bottom-0 border-l border-border/50" style={{ left: x(t.at) }} />)}
            {rows.map((r, i) => <div key={"r" + r.key} className="absolute left-0 right-0 border-b" style={{ top: 32 + i * ROW, height: ROW }} />)}
            {markers.map((m) => <div key={m.label + m.date} className="absolute top-8 bottom-0 border-l-2 border-dashed border-amber-500" style={{ left: x(n(m.date)) }} title={`${m.label}: ${fmt(m.date)}`}><span className="absolute -top-0 left-1 whitespace-nowrap rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">{m.label}</span></div>)}
            <div className="absolute top-8 bottom-0 border-l-2 border-red-500" style={{ left: x(n(today)) }} title="Today" data-testid="gantt-today"><span className="absolute left-1 top-0 rounded bg-red-500 px-1 text-[10px] text-white">Today</span></div>

            <svg className="pointer-events-none absolute left-0 top-0" width={width} height={32 + rows.length * ROW} aria-hidden>
              {rows.map((r, i) => {
                const pi = r.dependsOn ? idx.get(r.dependsOn) : undefined;
                if (pi === undefined || r.group) return null;
                const p = rows[pi]; if (!(p.start || p.end) || !(r.start || r.end)) return null;
                const a = live(p), b = live(r);
                const y1 = 32 + pi * ROW + ROW / 2, y2 = 32 + i * ROW + ROW / 2, x1 = x(a.e + 1), x2 = x(b.s);
                // Usual case: step out of the end of the predecessor and into the start of the dependent.
                // Same-day hand-off: drop from the predecessor straight down onto the dependent's bar.
                const d = x2 >= x1 + 8 ? `M${x1},${y1} H${x1 + (x2 - x1) / 2} V${y2} H${x2 - 2}` : `M${x(a.e) + dw / 2},${y1 + 8} V${y2 - 11}`;
                return <path key={r.key} d={d} fill="none" stroke="currentColor" strokeWidth="1.25" className="text-muted-foreground" markerEnd="url(#gh)" />;
              })}
              <defs><marker id="gh" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 z" className="fill-muted-foreground" /></marker></defs>
            </svg>

            {rows.map((r, i) => {
              if (!r.baseStart || !r.baseEnd || r.group) return null;
              const bs = n(r.baseStart), be = n(r.baseEnd), cur = live(r);
              const slip = cur.e - be;
              return <div key={"base" + r.key} className="pointer-events-none absolute h-1.5 rounded-sm bg-foreground/45" style={{ left: x(bs), width: Math.max((be - bs + 1) * dw, 4), top: 32 + i * ROW + ROW - 8 }} data-testid={`gantt-base-${r.key}`} title={`Baseline ${fmt(r.baseStart)} to ${fmt(r.baseEnd)}${slip ? `, ${slip > 0 ? slip + " day(s) late" : -slip + " day(s) early"}` : ", on plan"}`} />;
            })}
            {rows.map((r, i) => {
              if (!(r.start || r.end)) return null;
              const { s, e } = live(r);
              const left = x(s), w = Math.max((e - s + 1) * dw, 6);
              const late = !r.done && !r.group && e < n(today);
              const tone = r.group ? "bg-foreground/25" : r.done ? "bg-muted-foreground/40" : late ? "bg-red-500/30" : "bg-primary/30";
              const fill = r.group ? "bg-foreground/60" : r.done ? "bg-muted-foreground" : late ? "bg-red-500" : "bg-primary";
              const pct = r.done ? 100 : r.pct ?? 0;
              const label = `${r.label}, ${fmt(iso(s))} to ${fmt(iso(e))}, ${pct} percent${late ? ", overdue" : ""}`;
              return (
                <div key={"b" + r.key} role={editable && !r.group ? "slider" : "img"} aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} tabIndex={editable && !r.group ? 0 : -1}
                  className={`group absolute flex touch-none items-center overflow-hidden rounded ${tone} ${editable && !r.group ? "cursor-grab outline-offset-2 focus-visible:outline focus-visible:outline-2 active:cursor-grabbing" : ""} ${r.group ? "h-3" : "h-5"}`}
                  style={{ left, width: w, top: 32 + i * ROW + (r.group ? (ROW - 12) / 2 : (ROW - 20) / 2) }}
                  data-testid={`gantt-bar-${r.key}`}
                  onPointerDown={(ev) => begin(ev, r, "move")}
                  onPointerMove={(ev) => drag?.key === r.key && setDrag({ ...drag, dx: ev.clientX - origin.current })}
                  onPointerUp={() => finish(r)} onPointerCancel={() => setDrag(null)} onKeyDown={(ev) => keys(ev, r)}>
                  <div className={`absolute inset-y-0 left-0 ${fill}`} style={{ width: `${pct}%` }} />
                  {!r.group && w > 60 ? <span className="relative z-10 truncate px-1.5 text-[11px] font-medium text-foreground">{fmt(iso(s))} - {fmt(iso(e))}</span> : null}
                  {editable && !r.group ? <>
                    <span className="absolute inset-y-0 left-0 w-2 cursor-ew-resize" onPointerDown={(ev) => begin(ev, r, "start")} data-testid={`gantt-start-${r.key}`} />
                    <span className="absolute inset-y-0 right-0 w-2 cursor-ew-resize" onPointerDown={(ev) => begin(ev, r, "end")} data-testid={`gantt-end-${r.key}`} />
                  </> : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
