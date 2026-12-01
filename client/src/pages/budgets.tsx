import { Fragment, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download, PiggyBank } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader, cap } from "@/components/common";
import { LevelPill, Meter, usd, type Level } from "@/components/budget-bits";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { saveBlob } from "@/components/ticket-extras";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

type Line = { category: string; planned: number; spent: number; committed: number };
type Row = { department: string; planned: number; overall: number; lines: Line[]; spent: number; committed: number; remaining: number; pct: number; forecast: number; level: Level };
type Data = { fy: number; startMonth: number; start: string; end: string; rows: Row[]; totals: { planned: number; spent: number; committed: number; remaining: number }; departments: string[]; alertEmails?: string; currentFy: number };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const control = "flex h-9 rounded-md border border-input bg-background px-3 text-sm";

function PlanCell({ fy, department, category, value, disabled }: { fy: number; department: string; category: string; value: number; disabled: boolean }) {
  const { toast } = useToast();
  const [v, setV] = useState(""), [on, setOn] = useState(false);
  const save = useMutation({
    mutationFn: () => api("PUT", "/api/budgets", { fy, department, category, dollars: Number(v) || 0 }),
    onSuccess: () => { setOn(false); queryClient.invalidateQueries({ queryKey: [`/api/budgets?fy=${fy}`] }); },
    onError: (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  if (!on) return <button type="button" disabled={disabled} className="rounded px-1 text-right hover:bg-muted disabled:hover:bg-transparent" onClick={() => { setV(value ? String(value / 100) : ""); setOn(true); }} aria-label={`Edit planned amount for ${department} ${category}`}>{value ? usd(value) : disabled ? "-" : "Set"}</button>;
  return <form className="flex items-center justify-end gap-1" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}><Input autoFocus type="number" min="0" step="1" inputMode="decimal" className="h-8 w-28" value={v} onChange={(e) => setV(e.target.value)} aria-label="Planned dollars" /><Button size="sm" disabled={save.isPending}>Save</Button><Button size="sm" type="button" variant="ghost" onClick={() => setOn(false)}>Cancel</Button></form>;
}

export function BudgetsPage() {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  const { toast } = useToast();
  const [fy, setFy] = useState<number | null>(null), [open, setOpen] = useState<string | null>(null), [dept, setDept] = useState(""), [amt, setAmt] = useState("");
  const key = `/api/budgets${fy ? `?fy=${fy}` : ""}`;
  const q = useQuery<Data>({ queryKey: [key] });
  const d = q.data, year = d?.fy ?? fy ?? 0;
  const refresh = () => { queryClient.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith("/api/budgets") }); };
  const add = useMutation({
    mutationFn: () => api("PUT", "/api/budgets", { fy: year, department: dept, category: "all", dollars: Number(amt) }),
    onSuccess: () => { setDept(""); setAmt(""); refresh(); },
    onError: (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  const month = useMutation({ mutationFn: (m: number) => api("PUT", "/api/budgets/settings", { startMonth: m }), onSuccess: () => { setFy(null); refresh(); }, onError: (e: Error) => toast({ title: "That did not work", description: e.message, variant: "destructive" }) });
  const [emails, setEmails] = useState<string | null>(null);
  const saveEmails = useMutation({
    mutationFn: (v: string) => api("PUT", "/api/budgets/settings", { alertEmails: v }),
    onSuccess: () => { setEmails(null); refresh(); toast({ title: "Alert emails saved" }); },
    onError: (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  const download = () => rawFetch(`/api/export/budgets.csv?fy=${year}`).then((r) => saveBlob(r, `budgets-FY${year}.csv`)).catch((e: Error) => toast({ title: "Download failed", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }));
  const free = (d?.departments ?? []).filter((x) => !d?.rows.some((r) => r.department === x && r.planned));
  return (
    <div>
      <PageHeader title="Budgets" description="Plan by department and category, and see what has been spent and committed. Spent is parts, services and labor on tickets. Committed is approved purchases." actions={<Button size="sm" variant="outline" onClick={download} data-testid="button-budget-csv"><Download /> Download CSV</Button>} />
      <div className="space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button size="sm" variant="outline" onClick={() => setFy(year - 1)} disabled={!d} aria-label="Previous fiscal year">Previous</Button>
          <strong className="px-2" data-testid="text-fy">{d ? `FY${d.fy}` : "..."}</strong>
          <Button size="sm" variant="outline" onClick={() => setFy(year + 1)} disabled={!d} aria-label="Next fiscal year">Next</Button>
          {d && d.fy !== d.currentFy ? <Button size="sm" variant="ghost" onClick={() => setFy(null)}>Current year</Button> : null}
          <span className="text-muted-foreground">{d ? `${d.start} to ${d.end}` : ""}</span>
          {isAdmin && d ? <span className="ml-auto flex items-center gap-2"><Label htmlFor="fy-start" className="text-xs text-muted-foreground">Fiscal year starts in</Label><select id="fy-start" className={control} value={d.startMonth} onChange={(e) => month.mutate(Number(e.target.value))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></span> : null}
        </div>
        {d ? <div className="grid gap-3 sm:grid-cols-4" data-testid="budget-totals">
          {[["Planned", d.totals.planned], ["Spent", d.totals.spent], ["Committed", d.totals.committed], ["Remaining", d.totals.remaining]].map(([l, v]) => <div key={l as string} className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">{l}</div><div className={`text-lg font-semibold ${l === "Remaining" && (v as number) < 0 ? "text-red-700 dark:text-red-300" : ""}`}>{usd(v as number)}</div></div>)}
        </div> : null}
        {isAdmin && d ? <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); saveEmails.mutate(emails ?? d.alertEmails ?? ""); }}>
          <div className="grid gap-1"><Label htmlFor="alert-emails" className="text-xs text-muted-foreground">Budget alert emails (blank means all admins)</Label><Input id="alert-emails" className="h-9 w-80 max-w-full" placeholder="finance@example.com, it-lead@example.com" value={emails ?? d.alertEmails ?? ""} onChange={(e) => setEmails(e.target.value)} /></div>
          <Button size="sm" variant="outline" type="submit" disabled={emails === null || saveEmails.isPending}>Save</Button>
          <span className="text-xs text-muted-foreground">Sent at 80 and 100 percent, with Teams. Project owners are included for project budgets.</span>
        </form> : null}
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !d?.rows.length ? <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground"><PiggyBank className="mx-auto mb-2 size-6" />No budgets or costs for FY{year} yet.{isAdmin ? " Add a department budget below." : " An admin can add department budgets."}</div> :
          <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm" data-testid="budget-table">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground"><tr><th className="p-2">Department</th><th className="p-2 text-right">Planned</th><th className="p-2 text-right">Spent</th><th className="p-2 text-right">Committed</th><th className="p-2 text-right">Remaining</th><th className="hidden p-2 text-right md:table-cell">Forecast</th><th className="w-40 p-2">Used</th></tr></thead>
            <tbody>{d.rows.map((r) => <Fragment key={r.department}>
              <tr className="border-t" data-testid={`budget-row-${r.department}`}>
                <td className="p-2"><button type="button" className="flex items-center gap-1 text-left font-medium" onClick={() => setOpen(open === r.department ? null : r.department)} aria-expanded={open === r.department}>{open === r.department ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}{r.department}</button></td>
                <td className="p-2 text-right"><PlanCell fy={year} department={r.department} category="all" value={r.overall || r.planned} disabled={!isAdmin} /></td>
                <td className="p-2 text-right">{usd(r.spent)}</td><td className="p-2 text-right">{usd(r.committed)}</td>
                <td className={`p-2 text-right ${r.planned && r.remaining < 0 ? "font-medium text-red-700 dark:text-red-300" : ""}`}>{r.planned ? usd(r.remaining) : "-"}</td>
                <td className="hidden p-2 text-right md:table-cell">{r.planned ? usd(r.forecast) : "-"}</td>
                <td className="p-2">{r.planned ? <><Meter planned={r.planned} spent={r.spent} committed={r.committed} level={r.level} /><div className="mt-1"><LevelPill level={r.level} /></div></> : <span className="text-xs text-muted-foreground">No budget set</span>}</td>
              </tr>
              {open === r.department ? r.lines.map((l) => <tr key={l.category} className="border-t bg-muted/20 text-xs">
                <td className="p-2 pl-8">{cap(l.category)}</td><td className="p-2 text-right"><PlanCell fy={year} department={r.department} category={l.category} value={l.planned} disabled={!isAdmin} /></td>
                <td className="p-2 text-right">{usd(l.spent)}</td><td className="p-2 text-right">{usd(l.committed)}</td>
                <td className={`p-2 text-right ${l.planned && l.planned - l.spent - l.committed < 0 ? "text-red-700 dark:text-red-300" : ""}`}>{l.planned ? usd(l.planned - l.spent - l.committed) : "-"}</td><td className="hidden md:table-cell" /><td />
              </tr>) : null}
            </Fragment>)}</tbody>
          </table></div>}
        {d && d.rows.length ? <p className="text-xs text-muted-foreground">The forecast projects the current pace to the end of the fiscal year and appears after two weeks of data. The overall figure is the department total; if you leave it blank, the category plans are added up. Approving a purchase that would go over a plan shows a warning but is never blocked.</p> : null}
        {isAdmin && d ? <form className="flex flex-wrap items-end gap-2 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <div className="space-y-1.5"><Label htmlFor="b-dept">Department</Label><select id="b-dept" className={`${control} w-56`} value={dept} onChange={(e) => setDept(e.target.value)} data-testid="select-budget-dept"><option value="">Choose a department</option>{free.map((x) => <option key={x}>{x}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="b-amt">Budget for FY{year} (dollars)</Label><Input id="b-amt" type="number" min="1" step="1" inputMode="decimal" className="w-40" value={amt} onChange={(e) => setAmt(e.target.value)} data-testid="input-budget-amount" /></div>
          <Button size="sm" disabled={!dept || !Number(amt) || add.isPending} data-testid="button-add-budget">Add budget</Button>
        </form> : null}
      </div>
    </div>
  );
}
