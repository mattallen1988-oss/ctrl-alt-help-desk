import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader, cap, fmtMinutes } from "@/components/common";

type Period = { created: number; resolved: number; responseSla: number | null; resolutionSla: number | null; avgFirstResponseMin: number | null; avgResolutionHours: number | null; satisfaction: number | null; ratings: number };
type Group = { name: string; created: number; previous: number; resolved: number; open: number; resolutionSla: number | null; avgResolutionHours: number | null };
type Summary = {
  days: number; generatedAt: string; current: Period; previous: Period; highlights: string[];
  backlog: { open: number; unassigned: number; urgent: number; over7: number; over30: number; breached: number; oldest: { id: number; subject: string; priority: string; status: string; assignee: string | null; ageDays: number }[] };
  weeks: { start: string; created: number; resolved: number; resolutionSla: number | null }[];
  teams: Group[]; categories: Group[]; departments: Group[];
  agents: { name: string; open: number; resolved: number; avgResolutionHours: number | null; satisfaction: number | null; ratings: number }[];
};
const p = (n: number | null) => (n === null ? "None yet" : `${n}%`);
const hrs = (n: number | null) => (n === null ? "None yet" : `${n}h`);

function Delta({ now, before, good = "up", unit = "" }: { now: number | null; before: number | null; good?: "up" | "down"; unit?: string }) {
  if (now === null || before === null) return <span className="text-xs text-muted-foreground">No earlier figure</span>;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return <span className="text-xs text-muted-foreground">Same as before</span>;
  const better = good === "up" ? d > 0 : d < 0;
  return <span className={`text-xs ${better ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>{d > 0 ? "Up" : "Down"} {Math.abs(d)}{unit} on the previous period</span>;
}
function Card({ label, value, children, id }: { label: string; value: string; children?: React.ReactNode; id: string }) {
  return (
    <div className="rounded-md border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums" data-testid={`mgr-${id}`}>{value}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}
function GroupTable({ title, rows, id }: { title: string; rows: Group[]; id: string }) {
  return (
    <div className="rounded-md border p-4" data-testid={`mgr-table-${id}`}>
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {!rows.length ? <p className="text-xs text-muted-foreground">No tickets in this period.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-2 font-medium">Name</th><th className="pr-2 font-medium">New</th><th className="pr-2 font-medium">Before</th><th className="pr-2 font-medium">Done</th><th className="pr-2 font-medium">Open now</th><th className="pr-2 font-medium">On time</th><th className="font-medium">Avg fix</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.name} className="border-t"><td className="max-w-[10rem] truncate py-1 pr-2">{r.name}</td><td className="pr-2 tabular-nums">{r.created}</td><td className="pr-2 tabular-nums text-muted-foreground">{r.previous}</td><td className="pr-2 tabular-nums">{r.resolved}</td><td className="pr-2 tabular-nums">{r.open}</td><td className="pr-2 tabular-nums">{p(r.resolutionSla)}</td><td className="tabular-nums">{hrs(r.avgResolutionHours)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function ManagerPage() {
  const [days, setDays] = useState("30");
  const { data: s, isLoading } = useQuery<Summary>({ queryKey: ["/api/reports/manager", { days }] });
  const c = s?.current, b = s?.previous;
  return (
    <div>
      <PageHeader
        title="Manager dashboard"
        description="Backlog, deadlines, workload and satisfaction compared with the previous period"
        actions={
          <div className="flex gap-2 print:hidden">
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger className="w-[140px]" data-testid="select-mgr-days"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="7">Last 7 days</SelectItem><SelectItem value="30">Last 30 days</SelectItem><SelectItem value="90">Last 90 days</SelectItem></SelectContent>
            </Select>
            <Button variant="outline" onClick={() => window.print()} data-testid="button-print-mgr">Print</Button>
          </div>
        }
      />
      {isLoading || !s || !c || !b ? (
        <div className="grid gap-4 p-4 md:grid-cols-4 md:p-6">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : (
        <div className="space-y-4 p-4 md:p-6">
          <div className="rounded-md border p-4" data-testid="mgr-highlights">
            <h2 className="mb-2 text-sm font-semibold">What stands out</h2>
            <ul className="list-disc space-y-1 pl-5 text-sm">{s.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card id="open" label="Open tickets now" value={String(s.backlog.open)}><span className="text-xs text-muted-foreground">{s.backlog.unassigned} unassigned, {s.backlog.urgent} urgent</span></Card>
            <Card id="late" label="Past deadline now" value={String(s.backlog.breached)}><span className="text-xs text-muted-foreground">{s.backlog.over7} older than 7 days, {s.backlog.over30} older than 30</span></Card>
            <Card id="created" label="Tickets created" value={String(c.created)}><Delta now={c.created} before={b.created} good="down" /></Card>
            <Card id="resolved" label="Tickets resolved" value={String(c.resolved)}><Delta now={c.resolved} before={b.resolved} /></Card>
            <Card id="resolution" label="Resolved on time" value={p(c.resolutionSla)}><Delta now={c.resolutionSla} before={b.resolutionSla} unit=" points" /></Card>
            <Card id="response" label="First response on time" value={p(c.responseSla)}><Delta now={c.responseSla} before={b.responseSla} unit=" points" /></Card>
            <Card id="avgfix" label="Average time to resolve" value={hrs(c.avgResolutionHours)}><Delta now={c.avgResolutionHours} before={b.avgResolutionHours} good="down" unit="h" /></Card>
            <Card id="csat" label="Satisfaction" value={p(c.satisfaction)}><span className="text-xs text-muted-foreground">{c.ratings} rating{c.ratings === 1 ? "" : "s"}{c.avgFirstResponseMin !== null ? `, first reply avg ${fmtMinutes(Math.round(c.avgFirstResponseMin))}` : ""}</span></Card>
          </div>

          <div className="rounded-md border p-4">
            <h2 className="mb-3 text-sm font-semibold">Last 8 weeks: new against resolved</h2>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={s.weeks.map((w) => ({ ...w, label: new Date(w.start + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" }) }))} margin={{ left: -20, right: 8, top: 4 }}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <Tooltip cursor={{ fill: "hsl(var(--muted))" }} contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6, fontSize: 12 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="created" name="New" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="resolved" name="Resolved" fill="hsl(var(--muted-foreground))" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-md border p-4" data-testid="mgr-oldest">
            <h2 className="mb-2 text-sm font-semibold">Oldest open tickets</h2>
            {!s.backlog.oldest.length ? <p className="text-xs text-muted-foreground">Nothing is open.</p> : (
              <ul className="divide-y text-sm">{s.backlog.oldest.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0 truncate"><Link href={`/tickets/${t.id}`} className="text-primary hover:underline">#{t.id}</Link> {t.subject}</span>
                  <span className="text-xs text-muted-foreground">{cap(t.priority)} · {cap(t.status)} · {t.assignee ?? "unassigned"} · {t.ageDays} day{t.ageDays === 1 ? "" : "s"}</span>
                </li>
              ))}</ul>
            )}
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <GroupTable id="teams" title="By support team" rows={s.teams} />
            <GroupTable id="categories" title="By category" rows={s.categories} />
            <GroupTable id="departments" title="By requesting department" rows={s.departments} />
            <div className="rounded-md border p-4" data-testid="mgr-table-agents">
              <h2 className="mb-2 text-sm font-semibold">Workload by agent</h2>
              {!s.agents.length ? <p className="text-xs text-muted-foreground">No assigned tickets yet.</p> : (
                <div className="overflow-x-auto"><table className="w-full text-xs">
                  <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-2 font-medium">Agent</th><th className="pr-2 font-medium">Open now</th><th className="pr-2 font-medium">Resolved</th><th className="pr-2 font-medium">Avg fix</th><th className="font-medium">Satisfaction</th></tr></thead>
                  <tbody>{s.agents.map((a) => <tr key={a.name} className="border-t"><td className="py-1 pr-2">{a.name}</td><td className="pr-2 tabular-nums">{a.open}</td><td className="pr-2 tabular-nums">{a.resolved}</td><td className="pr-2 tabular-nums">{hrs(a.avgResolutionHours)}</td><td className="tabular-nums">{p(a.satisfaction)}{a.ratings ? ` (${a.ratings})` : ""}</td></tr>)}</tbody>
                </table></div>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Generated {new Date(s.generatedAt).toLocaleString()}. Figures cover tickets created or resolved in the last {s.days} days, compared with the {s.days} days before. Merged tickets are not counted.</p>
        </div>
      )}
    </div>
  );
}
