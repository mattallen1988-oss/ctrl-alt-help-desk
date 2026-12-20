import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Maximize, Minimize } from "lucide-react";

type Item = { id: number; subject: string; priority: string; status: string; team: string; assignee: string | null; sla: "breached" | "soon" | "ok"; major: boolean; ageMinutes: number };
type Data = {
  generatedAt: string; appName: string;
  maintenance?: string[];
  systemsDown?: { id: number; name: string; since: string }[];
  counts: { open: number; unassigned: number; urgent: number; atRisk: number; breached: number; createdToday: number; resolvedToday: number; oldestHours: number };
  major: { id: number; subject: string }[]; attention: Item[]; teams: { name: string; count: number }[]; agents: { name: string; count: number }[];
};

const age = (m: number) => (m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`);
const PRI: Record<string, string> = { critical: "bg-red-600 text-white", high: "bg-orange-500 text-black", normal: "bg-sky-700 text-white", low: "bg-slate-600 text-white" };

function Tile({ label, value, tone = "" }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className={`rounded-lg border-2 p-4 ${tone || "border-slate-700 bg-slate-900"}`}>
      <div className="text-5xl font-bold tabular-nums leading-none xl:text-7xl">{value}</div>
      <div className="mt-2 text-sm font-semibold uppercase tracking-wide text-slate-200 xl:text-lg">{label}</div>
    </div>
  );
}

export function WallboardPage() {
  const hideSubjects = window.location.hash.includes("subjects=0");
  const url = "/api/wallboard" + (hideSubjects ? "?subjects=0" : "");
  const q = useQuery<Data>({ queryKey: [url], refetchInterval: 20000, retry: false });
  const [clock, setClock] = useState(() => new Date());
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => { const t = setInterval(() => setClock(new Date()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { const f = () => setFull(!!document.fullscreenElement); document.addEventListener("fullscreenchange", f); return () => document.removeEventListener("fullscreenchange", f); }, []);
  const d = q.data;
  const stale = !d || clock.getTime() - Date.parse(d.generatedAt) > 90000 || q.isError;
  const c = d?.counts;
  return (
    <div className="min-h-screen bg-slate-950 p-4 text-white xl:p-8" data-testid="wallboard">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold xl:text-4xl">{d?.appName || "Help desk"} <span className="font-normal text-slate-300">Wallboard</span></h1>
        <div className="flex items-center gap-4">
          <div className={`rounded px-3 py-1 text-sm font-semibold ${stale ? "bg-red-700" : "bg-slate-800 text-slate-200"}`} role="status">
            {stale ? (d ? `Out of date. Last update ${new Date(d.generatedAt).toLocaleTimeString()}` : q.isError ? "Cannot load data" : "Loading…") : `Updated ${new Date(d!.generatedAt).toLocaleTimeString()}`}
          </div>
          <div className="text-2xl font-bold tabular-nums xl:text-4xl">{clock.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
          <button type="button" className="rounded border border-slate-500 p-2 hover:bg-slate-800" aria-label={full ? "Exit full screen" : "Full screen"} onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}>{full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}</button>
          <a className="text-sm underline" href="#/wallboard/status">Status board</a>
          <a className="text-sm underline" href="#/">Back to help desk</a>
        </div>
      </header>

      {q.isError && !d && <p className="rounded border border-red-500 p-4 text-lg" role="alert">{q.error.message}. Sign in to the help desk as an agent, then reopen this page.</p>}

      {!!d?.maintenance?.length && (
        <div className="mb-4 rounded-lg border-2 border-amber-300 bg-amber-600 p-3 text-lg font-bold xl:text-2xl" role="status" data-testid="wallboard-maintenance">
          Maintenance in progress: {d.maintenance.join("  |  ")}
        </div>
      )}

      {!!d?.systemsDown?.length && (
        <div className="mb-4 rounded-lg border-2 border-red-400 bg-red-800 p-4 text-xl font-bold xl:text-3xl" role="alert" data-testid="wallboard-systems">
          {d.systemsDown.length === 1 ? "System down" : `${d.systemsDown.length} systems down`}: {d.systemsDown.map((x) => x.name).join(", ")}
        </div>
      )}

      {!!d?.major.length && (
        <div className="mb-4 rounded-lg border-2 border-red-400 bg-red-700 p-4 text-xl font-bold xl:text-3xl" role="alert">
          Major incident{d.major.length > 1 ? "s" : ""}: {d.major.map((m) => `#${m.id}${m.subject ? " " + m.subject : ""}`).join("  |  ")}
        </div>
      )}

      {c && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Open tickets" value={c.open} />
            <Tile label="Unassigned" value={c.unassigned} tone={c.unassigned ? "border-amber-400 bg-amber-900" : ""} />
            <Tile label="Critical or high" value={c.urgent} tone={c.urgent ? "border-orange-400 bg-orange-900" : ""} />
            <Tile label="SLA breached" value={c.breached} tone={c.breached ? "border-red-400 bg-red-800" : ""} />
            <Tile label="SLA at risk" value={Math.max(0, c.atRisk - c.breached)} tone={c.atRisk > c.breached ? "border-amber-400 bg-amber-900" : ""} />
            <Tile label="Opened today" value={c.createdToday} />
            <Tile label="Resolved today" value={c.resolvedToday} tone="border-emerald-500 bg-emerald-900" />
            <Tile label="Oldest open" value={c.oldestHours >= 48 ? `${Math.floor(c.oldestHours / 24)} d` : `${c.oldestHours} h`} />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <section className="rounded-lg border border-slate-700 bg-slate-900 p-4 lg:col-span-2" aria-label="Needs attention">
              <h2 className="mb-3 text-xl font-bold xl:text-3xl">Needs attention</h2>
              {d.attention.length === 0 ? <p className="text-lg text-slate-300">Nothing is waiting.</p> : (
                <ul className="divide-y divide-slate-700">
                  {d.attention.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-base xl:text-2xl">
                      <span className="w-16 font-mono font-bold tabular-nums">#{t.id}</span>
                      <span className={`rounded px-2 py-0.5 text-sm font-bold uppercase xl:text-lg ${PRI[t.priority] || PRI.normal}`}>{t.priority}</span>
                      {t.sla !== "ok" && <span className={`rounded px-2 py-0.5 text-sm font-bold xl:text-lg ${t.sla === "breached" ? "bg-red-600" : "bg-amber-400 text-black"}`}>{t.sla === "breached" ? "SLA BREACHED" : "SLA SOON"}</span>}
                      {t.major && <span className="rounded bg-red-600 px-2 py-0.5 text-sm font-bold xl:text-lg">MAJOR</span>}
                      <span className="min-w-0 flex-1 truncate">{t.subject}</span>
                      <span className="text-slate-300">{t.assignee || "Unassigned"}</span>
                      <span className="w-36 whitespace-nowrap text-right tabular-nums text-slate-300">{age(t.ageMinutes)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <div className="space-y-4">
              <Bars title="Open by team" rows={d.teams} />
              <Bars title="Open by agent" rows={d.agents} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Bars({ title, rows }: { title: string; rows: { name: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="rounded-lg border border-slate-700 bg-slate-900 p-4" aria-label={title}>
      <h2 className="mb-3 text-xl font-bold xl:text-2xl">{title}</h2>
      {rows.length === 0 ? <p className="text-slate-300">None.</p> : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.name} className="text-base xl:text-xl">
              <div className="flex justify-between"><span className="truncate">{r.name}</span><span className="font-bold tabular-nums">{r.count}</span></div>
              <div className="mt-1 h-2 rounded bg-slate-700"><div className="h-2 rounded bg-sky-400" style={{ width: `${(r.count / max) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Status = {
  generatedAt: string; appName: string;
  outages: { id: number; title: string; impact: string; state: string; startedAt: string; update: string; updatedAt: string }[];
  major: { id: number; subject: string; note: string; since: string }[];
  known: { id: number; title: string; workaround: string; updatedAt: string }[];
  maintenance: { title: string; message: string; endsAt: string }[];
  systemsDown: { id: number; name: string; since: string }[];
};
const since = (iso: string) => age(Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)));

/** A quieter wall display: only outage alerts, major incidents, known issues and maintenance in progress. */
export function StatusBoardPage() {
  const hideText = window.location.hash.includes("subjects=0");
  const url = "/api/wallboard/status" + (hideText ? "?subjects=0" : "");
  const q = useQuery<Status>({ queryKey: [url], refetchInterval: 20000, retry: false });
  const [clock, setClock] = useState(() => new Date());
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => { const t = setInterval(() => setClock(new Date()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { const f = () => setFull(!!document.fullscreenElement); document.addEventListener("fullscreenchange", f); return () => document.removeEventListener("fullscreenchange", f); }, []);
  const d = q.data;
  const stale = !d || clock.getTime() - Date.parse(d.generatedAt) > 90000 || q.isError;
  const alerts = (d?.outages.length ?? 0) + (d?.major.length ?? 0) + (d?.systemsDown.length ?? 0);
  return (
    <div className="min-h-screen bg-slate-950 p-4 text-white xl:p-8" data-testid="statusboard">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold xl:text-4xl">{d?.appName || "Help desk"} <span className="font-normal text-slate-300">Status board</span></h1>
        <div className="flex items-center gap-4">
          <div className={`rounded px-3 py-1 text-sm font-semibold ${stale ? "bg-red-700" : "bg-slate-800 text-slate-200"}`} role="status">
            {stale ? (d ? `Out of date. Last update ${new Date(d.generatedAt).toLocaleTimeString()}` : q.isError ? "Cannot load data" : "Loading…") : `Updated ${new Date(d!.generatedAt).toLocaleTimeString()}`}
          </div>
          <div className="text-2xl font-bold tabular-nums xl:text-4xl">{clock.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
          <button type="button" className="rounded border border-slate-500 p-2 hover:bg-slate-800" aria-label={full ? "Exit full screen" : "Full screen"} onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>{full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}</button>
          <a className="text-sm underline" href="#/wallboard">Full wallboard</a>
          <a className="text-sm underline" href="#/">Back to help desk</a>
        </div>
      </header>

      {q.isError && !d && <p className="rounded border border-red-500 p-4 text-lg" role="alert">{q.error.message}. Sign in to the help desk as an agent, then reopen this page.</p>}

      {!!d?.maintenance.length && (
        <div className="mb-4 rounded-lg border-2 border-amber-300 bg-amber-600 p-3 text-lg font-bold xl:text-2xl" role="status" data-testid="statusboard-maintenance">
          Maintenance in progress: {d.maintenance.map((m) => `${m.title} until ${new Date(m.endsAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`).join("  |  ")}
        </div>
      )}

      {d && (
        <>
          {alerts === 0 ? (
            <div className="mb-4 rounded-lg border-2 border-emerald-500 bg-emerald-900 p-6 text-2xl font-bold xl:text-5xl" role="status" data-testid="statusboard-clear">All clear. No systems down, outages or major incidents.</div>
          ) : (
            <section className="mb-4 space-y-3" aria-label="Outage alerts" data-testid="statusboard-alerts">
              {d.major.map((m) => (
                <div key={`m${m.id}`} className="rounded-lg border-2 border-red-400 bg-red-700 p-4" role="alert">
                  <div className="text-xl font-bold xl:text-4xl">Major incident #{m.id}{m.subject ? `: ${m.subject}` : ""}</div>
                  {m.note ? <div className="mt-1 text-lg xl:text-2xl">{m.note}</div> : null}
                  <div className="mt-1 text-sm text-red-100 xl:text-lg">Open for {since(m.since)}</div>
                </div>
              ))}
              {d.systemsDown.map((x) => (
                <div key={`s${x.id}`} className="rounded-lg border-2 border-red-400 bg-red-800 p-4" role="alert">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="rounded bg-black/40 px-2 py-0.5 text-sm font-bold uppercase xl:text-xl">System down</span>
                    <span className="text-xl font-bold xl:text-4xl">{x.name}</span>
                  </div>
                  <div className="mt-1 text-sm text-slate-100 xl:text-lg">Not answering for {since(x.since)}</div>
                </div>
              ))}
              {d.outages.map((o) => (
                <div key={`o${o.id}`} className={`rounded-lg border-2 p-4 ${o.impact === "outage" ? "border-red-400 bg-red-800" : "border-amber-300 bg-amber-800"}`} role="alert">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="rounded bg-black/40 px-2 py-0.5 text-sm font-bold uppercase xl:text-xl">{o.impact === "outage" ? "Outage" : "Degraded"}</span>
                    <span className="text-xl font-bold xl:text-4xl">{o.title}</span>
                    <span className="text-sm capitalize text-slate-100 xl:text-xl">{o.state.replace(/_/g, " ")}</span>
                  </div>
                  {o.update ? <div className="mt-1 text-lg xl:text-2xl">{o.update}</div> : null}
                  <div className="mt-1 text-sm text-slate-100 xl:text-lg">Started {since(o.startedAt)} ago. Last update {since(o.updatedAt)} ago.</div>
                </div>
              ))}
            </section>
          )}

          <section className="rounded-lg border border-slate-700 bg-slate-900 p-4" aria-label="Known issues" data-testid="statusboard-known">
            <h2 className="mb-3 text-xl font-bold xl:text-3xl">Known issues</h2>
            {d.known.length === 0 ? <p className="text-lg text-slate-300">No known issues.</p> : (
              <ul className="divide-y divide-slate-700">
                {d.known.map((k) => (
                  <li key={k.id} className="py-2 text-base xl:text-2xl">
                    <div className="font-semibold">{k.title}</div>
                    {k.workaround ? <div className="text-slate-300">Workaround: {k.workaround}</div> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
