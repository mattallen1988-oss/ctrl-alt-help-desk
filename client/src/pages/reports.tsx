import { GovernanceReports } from "@/components/governance";
import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader, cap, fmtMinutes } from "@/components/common";

type NameCount = { name: string; count: number };
type Report = {
  days: number;
  created: number;
  resolved: number;
  minutesLogged: number;
  responseSla: { total: number; met: number; avgMinutes: number | null };
  resolutionSla: { total: number; met: number; avgHours: number | null };
  csat: { total: number; good: number };
  byCategory: NameCount[];
  byTeam: NameCount[];
  byPriority: NameCount[];
  bySource: NameCount[];
  byAgent: NameCount[];
  topAssets: { id: number; tag: string; name: string; count: number }[];
  daily: { day: string; count: number }[];
};

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "None yet");

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums" data-testid={`kpi-${label.toLowerCase().replace(/\s+/g, "-")}`}>
        {value}
      </div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function BarList({ title, rows, fmt }: { title: string; rows: NameCount[]; fmt?: (s: string) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="rounded-md border p-4">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="text-xs text-muted-foreground">No data in this period.</p> : null}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.name} className="text-xs">
            <div className="mb-1 flex justify-between gap-2">
              <span className="truncate">{fmt ? fmt(r.name) : r.name}</span>
              <span className="tabular-nums text-muted-foreground">{r.count}</span>
            </div>
            <div className="h-1.5 rounded-full bg-muted">
              <div className="h-1.5 rounded-full bg-primary" style={{ width: `${(r.count / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ReportsPage() {
  const [days, setDays] = useState("30");
  const { data: r, isLoading } = useQuery<Report>({ queryKey: ["/api/reports", { days }] });

  // Fill missing days so the chart reads as a continuous timeline
  const daily = (() => {
    if (!r) return [];
    const map = new Map(r.daily.map((d) => [d.day, d.count]));
    const out: { day: string; label: string; count: number }[] = [];
    const n = Number(days);
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const key = d.toISOString().slice(0, 10);
      out.push({ day: key, label: d.toLocaleDateString([], { month: "short", day: "numeric" }), count: map.get(key) ?? 0 });
    }
    return out;
  })();

  return (
    <div>
      <PageHeader
        title="Reports"
        description="Volume, SLA performance and satisfaction"
        actions={
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger className="w-[140px]" data-testid="select-report-days">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
              <SelectItem value="365">Last 12 months</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {isLoading || !r ? (
        <div className="grid gap-4 p-4 md:grid-cols-4 md:p-6">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : (
        <div className="space-y-4 p-4 md:p-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Tickets created" value={String(r.created)} sub={`${r.resolved} resolved`} />
            <Kpi
              label="First response SLA"
              value={pct(r.responseSla.met, r.responseSla.total)}
              sub={r.responseSla.avgMinutes != null ? `Avg ${fmtMinutes(Math.round(r.responseSla.avgMinutes))} to respond` : undefined}
            />
            <Kpi
              label="Resolution SLA"
              value={pct(r.resolutionSla.met, r.resolutionSla.total)}
              sub={r.resolutionSla.avgHours != null ? `Avg ${r.resolutionSla.avgHours.toFixed(1)}h to resolve` : undefined}
            />
            <Kpi label="Satisfaction" value={pct(r.csat.good, r.csat.total)} sub={`${r.csat.total} rating${r.csat.total === 1 ? "" : "s"} · ${fmtMinutes(r.minutesLogged)} logged`} />
          </div>

          <div className="rounded-md border p-4">
            <h2 className="mb-3 text-sm font-semibold">Tickets created per day</h2>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={daily} margin={{ left: -20, right: 8, top: 4 }}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                  <Tooltip
                    cursor={{ fill: "hsl(var(--muted))" }}
                    contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6, fontSize: 12 }}
                  />
                  <Bar dataKey="count" name="Tickets" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <BarList title="By category" rows={r.byCategory} />
            <BarList title="By support team" rows={r.byTeam} />
            <BarList title="By priority" rows={r.byPriority} fmt={cap} />
            <BarList title="By channel" rows={r.bySource} fmt={cap} />
            <BarList title="Resolved by agent" rows={r.byAgent} />
            <div className="rounded-md border p-4 md:col-span-2 xl:col-span-2">
              <h2 className="mb-3 text-sm font-semibold">Problem devices (most tickets)</h2>
              {r.topAssets.length === 0 ? (
                <p className="text-xs text-muted-foreground">No tickets linked to Snipe-IT assets yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {r.topAssets.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
                      <span className="min-w-0 truncate">
                        <span className="font-mono">{a.tag}</span> <span className="text-muted-foreground">{a.name}</span>
                      </span>
                      <span className="text-xs tabular-nums">{a.count} tickets</span>
                    </li>
                  ))}
                </ul>
              )}
              <Link href="/assets" className="mt-2 inline-block text-xs text-primary">
                Look up an asset
              </Link>
            </div>
          </div>
        </div>
      )}
      <div className="px-4 pb-6 md:px-6"><GovernanceReports /></div>
    </div>
  );
}
