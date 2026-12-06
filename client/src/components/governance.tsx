import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bell, Download, Gavel, Mail, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient, rawFetch } from "@/lib/queryClient";
import { saveBlob } from "@/components/ticket-extras";
import { Link } from "wouter";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");

type CostReport = { rows: { department: string; tickets: number; minutes: number; labor: number; parts: number; purchases: number; total: number; perTicket: number }[]; totals: { tickets: number; total: number; perTicket: number }; laborRateCents: number };
type Sla = { tickets: number; responseMet: number; responseTotal: number; resolutionMet: number; resolutionTotal: number };
type Schedule = { id: number; name: string; report: string; cadence: string; day: number; hour: number; recipients: string[]; active: boolean; lastSent: string | null; lastError: string | null };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const REPORTS: Record<string, string> = { tickets: "Tickets", sla: "SLA", costs: "Costs", manager: "Manager summary", overdue: "Overdue tickets" };
const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`;
const when = (s: Schedule) => `${s.cadence === "weekly" ? `every ${DAYS[s.day] ?? "Monday"}` : `on day ${s.day} of each month`} at ${hourLabel(s.hour)}`;

export function GovernanceReports() {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  const { toast } = useToast();
  const [from, setFrom] = useState(daysAgo(30)), [to, setTo] = useState(today());
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const qs = `?from=${from}&to=${to}`;
  const costs = useQuery<CostReport>({ queryKey: [`/api/reports/costs${qs}`], enabled: ok });
  const sla = useQuery<Sla>({ queryKey: [`/api/reports/sla${qs}`], enabled: ok });
  const sched = useQuery<Schedule[]>({ queryKey: ["/api/report-schedules"] });
  const blank = { name: "", report: "manager", cadence: "weekly", day: 1, hour: 7, recipients: "" };
  const [f, setF] = useState(blank);
  const inv = () => queryClient.invalidateQueries({ queryKey: ["/api/report-schedules"] });
  const fail = (e: Error) => toast({ title: "That did not work", description: clean(e.message), variant: "destructive" });
  const add = useMutation({
    mutationFn: () => api("POST", "/api/report-schedules", { name: f.name, report: f.report, cadence: f.cadence, day: f.day, hour: f.hour, recipients: f.recipients.split(/[\s,;]+/).filter(Boolean) }),
    onSuccess: () => { inv(); setF(blank); toast({ title: "Schedule added" }); }, onError: fail,
  });
  const toggle = useMutation({ mutationFn: (x: Schedule) => api("PUT", `/api/report-schedules/${x.id}`, { name: x.name, report: x.report, cadence: x.cadence, day: x.day, hour: x.hour, recipients: x.recipients, active: !x.active }), onSuccess: inv, onError: fail });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/report-schedules/${id}`), onSuccess: inv, onError: fail });
  const send = useMutation({ mutationFn: (id: number) => api("POST", `/api/report-schedules/${id}/send`), onSuccess: () => { inv(); toast({ title: "Report emailed" }); }, onError: (e: Error) => fail(new Error(clean(e.message) + " (email sending must be turned on)")) });
  const download = (path: string, name: string) => rawFetch(`${path}${qs}`).then((r) => saveBlob(r, name)).catch(fail);
  return (
    <section className="mt-6 space-y-4 rounded-md border p-4" data-testid="governance-reports">
      <div className="flex flex-wrap items-end gap-3">
        <div><h2 className="text-sm font-semibold">Costs, SLA and exports</h2><p className="text-xs text-muted-foreground">Pick a date range, then view or download.</p></div>
        <div className="ml-auto flex flex-wrap items-end gap-2">
          <div className="space-y-1"><Label htmlFor="g-from" className="text-xs">From</Label><Input id="g-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-36" /></div>
          <div className="space-y-1"><Label htmlFor="g-to" className="text-xs">To</Label><Input id="g-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-36" /></div>
          <Button size="sm" variant="outline" disabled={!ok} onClick={() => download("/api/export/tickets.csv", `tickets-${from}-to-${to}.csv`)} data-testid="button-export-tickets"><Download /> Tickets CSV</Button>
          <Button size="sm" variant="outline" disabled={!ok} onClick={() => download("/api/export/costs.csv", `costs-${from}-to-${to}.csv`)}><Download /> Costs CSV</Button>
        </div>
      </div>
      {!ok ? <p className="text-sm text-destructive" role="alert">The start date must be on or before the end date.</p> : null}
      {sla.data ? <div className="grid gap-3 sm:grid-cols-3 text-sm">
        <div className="rounded border p-3"><div className="text-xs text-muted-foreground">Tickets opened</div><div className="text-xl font-semibold">{sla.data.tickets}</div></div>
        <div className="rounded border p-3"><div className="text-xs text-muted-foreground">First response on time</div><div className="text-xl font-semibold">{pct(sla.data.responseMet, sla.data.responseTotal)}</div><div className="text-xs text-muted-foreground">{sla.data.responseMet} of {sla.data.responseTotal}</div></div>
        <div className="rounded border p-3"><div className="text-xs text-muted-foreground">Resolved on time</div><div className="text-xl font-semibold">{pct(sla.data.resolutionMet, sla.data.resolutionTotal)}</div><div className="text-xs text-muted-foreground">{sla.data.resolutionMet} of {sla.data.resolutionTotal}</div></div>
      </div> : null}
      {costs.data ? <div className="overflow-x-auto"><table className="w-full text-sm" data-testid="table-costs"><caption className="mb-1 text-left text-xs text-muted-foreground">Cost by department{costs.data.laborRateCents ? ` (labor at ${usd(costs.data.laborRateCents)} per hour)` : ". Set an hourly labor rate in Settings to include labor"}</caption>
        <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 pr-2">Department</th><th className="pr-2 text-right">Tickets</th><th className="pr-2 text-right">Labor</th><th className="pr-2 text-right">Parts</th><th className="pr-2 text-right">Purchases</th><th className="pr-2 text-right">Total</th><th className="text-right">Per ticket</th></tr></thead>
        <tbody>{costs.data.rows.map((r) => <tr key={r.department} className="border-b"><td className="py-1 pr-2">{r.department}</td><td className="pr-2 text-right tabular-nums">{r.tickets}</td><td className="pr-2 text-right tabular-nums">{usd(r.labor)}</td><td className="pr-2 text-right tabular-nums">{usd(r.parts)}</td><td className="pr-2 text-right tabular-nums">{usd(r.purchases)}</td><td className="pr-2 text-right tabular-nums">{usd(r.total)}</td><td className="text-right tabular-nums">{usd(r.perTicket)}</td></tr>)}
          <tr className="font-semibold"><td className="py-1 pr-2">All</td><td className="pr-2 text-right tabular-nums">{costs.data.totals.tickets}</td><td colSpan={3} /><td className="pr-2 text-right tabular-nums">{usd(costs.data.totals.total)}</td><td className="text-right tabular-nums">{usd(costs.data.totals.perTicket)}</td></tr></tbody></table></div> : null}
      <div className="space-y-2 border-t pt-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Mail className="size-4" /> Scheduled report emails</h3>
        <p className="text-xs text-muted-foreground">Each email has a short summary and a link. The manager summary mirrors the Manager dashboard. Email sending must be turned on.</p>
        {sched.data?.map((s) => <div key={s.id} className="flex flex-wrap items-center gap-2 rounded border p-2 text-sm"><span className="min-w-0 flex-1 wrap-anywhere"><strong>{s.name}</strong> · {REPORTS[s.report] ?? s.report} · {when(s)} · {s.recipients.join(", ")}{s.active ? "" : " · paused"}{s.lastSent ? ` · last sent ${s.lastSent.slice(0, 10)}` : ""}{s.lastError ? <span className="block text-xs text-destructive">Last attempt failed: {s.lastError}</span> : null}</span>{isAdmin ? <><Button size="sm" variant="ghost" onClick={() => toggle.mutate(s)} data-testid={`button-schedule-toggle-${s.id}`}>{s.active ? "Pause" : "Resume"}</Button><Button size="sm" variant="outline" onClick={() => send.mutate(s.id)} disabled={send.isPending}>Send now</Button><Button size="icon" variant="ghost" className="size-8" aria-label="Delete schedule" onClick={() => del.mutate(s.id)}><Trash2 className="size-4" /></Button></> : null}</div>)}
        {isAdmin ? <form className="grid gap-2 sm:grid-cols-[1fr_9rem_7rem_8rem_7rem_1.5fr_auto]" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Input required minLength={2} placeholder="Name" aria-label="Schedule name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-testid="input-schedule-name" />
          <select className={control} aria-label="Report" value={f.report} onChange={(e) => setF({ ...f, report: e.target.value })}><option value="manager">Manager summary</option><option value="overdue">Overdue tickets</option><option value="tickets">Tickets</option><option value="sla">SLA</option><option value="costs">Costs</option></select>
          <select className={control} aria-label="How often" value={f.cadence} onChange={(e) => setF({ ...f, cadence: e.target.value, day: 1 })}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
          <select className={control} aria-label="Day" value={f.day} onChange={(e) => setF({ ...f, day: Number(e.target.value) })} data-testid="select-schedule-day">{f.cadence === "weekly" ? DAYS.map((d, i) => <option key={d} value={i}>{d}</option>) : Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>Day {i + 1}</option>)}</select>
          <select className={control} aria-label="Time" value={f.hour} onChange={(e) => setF({ ...f, hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select>
          <Input required placeholder="Emails, separated by commas" aria-label="Recipients" value={f.recipients} onChange={(e) => setF({ ...f, recipients: e.target.value })} />
          <Button size="sm" disabled={add.isPending}><Plus /> Add</Button>
        </form> : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- settings
type Gov = { laborRateCents: number; retentionDays: number; eligible: number; holds: number };
export function GovernancePanel() {
  const { toast } = useToast();
  const gov = useQuery<Gov>({ queryKey: ["/api/governance"] });
  const holds = useQuery<{ ticketId: number; reason: string; heldBy: string; subject: string | null }[]>({ queryKey: ["/api/holds"] });
  const restore = useQuery<{ pending: boolean; maxMb: number }>({ queryKey: ["/api/restore"] });
  const [rate, setRate] = useState<string | null>(null), [days, setDays] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const fail = (e: Error) => toast({ title: "That did not work", description: clean(e.message), variant: "destructive" });
  const save = useMutation({
    mutationFn: () => api("PUT", "/api/governance", { laborRateCents: Math.round(Number(rate ?? (gov.data!.laborRateCents / 100)) * 100), retentionDays: Number(days ?? gov.data!.retentionDays) }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/governance"] }); setRate(null); setDays(null); toast({ title: "Saved" }); }, onError: fail,
  });
  const purge = useMutation({
    mutationFn: () => api<{ deleted: number }>("POST", "/api/governance/retention/run", { confirm: true }),
    onSuccess: (r) => { queryClient.invalidateQueries({ queryKey: ["/api/governance"] }); queryClient.invalidateQueries({ queryKey: ["/api/tickets"] }); toast({ title: `Deleted ${r.deleted} tickets` }); }, onError: fail,
  });
  const upload = useMutation({
    mutationFn: async (f: File) => { const r = await rawFetch("/api/restore", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f }); return r.json(); },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/restore"] }); toast({ title: "Backup checked and staged", description: "Restart the service to finish the restore." }); }, onError: fail,
  });
  const cancel = useMutation({ mutationFn: () => api("DELETE", "/api/restore"), onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/restore"] }), onError: fail });
  const unhold = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/tickets/${id}/hold`), onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/holds"] }); queryClient.invalidateQueries({ queryKey: ["/api/governance"] }); }, onError: fail });
  const g = gov.data; if (!g) return <p className="py-5 text-sm">{gov.error ? gov.error.message : "Loading..."}</p>;
  const d = Number(days ?? g.retentionDays);
  return (
    <div className="max-w-3xl space-y-6 py-4" data-testid="governance-panel">
      <section className="space-y-3 rounded-md border p-4 text-sm">
        <h2 className="font-semibold">Costs and retention</h2>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="space-y-1.5"><Label htmlFor="g-rate">Labor rate, dollars per hour</Label><Input id="g-rate" inputMode="decimal" value={rate ?? String(g.laborRateCents / 100)} onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ""))} data-testid="input-labor-rate" /><p className="text-xs text-muted-foreground">Used to turn logged minutes into labor cost. 0 leaves labor out.</p></div>
          <div className="space-y-1.5"><Label htmlFor="g-days">Delete resolved tickets after (days)</Label><Input id="g-days" type="number" min={0} max={36500} value={days ?? String(g.retentionDays)} onChange={(e) => setDays(e.target.value)} data-testid="input-retention-days" /><p className="text-xs text-muted-foreground">0 keeps everything. Otherwise at least 30. Tickets on hold or in open projects are never deleted.</p></div>
          <div><Button disabled={(rate === null && days === null) || save.isPending || (d > 0 && d < 30)} data-testid="button-save-governance">Save</Button></div>
        </form>
        {g.retentionDays > 0 ? <div className="rounded border p-3"><p>{g.eligible} resolved ticket{g.eligible === 1 ? "" : "s"} older than {g.retentionDays} days can be deleted. This also runs every night at 2 am. It cannot be undone, so download a backup first.</p>
          <Button className="mt-2" size="sm" variant="outline" disabled={!g.eligible || purge.isPending} onClick={() => confirm(`Permanently delete ${g.eligible} tickets with their comments and attachments?`) && purge.mutate()} data-testid="button-run-retention">Delete them now</Button></div> : null}
      </section>
      <section className="space-y-2 rounded-md border p-4 text-sm">
        <h2 className="flex items-center gap-2 font-semibold"><Gavel className="size-4" /> Legal holds ({holds.data?.length ?? 0})</h2>
        <p className="text-xs text-muted-foreground">Place a hold from a ticket. Held tickets are skipped by retention.</p>
        {holds.data?.map((h) => <div key={h.ticketId} className="flex items-center gap-2 rounded border p-2"><span className="min-w-0 flex-1 wrap-anywhere"><Link href={`/tickets/${h.ticketId}`} className="text-primary hover:underline">#{h.ticketId}</Link> {h.subject} · {h.reason} · {h.heldBy}</span><Button size="sm" variant="outline" onClick={() => unhold.mutate(h.ticketId)}>Release</Button></div>)}
      </section>
      <section className="space-y-3 rounded-md border p-4 text-sm">
        <h2 className="font-semibold">Backup and restore</h2>
        <p className="text-muted-foreground">A backup holds every ticket, attachment, setting and stored secret. Keep it somewhere private.</p>
        <Button size="sm" variant="outline" onClick={() => rawFetch("/api/backup").then((r) => saveBlob(r, `helpdesk-backup-${today()}.tar.gz`)).catch(fail)} data-testid="button-backup"><Download /> Download backup</Button>
        <div className="border-t pt-3">
          <p className="mb-2">Restore replaces all current data with a backup from this app (up to {restore.data?.maxMb ?? 500} MB). It starts only after you restart the service. The old data is kept in a before-restore folder next to it.</p>
          {restore.data?.pending ? <div className="rounded border border-amber-500 p-3"><p>A restore is ready. Restart the service to apply it, or cancel.</p><Button className="mt-2" size="sm" variant="outline" onClick={() => cancel.mutate()}>Cancel restore</Button></div> : <>
            <input ref={file} type="file" accept=".gz,.tgz,application/gzip" className="sr-only" aria-label="Backup file" onChange={(e) => { const f = e.target.files?.[0]; if (f && confirm("Stage this backup? Nothing changes until the service restarts.")) upload.mutate(f); e.target.value = ""; }} />
            <Button size="sm" variant="outline" disabled={upload.isPending} onClick={() => file.current?.click()} data-testid="button-restore">Choose a backup to restore</Button></>}
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- push (per user)
const b64 = (s: string) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(Array.from(r).map((c) => c.charCodeAt(0))); };
type PushPref = { key: string; label: string; help: string; enabled: boolean };
function PushPrefs() {
  const { toast } = useToast();
  const prefs = useQuery<PushPref[]>({ queryKey: ["/api/push/prefs"] });
  const set = useMutation({
    mutationFn: (v: { event: string; enabled: boolean }) => api("PUT", "/api/push/prefs", v),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/push/prefs"] }),
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  if (!prefs.data) return null;
  return (
    <div className="space-y-2 border-t pt-3" data-testid="push-prefs">
      <p className="font-medium">Which alerts do you want?</p>
      {prefs.data.map((p) => (
        <label key={p.key} className="flex items-start gap-3">
          <Switch checked={p.enabled} onCheckedChange={(v) => set.mutate({ event: p.key, enabled: v })} aria-label={p.label} data-testid={`switch-push-${p.key}`} />
          <span><span className="block">{p.label}</span><span className="block text-xs text-muted-foreground">{p.help}</span></span>
        </label>
      ))}
      <p className="text-xs text-muted-foreground">These settings follow you to every device you turned alerts on for.</p>
    </div>
  );
}

export function PushToggle() {
  const { toast } = useToast();
  const supported = typeof navigator !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && window.isSecureContext;
  const status = useQuery<{ devices: number }>({ queryKey: ["/api/push/status"], enabled: supported });
  const [busy, setBusy] = useState(false);
  const on = async () => {
    setBusy(true);
    try {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site in your browser settings");
      const { publicKey } = await api<{ publicKey: string }>("GET", "/api/push/key");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
      await api("POST", "/api/push/subscribe", sub.toJSON());
      queryClient.invalidateQueries({ queryKey: ["/api/push/status"] }); toast({ title: "Alerts are on for this device" });
    } catch (e) { toast({ title: "Could not turn alerts on", description: clean((e as Error).message), variant: "destructive" }); } finally { setBusy(false); }
  };
  const off = async () => {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) { await api("DELETE", "/api/push/subscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      queryClient.invalidateQueries({ queryKey: ["/api/push/status"] });
    } catch (e) { toast({ title: "Could not turn alerts off", description: clean((e as Error).message), variant: "destructive" }); } finally { setBusy(false); }
  };
  return (
    <section className="max-w-xl space-y-2 rounded-md border p-4 text-sm" data-testid="push-toggle">
      <h2 className="flex items-center gap-2 font-semibold"><Bell className="size-4" /> Phone and desktop alerts</h2>
      <p className="text-muted-foreground">Get a notification on this device for the events you pick below. Install the app first: in Chrome or Edge use Install app, on iPhone use Share, then Add to Home Screen.</p>
      {!supported ? <p>This browser or connection cannot receive alerts. They need HTTPS and a browser that supports push.</p> : <label className="flex items-center gap-2"><Switch checked={(status.data?.devices ?? 0) > 0} disabled={busy} onCheckedChange={(v) => (v ? on() : off())} data-testid="switch-push" /> Alerts on this account{status.data ? ` (${status.data.devices} device${status.data.devices === 1 ? "" : "s"})` : ""}</label>}
      {(status.data?.devices ?? 0) > 0 ? <PushPrefs /> : null}
    </section>
  );
}
