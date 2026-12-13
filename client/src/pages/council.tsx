import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/common";

type NC = { name: string; count: number };
type R = {
  month: string; generated: string;
  tickets: { created: number; resolved: number; stillOpenAtMonthEnd: number; majorIncidents: number; medianResolutionHours: number | null };
  sla: { responseMetPct: number | null; responseTotal: number; resolutionMetPct: number | null; resolutionTotal: number };
  satisfaction: { rated: number; goodPct: number | null };
  topCategories: NC[]; topDepartments: NC[]; byPriority: NC[];
  changes: { total: number; emergency: number; completed: number; failed: number; backedOut: number; withIssues: number };
  problems: { opened: number; resolved: number; knownErrors: number };
};
const pc = (n: number | null) => (n === null ? "No data" : `${n}%`);

function Stat({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-md border p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="text-xl font-semibold">{value}</div></div>;
}
function Table({ title, rows }: { title: string; rows: NC[] }) {
  return (
    <section className="break-inside-avoid"><h3 className="mb-1 text-sm font-semibold">{title}</h3>
      {rows.length ? <table className="w-full text-sm"><tbody>{rows.map((r) => <tr key={r.name} className="border-b"><td className="py-1">{r.name}</td><td className="py-1 text-right tabular-nums">{r.count}</td></tr>)}</tbody></table> : <p className="text-xs text-muted-foreground">No tickets this month.</p>}
    </section>
  );
}

export default function CouncilReportPage() {
  const [month, setMonth] = useState(() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); });
  // Only a plain year-month ever reaches an address
  const safeMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  const q = useQuery<R>({ queryKey: [`/api/reports/council?month=${safeMonth}`] });
  const r = q.data;
  return (
    <div>
      <div className="print:hidden"><PageHeader title="Monthly report" description="Counts and percentages only. No ticket subjects or names. Suitable for council packets and auditors." actions={
        <div className="flex flex-wrap items-center gap-2">
          <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-40" aria-label="Month" data-testid="input-report-month" />
          <Button size="sm" variant="outline" onClick={() => window.print()} data-testid="button-print-report"><Printer /> Print or save as PDF</Button>
          <Button size="sm" variant="outline" asChild><a href={`/api/reports/council.csv?month=${safeMonth}`} data-testid="link-report-csv"><Download /> CSV</a></Button>
        </div>} /></div>
      <div className="space-y-5 p-4 md:p-6" data-testid="council-report">
        {!r ? <p className="text-sm text-muted-foreground">Loading...</p> : <>
          <div><h2 className="text-lg font-semibold">IT help desk report for {new Date(`${r.month}-15T12:00:00`).toLocaleString([], { month: "long", year: "numeric" })}</h2><p className="text-xs text-muted-foreground">Prepared {new Date(r.generated).toLocaleDateString()}</p></div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Requests received" value={r.tickets.created} /><Stat label="Requests resolved" value={r.tickets.resolved} />
            <Stat label="Still open at month end" value={r.tickets.stillOpenAtMonthEnd} /><Stat label="Major incidents" value={r.tickets.majorIncidents} />
            <Stat label="First response on time" value={pc(r.sla.responseMetPct)} /><Stat label="Resolved on time" value={pc(r.sla.resolutionMetPct)} />
            <Stat label="Median hours to resolve" value={r.tickets.medianResolutionHours ?? "No data"} /><Stat label={`Satisfied (${r.satisfaction.rated} rated)`} value={pc(r.satisfaction.goodPct)} />
          </div>
          <div className="grid gap-5 md:grid-cols-3"><Table title="Top categories" rows={r.topCategories} /><Table title="Top departments" rows={r.topDepartments} /><Table title="By priority" rows={r.byPriority} /></div>
          <div className="grid gap-3 md:grid-cols-2">
            <section className="break-inside-avoid rounded-md border p-3 text-sm"><h3 className="mb-1 font-semibold">Changes</h3>{r.changes.total} planned, {r.changes.emergency} emergency, {r.changes.completed} completed, {r.changes.withIssues} with issues, {r.changes.backedOut} backed out, {r.changes.failed} failed.</section>
            <section className="break-inside-avoid rounded-md border p-3 text-sm"><h3 className="mb-1 font-semibold">Problems</h3>{r.problems.opened} opened, {r.problems.resolved} resolved, {r.problems.knownErrors} known errors still open.</section>
          </div>
          <p className="text-xs text-muted-foreground">Asset counts come from Snipe-IT and are not part of this report.</p>
        </>}
      </div>
    </div>
  );
}
