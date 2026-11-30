import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Pencil, Play, Plus, ShieldCheck, Trash2 } from "lucide-react";
import type { PublicUser } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageHeader, fmtDate, cap } from "@/components/common";
import type { AccessRow } from "@/components/ticket-extras";
import { saveBlob } from "@/components/ticket-extras";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

function useDebounced(v: string, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

// ---------------- Access register ----------------
export function AccessPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery<AccessRow[]>({ queryKey: ["/api/access", { q: dq, status }] });
  const review = useQuery<{ lastRun: string | null; days: number }>({ queryKey: ["/api/access/review"] });
  const run = useMutation({
    mutationFn: () => api<{ opened: number[] }>("POST", "/api/access/review/run"),
    onSuccess: (r) => {
      review.refetch();
      toast({ title: r.opened.length ? `Opened ${r.opened.length} review ticket(s)` : "Nothing to review", description: r.opened.length ? r.opened.map((n) => `#${n}`).join(", ") : "No granted access is on record yet." });
    },
    onError: (e: Error) => toast({ title: "Could not run the review", description: clean(e.message), variant: "destructive" }),
  });
  const today = new Date().toLocaleDateString("en-CA");
  return (
    <div>
      <PageHeader
        title="Access register"
        description="Who has been granted access to which system, from approved permission requests."
        actions={user?.role === "admin" ? <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate()} data-testid="button-run-review"><ShieldCheck /> Run access review now</Button> : null}
      />
      <div className="space-y-4 p-4 md:p-6">
        <p className="text-xs text-muted-foreground">
          {review.data?.days ? `Access reviews open every ${review.data.days} days, one ticket per system for the owner team to confirm.` : "Scheduled access reviews are off. An admin can turn them on in Settings."}
          {review.data?.lastRun ? ` Last review: ${fmtDate(review.data.lastRun)}.` : ""}
        </p>
        <div className="flex flex-wrap gap-2">
          <Input className="h-9 max-w-xs" placeholder="Search person, system or level" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-access-search" />
          <select className={`${control} sm:w-44`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" data-testid="select-access-status">
            <option value="active">Active</option>
            <option value="removed">Removed</option>
            <option value="all">All</option>
          </select>
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{clean(error.message)}</p> : null}
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : !data?.length ? (
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No access on record" body="Access appears here after a permission request is approved and marked as granted." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm" data-testid="table-access">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 font-medium">System</th>
                  <th className="py-2 font-medium">Person</th>
                  <th className="py-2 font-medium">Level</th>
                  <th className="py-2 font-medium">Granted</th>
                  <th className="py-2 font-medium">Ends</th>
                  <th className="py-2 font-medium">Ticket</th>
                </tr>
              </thead>
              <tbody>
                {data.map((a) => (
                  <tr key={a.id} className="border-b align-top">
                    <td className="py-2 pr-2 font-medium wrap-anywhere">{a.item}{a.license_name ? <div className="text-xs font-normal text-muted-foreground">Seat: {a.license_name}</div> : null}</td>
                    <td className="py-2 pr-2 wrap-anywhere">{a.for_user}</td>
                    <td className="py-2 pr-2">{a.access_level}</td>
                    <td className="py-2 pr-2 text-xs">{a.granted ? fmtDate(a.granted) : ""}<div className="text-muted-foreground">{a.grantedByName}</div></td>
                    <td className="py-2 pr-2 text-xs">
                      {a.status === "Removed" ? (
                        <span>Removed {a.removed ? fmtDate(a.removed) : ""}</span>
                      ) : a.remove_on ? (
                        <span className={a.remove_on <= today ? "font-semibold text-red-700 dark:text-red-400" : ""}>{a.remove_on}{a.remove_on <= today ? " (due)" : ""}</span>
                      ) : (
                        <span className="text-muted-foreground">Ongoing</span>
                      )}
                    </td>
                    <td className="py-2"><Link href={`/tickets/${a.ticket}`} className="text-primary hover:underline">#{a.ticket}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- Recurring tickets ----------------
type Recurring = { id: number; subject: string; description: string; category: string; team: string; priority: string; type: string; assigneeId: number | null; assigneeName: string | null; frequency: string; nextRun: string; active: boolean; lastTicket: number | null; lastRun: string | null };
const FREQ = [
  ["daily", "Every day"],
  ["weekdays", "Every weekday"],
  ["weekly", "Every week"],
  ["monthly", "Every month"],
  ["quarterly", "Every 3 months"],
  ["yearly", "Every year"],
] as const;
const freqLabel = (f: string) => FREQ.find((x) => x[0] === f)?.[1] ?? f;
const blank = () => ({ subject: "", description: "", category: "", team: "", priority: "normal", type: "request", assigneeId: null as number | null, frequency: "monthly", nextRun: new Date(Date.now() + 864e5).toLocaleDateString("en-CA"), active: true });

export function RecurringPage() {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<Recurring[]>({ queryKey: ["/api/recurring"] });
  const { data: settings } = useQuery<{ categories: string[]; supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"] });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [edit, setEdit] = useState<(ReturnType<typeof blank> & { id?: number }) | null>(null);
  const inv = () => queryClient.invalidateQueries({ queryKey: ["/api/recurring"] });
  const save = useMutation({
    mutationFn: () => (edit!.id ? api("PUT", `/api/recurring/${edit!.id}`, edit) : api("POST", "/api/recurring", edit)),
    onSuccess: () => {
      inv();
      setEdit(null);
      toast({ title: "Schedule saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const remove = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/recurring/${id}`), onSuccess: inv });
  const runNow = useMutation({
    mutationFn: (id: number) => api<{ ticket: number }>("POST", `/api/recurring/${id}/run`),
    onSuccess: (r) => {
      inv();
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      toast({ title: `Opened ticket #${r.ticket}` });
    },
    onError: (e: Error) => toast({ title: "Could not open the ticket", description: clean(e.message), variant: "destructive" }),
  });
  const set = (patch: Partial<ReturnType<typeof blank>>) => setEdit((e) => (e ? { ...e, ...patch } : e));

  return (
    <div>
      <PageHeader
        title="Recurring tickets"
        description="Routine work that opens a ticket on a schedule, such as patch reviews, backup tests and radio checks."
        actions={<Button size="sm" onClick={() => setEdit({ ...blank(), category: settings?.categories[0] ?? "" })} data-testid="button-add-recurring"><Plus /> New schedule</Button>}
      />
      <div className="space-y-2 p-4 md:p-6">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : !data?.length ? (
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No schedules yet" body="Add one for work that repeats, like a monthly backup restore test." />
        ) : (
          data.map((r) => (
            <div key={r.id} className={`flex flex-wrap items-center gap-3 rounded-md border p-3 ${r.active ? "" : "opacity-60"}`} data-testid={`row-recurring-${r.id}`}>
              <div className="min-w-0 flex-1">
                <div className="font-medium wrap-anywhere">{r.subject}</div>
                <div className="text-xs text-muted-foreground">
                  {freqLabel(r.frequency)} · next {r.active ? r.nextRun : "paused"} · {r.category}
                  {r.team ? ` · ${r.team}` : ""}
                  {r.assigneeName ? ` · ${r.assigneeName}` : ""} · {cap(r.priority)}
                  {r.lastTicket ? <> · last <Link href={`/tickets/${r.lastTicket}`} className="text-primary hover:underline">#{r.lastTicket}</Link></> : null}
                </div>
              </div>
              <Button size="sm" variant="outline" disabled={runNow.isPending} onClick={() => runNow.mutate(r.id)} data-testid={`button-run-recurring-${r.id}`}><Play /> Run now</Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Edit" onClick={() => setEdit({ id: r.id, subject: r.subject, description: r.description, category: r.category, team: r.team, priority: r.priority, type: r.type, assigneeId: r.assigneeId, frequency: r.frequency, nextRun: r.nextRun, active: r.active })}><Pencil className="size-4" /></Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Delete the schedule "${r.subject}"? Tickets it already opened stay.`) && remove.mutate(r.id)}><Trash2 className="size-4" /></Button>
            </div>
          ))
        )}
      </div>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>{edit?.id ? "Edit schedule" : "New recurring ticket"}</DialogTitle>
            <DialogDescription>Opens a ticket just after midnight on the next run date (server time zone), then moves the date forward.</DialogDescription>
          </DialogHeader>
          {edit ? (
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
              <div className="space-y-1.5"><Label htmlFor="r-subj">Ticket subject</Label><Input id="r-subj" required minLength={3} maxLength={200} value={edit.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="e.g. Monthly backup restore test" data-testid="input-recurring-subject" /></div>
              <div className="space-y-1.5"><Label htmlFor="r-desc">Checklist or details (optional)</Label><Textarea id="r-desc" rows={3} maxLength={5000} value={edit.description} onChange={(e) => set({ description: e.target.value })} /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="r-freq">Repeats</Label><select id="r-freq" className={control} value={edit.frequency} onChange={(e) => set({ frequency: e.target.value })} data-testid="select-recurring-frequency">{FREQ.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="r-next">Next run</Label><Input id="r-next" type="date" required value={edit.nextRun} onChange={(e) => set({ nextRun: e.target.value })} data-testid="input-recurring-next" /></div>
                <div className="space-y-1.5"><Label htmlFor="r-cat">Category</Label><select id="r-cat" className={control} required value={edit.category} onChange={(e) => set({ category: e.target.value })}>{(settings?.categories ?? []).map((c) => <option key={c}>{c}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="r-team">Team</Label><select id="r-team" className={control} value={edit.team} onChange={(e) => set({ team: e.target.value })}><option value="">Default routing</option>{(settings?.supportTeams ?? []).map((t) => <option key={t.name}>{t.name}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="r-as">Assign to</Label><select id="r-as" className={control} value={edit.assigneeId ?? ""} onChange={(e) => set({ assigneeId: e.target.value ? Number(e.target.value) : null })}><option value="">Unassigned</option>{(agents ?? []).filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="r-pri">Priority</Label><select id="r-pri" className={control} value={edit.priority} onChange={(e) => set({ priority: e.target.value })}>{["low", "normal", "high", "critical"].map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></div>
              </div>
              <label className="flex items-center gap-2 text-sm"><Switch checked={edit.active} onCheckedChange={(v) => set({ active: v })} /> Active</label>
              <DialogFooter><Button type="button" variant="outline" onClick={() => setEdit(null)}>Cancel</Button><Button type="submit" disabled={save.isPending} data-testid="button-save-recurring">{save.isPending ? "Saving..." : "Save"}</Button></DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------- Audit log ----------------
type AuditRow = { id: number; createdAt: string; actorName: string; action: string; detail: string; ip: string };
export function AuditPage() {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [days, setDays] = useState("30");
  const dq = useDebounced(q);
  const { data, isLoading } = useQuery<AuditRow[]>({ queryKey: ["/api/audit", { q: dq, days }] });
  const download = () => {
    const qs = new URLSearchParams({ q: dq, days }).toString();
    rawFetch(`/api/audit.csv?${qs}`)
      .then((r) => saveBlob(r, `audit-log-${new Date().toLocaleDateString("en-CA")}.csv`))
      .catch((e: Error) => toast({ title: "Download failed", description: clean(e.message), variant: "destructive" }));
  };
  return (
    <div>
      <PageHeader title="Audit log" description="Sign-ins, setting changes, approvals, access grants and removals, merges and file deletions." actions={<Button size="sm" variant="outline" onClick={download} data-testid="button-audit-csv"><Download /> Download CSV</Button>} />
      <div className="space-y-3 p-4 md:p-6">
        <div className="flex flex-wrap gap-2">
          <Input className="h-9 max-w-xs" placeholder="Search who, action or detail" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-audit-search" />
          <select className={`${control} sm:w-44`} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Time range">
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="365">Last year</option>
            <option value="0">All time</option>
          </select>
        </div>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : !data?.length ? (
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No entries" body="Nothing matches this search." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm" data-testid="table-audit">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 font-medium">When</th><th className="py-2 font-medium">Who</th><th className="py-2 font-medium">Action</th><th className="py-2 font-medium">Detail</th><th className="py-2 font-medium">IP</th></tr></thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id} className="border-b align-top">
                    <td className="whitespace-nowrap py-2 pr-3 text-xs">{fmtDate(r.createdAt)}</td>
                    <td className="py-2 pr-3 wrap-anywhere">{r.actorName}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{r.action}</td>
                    <td className="py-2 pr-3 wrap-anywhere text-xs">{r.detail}</td>
                    <td className="py-2 font-mono text-xs text-muted-foreground">{r.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.length >= 500 ? <p className="mt-2 text-xs text-muted-foreground">Showing the newest 500. Download the CSV for everything.</p> : null}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- Two-step sign-in ----------------
export function MfaCard({ forced }: { forced?: boolean }) {
  const { toast } = useToast();
  const { refresh } = useAuth();
  const status = useQuery<{ enabled: boolean; required: boolean }>({ queryKey: ["/api/account/mfa"] });
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [off, setOff] = useState(false);
  const done = () => {
    status.refetch();
    setSetup(null);
    setOff(false);
    setCode("");
    refresh().catch(() => undefined);
    queryClient.invalidateQueries();
  };
  const start = useMutation({ mutationFn: () => api<{ secret: string; qr: string }>("POST", "/api/account/mfa/setup"), onSuccess: setSetup, onError: (e: Error) => toast({ title: clean(e.message), variant: "destructive" }) });
  const enable = useMutation({ mutationFn: () => api("POST", "/api/account/mfa/enable", { code }), onSuccess: () => { done(); toast({ title: "Two-step sign-in is on" }); }, onError: (e: Error) => toast({ title: "Code did not match", description: clean(e.message), variant: "destructive" }) });
  const disable = useMutation({ mutationFn: () => api("POST", "/api/account/mfa/disable", { code }), onSuccess: () => { done(); toast({ title: "Two-step sign-in is off" }); }, onError: (e: Error) => toast({ title: "Could not turn it off", description: clean(e.message), variant: "destructive" }) });
  if (!status.data) return null;
  return (
    <section className="max-w-md space-y-3" data-testid="card-mfa">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold"><ShieldCheck className="size-4" /> Two-step sign-in</h2>
      {status.data.enabled && !setup ? (
        <>
          <p className="text-sm">On. Password sign-in asks for a code from your authenticator app.</p>
          {off ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); disable.mutate(); }}>
              <Input inputMode="numeric" placeholder="Current code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required />
              <Button type="submit" variant="outline" disabled={disable.isPending}>Turn off</Button>
            </form>
          ) : !status.data.required ? (
            <Button size="sm" variant="outline" onClick={() => setOff(true)}>Turn off</Button>
          ) : (
            <p className="text-xs text-muted-foreground">Required for all agents. If you get a new phone, ask an admin to reset it.</p>
          )}
        </>
      ) : setup ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Open Microsoft Authenticator, Google Authenticator or another authenticator app.</li>
            <li>Add an account and scan this code.</li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <img src={setup.qr} alt="QR code for your authenticator app" className="size-[200px] rounded border bg-white p-1" data-testid="img-mfa-qr" />
          <p className="text-xs text-muted-foreground">Cannot scan? Enter this key: <span className="select-all break-all font-mono" data-testid="text-mfa-secret">{setup.secret}</span></p>
          <div className="flex gap-2">
            <Input inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required data-testid="input-mfa-enable-code" />
            <Button type="submit" disabled={enable.isPending} data-testid="button-mfa-enable">Turn on</Button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-sm">{forced ? "Your admin requires two-step sign-in for agent accounts. Set it up to continue." : "Off. Add a code from your phone on top of your password."}</p>
          <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending} data-testid="button-mfa-setup">Set up two-step sign-in</Button>
        </>
      )}
    </section>
  );
}

export function MfaSetupScreen() {
  const { logout } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md space-y-4 rounded-lg border bg-background p-6" data-testid="screen-mfa-required">
        <h1 className="text-base font-semibold">Set up two-step sign-in</h1>
        <MfaCard forced />
        <Button variant="ghost" size="sm" onClick={logout}>Sign out</Button>
      </div>
    </div>
  );
}
