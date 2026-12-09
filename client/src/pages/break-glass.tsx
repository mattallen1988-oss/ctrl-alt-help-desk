import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader, fmtDate } from "@/components/common";
import { api, queryClient } from "@/lib/queryClient";
import { Download, ShieldAlert, Trash2 } from "lucide-react";

type Use = { auditId: number; userId: number; name: string; at: string; ip: string; mfa: boolean; actions: { at: string; action: string; detail: string }[]; review: { by: string; note: string; at: string } | null };
type Report = {
  days: number; passwordOnlyAdmins: boolean; unreviewed: number;
  accounts: { userId: number; name: string; email: string; active: boolean; mfa: boolean; lastSignIn: string | null; uses: number; warnings: string[] }[];
  uses: Use[]; failed: { at: string; name: string; action: string; detail: string; ip: string }[]; unlisted: { at: string; name: string; ip: string }[];
  candidates: { id: number; name: string; email: string }[];
};
const control = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

export default function BreakGlassPage() {
  const [days, setDays] = useState("90");
  const { data } = useQuery<Report>({ queryKey: ["/api/break-glass?days=" + encodeURIComponent(days)] });
  const [pick, setPick] = useState("");
  const [msg, setMsg] = useState("");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const done = () => { queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/break-glass") }); setMsg(""); };
  const fail = (e: Error) => setMsg(e.message);
  const add = useMutation({ mutationFn: () => api("POST", "/api/break-glass/accounts", { userId: Number(pick) }), onSuccess: () => { done(); setPick(""); }, onError: fail });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/break-glass/accounts/${id}`), onSuccess: done, onError: fail });
  const review = useMutation({ mutationFn: (id: number) => api("POST", `/api/break-glass/uses/${id}/review`, { note: notes[id] ?? "" }), onSuccess: done, onError: fail });

  return (
    <div>
      <PageHeader title="Break-glass access" description="Emergency administrator accounts, every time they are used, and who reviewed it"
        actions={<Button variant="outline" size="sm" asChild><a href={`/api/break-glass.csv?days=${encodeURIComponent(days)}`} data-testid="link-break-glass-csv"><Download /> Download CSV</a></Button>} />
      <div className="max-w-5xl space-y-5 p-4 md:p-6">
        {msg && <p role="alert" className="text-sm text-destructive" data-testid="break-glass-error">{msg}</p>}
        {!!data?.unreviewed && (
          <p className="flex items-center gap-2 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200" data-testid="break-glass-unreviewed">
            <ShieldAlert className="size-4 shrink-0" /> {data.unreviewed} {data.unreviewed === 1 ? "sign-in still needs" : "sign-ins still need"} a review by another administrator.
          </p>
        )}

        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Break-glass accounts</h2>
          <p className="text-sm text-muted-foreground">Local administrator accounts kept for when Microsoft sign-in is down. Each should have two-step sign-in on and a long password stored in your vault.</p>
          {data && !data.accounts.length && <p className="rounded-md border bg-muted p-3 text-sm" data-testid="break-glass-none">No account is marked yet. Add one below so its use is tracked and admins get an alert.</p>}
          {!!data?.accounts.length && (
            <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead><tr className="border-b text-left">{["Account", "Last sign-in", `Uses (${days} days)`, "Check", ""].map((h) => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead><tbody>
              {data.accounts.map((a) => (
                <tr key={a.userId} className="border-b align-top last:border-0" data-testid={`bg-account-${a.userId}`}>
                  <td className="p-2"><div className="font-medium">{a.name}</div><div className="text-xs text-muted-foreground">{a.email}</div></td>
                  <td className="p-2">{a.lastSignIn ? fmtDate(a.lastSignIn) : "Never"}</td>
                  <td className="p-2">{a.uses}</td>
                  <td className="p-2">{a.warnings.length ? <ul className="list-disc pl-4 text-amber-800 dark:text-amber-300">{a.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : <span className="text-emerald-700 dark:text-emerald-400">Ready</span>}</td>
                  <td className="p-2 text-right"><Button size="icon" variant="ghost" aria-label={`Remove ${a.name} from the list`} onClick={() => del.mutate(a.userId)}><Trash2 className="size-4" /></Button></td>
                </tr>
              ))}
            </tbody></table></div>
          )}
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setMsg(""); add.mutate(); }}>
            <label className="grid min-w-60 gap-1.5 text-sm font-medium">Mark an administrator
              <select className={control} value={pick} onChange={(e) => setPick(e.target.value)} data-testid="select-break-glass-user">
                <option value="">Choose an administrator</option>
                {(data?.candidates ?? []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.email})</option>)}
              </select>
            </label>
            <Button type="submit" disabled={!pick || add.isPending} data-testid="button-add-break-glass">Add</Button>
          </form>
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Sign-ins and what was done</h2>
            <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" aria-label="Time range" value={days} onChange={(e) => setDays(String([30, 90, 180, 365].includes(Number(e.target.value)) ? Number(e.target.value) : 90))}>
              {[["30", "30 days"], ["90", "90 days"], ["180", "180 days"], ["365", "1 year"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {data && !data.uses.length && <p className="rounded-md border bg-muted p-3 text-sm">No break-glass sign-ins in this period.</p>}
          {data?.uses.map((u) => (
            <div key={u.auditId} className="rounded-md border p-3 text-sm" data-testid={`bg-use-${u.auditId}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><span className="font-medium">{u.name}</span> signed in {fmtDate(u.at)} from {u.ip || "unknown address"} <span className="text-muted-foreground">({u.mfa ? "two-step used" : "no two-step"})</span></div>
                {u.review ? <span className="text-emerald-700 dark:text-emerald-400" data-testid={`bg-reviewed-${u.auditId}`}>Reviewed by {u.review.by}</span> : <span className="font-medium text-amber-700 dark:text-amber-300">Needs review</span>}
              </div>
              {u.actions.length ? <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">{u.actions.map((a, i) => <li key={i}>{fmtDate(a.at)}: {a.action}{a.detail ? ` (${a.detail.slice(0, 120)})` : ""}</li>)}</ul> : <p className="mt-1 text-xs text-muted-foreground">No actions recorded after this sign-in.</p>}
              {u.review ? (u.review.note && <p className="mt-2 text-xs">Note: {u.review.note}</p>) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Input className="max-w-sm" placeholder="Why it was used (optional)" aria-label="Review note" value={notes[u.auditId] ?? ""} onChange={(e) => setNotes({ ...notes, [u.auditId]: e.target.value })} />
                  <Button size="sm" onClick={() => review.mutate(u.auditId)} data-testid={`button-review-${u.auditId}`}>Mark reviewed</Button>
                </div>
              )}
            </div>
          ))}
        </section>

        {!!data?.failed.length && (
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Failed or blocked attempts</h2>
            <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><tbody>
              {data.failed.slice(0, 50).map((f, i) => <tr key={i} className="border-b last:border-0"><td className="p-2">{fmtDate(f.at)}</td><td className="p-2">{f.name}</td><td className="p-2">{f.detail}</td><td className="p-2">{f.ip}</td></tr>)}
            </tbody></table></div>
          </section>
        )}

        {data?.passwordOnlyAdmins && (
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Other administrators who used a password</h2>
            <p className="text-sm text-muted-foreground">Passwords are limited to administrators, so these sign-ins skipped Microsoft sign-in from accounts that are not marked as break-glass.</p>
            {!data.unlisted.length ? <p className="rounded-md border bg-muted p-3 text-sm">None in this period.</p> : (
              <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><tbody>
                {data.unlisted.slice(0, 50).map((f, i) => <tr key={i} className="border-b last:border-0"><td className="p-2">{fmtDate(f.at)}</td><td className="p-2">{f.name}</td><td className="p-2">{f.ip}</td></tr>)}
              </tbody></table></div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
