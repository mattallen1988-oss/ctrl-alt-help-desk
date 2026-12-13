import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, queryClient } from "@/lib/queryClient";
import { Copy, Trash2, FlaskConical, RefreshCw } from "lucide-react";
import { timeAgo } from "@/components/common";

type Source = { id: number; name: string; kind: string; priority: string; serviceId: number | null; autoResolve: boolean; active: boolean; created: string; lastUsed: string | null; lastAction: { action: string; created: string } | null };
type Entry = { id: number; source: string | null; key: string; action: string; ticketId: number | null; created: string };
type Data = { sources: Source[]; max: number; log: Entry[] };

const KINDS: Record<string, string> = { uptimekuma: "Uptime Kuma", alertmanager: "Prometheus Alertmanager or Grafana", generic: "Any tool that sends JSON (n8n, scripts)" };
const HOW: Record<string, string> = {
  uptimekuma: "In Uptime Kuma, add a notification of type Webhook. Paste the address below, choose Preset - application/json, and turn on Default enabled to cover every monitor.",
  alertmanager: "In Alertmanager, add a receiver with a webhook_configs entry whose url is the address below and send_resolved is true. Grafana alerting accepts the same address as a webhook contact point.",
  generic: "POST JSON such as {\"key\":\"backup\",\"status\":\"firing\",\"subject\":\"Nightly backup failed\",\"description\":\"Exit 2\",\"priority\":\"high\"}. Send status \"resolved\" to close it.",
};
const ACTIONS: Record<string, string> = { created: "Opened a ticket", updated: "Added to open ticket", resolved: "Resolved ticket", noted: "Noted recovery", ignored: "Ignored" };

export function AlertsPanel() {
  const key = ["/api/settings/alert-sources"];
  const { data } = useQuery<Data>({ queryKey: key });
  const { data: services } = useQuery<{ id: number; name: string }[]>({ queryKey: ["/api/tech-services"] });
  const [name, setName] = useState("");
  const [kind, setKind] = useState("uptimekuma");
  const [priority, setPriority] = useState("high");
  const [serviceId, setServiceId] = useState("");
  const [autoResolve, setAutoResolve] = useState(true);
  const [msg, setMsg] = useState("");
  const [secret, setSecret] = useState<{ name: string; kind: string; token: string } | null>(null);
  const [tested, setTested] = useState<Record<number, string>>({});
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const address = (t: string) => `${window.location.origin}/api/alerts/${t}`;

  const create = useMutation({
    mutationFn: () => api("POST", "/api/settings/alert-sources", { name, kind, priority, serviceId: serviceId ? Number(serviceId) : null, autoResolve }) as Promise<{ source: Source; token: string }>,
    onSuccess: (r) => { setSecret({ name: r.source.name, kind: r.source.kind, token: r.token }); setName(""); setMsg(""); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const toggle = useMutation({ mutationFn: (s: Source) => api("PUT", `/api/settings/alert-sources/${s.id}`, { active: !s.active }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/settings/alert-sources/${id}`), onSuccess: refresh });
  const rotate = useMutation({
    mutationFn: (s: Source) => api("POST", `/api/settings/alert-sources/${s.id}/rotate`, {}).then((r: any) => ({ name: s.name, kind: s.kind, token: r.token as string })),
    onSuccess: (s) => setSecret(s),
  });
  const test = useMutation({
    mutationFn: (s: Source) => api("POST", `/api/settings/alert-sources/${s.id}/test`, {}).then((r: any) => [s.id, r] as const),
    onSuccess: ([id, r]) => setTested((t) => ({ ...t, [id]: r.parsed?.length ? `A sample alert would open: "${r.parsed[0].subject}". No ticket was made.` : "The sample could not be read." })),
  });
  const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";

  return (
    <div className="space-y-6 py-4" data-testid="panel-alerts">
      <p className="text-sm text-muted-foreground">
        Let monitoring tools open tickets for you. When a tool reports a problem, the help desk opens one ticket. Repeat alerts for the same problem are added to that ticket instead of opening more. When the tool reports a recovery, the ticket gets a note and can close itself. Each sender gets its own secret address, so you can pause or replace one without touching the rest.
      </p>

      {secret && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10" data-testid="alert-secret">
          <p className="font-medium">Address for {secret.name}</p>
          <p className="text-xs">Copy it now. It is shown once, and anyone who has it can open tickets. {HOW[secret.kind]}</p>
          <div className="flex gap-2">
            <code className="min-w-0 flex-1 truncate rounded border bg-background px-2 py-1.5 font-mono text-xs">{address(secret.token)}</code>
            <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(address(secret.token))}><Copy /> Copy</Button>
            <Button size="sm" variant="ghost" onClick={() => setSecret(null)}>Done</Button>
          </div>
        </div>
      )}

      <div className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold">Add a sender</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="al-name">Name</Label><Input id="al-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Uptime Kuma" data-testid="input-alert-name" /></div>
          <div className="space-y-1.5"><Label htmlFor="al-kind">Tool</Label>
            <select id="al-kind" className={sel} value={kind} onChange={(e) => setKind(e.target.value)} data-testid="select-alert-kind">{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="al-prio">Priority when the tool does not say</Label>
            <select id="al-prio" className={sel} value={priority} onChange={(e) => setPriority(e.target.value)}>{["critical", "high", "normal", "low"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="al-svc">Technical service (optional)</Label>
            <select id="al-svc" className={sel} value={serviceId} onChange={(e) => setServiceId(e.target.value)}><option value="">None</option>{(services ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoResolve} onChange={(e) => setAutoResolve(e.target.checked)} /> Resolve the ticket when the tool reports a recovery</label>
        {msg && <p role="alert" className="text-sm text-destructive">{msg}</p>}
        <Button onClick={() => create.mutate()} disabled={!name.trim() || create.isPending || (data?.sources.length ?? 0) >= (data?.max ?? 20)} data-testid="button-add-alert">Add sender</Button>
      </div>

      <div className="space-y-3">
        {(data?.sources ?? []).map((s) => (
          <div key={s.id} className="space-y-2 rounded-lg border p-3 text-sm" data-testid={`alert-source-${s.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">{s.name} <span className={`ml-1 rounded px-1.5 py-0.5 text-[11px] ${s.active ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}>{s.active ? "On" : "Paused"}</span></p>
                <p className="text-xs text-muted-foreground">{KINDS[s.kind]} | Priority {s.priority} | {s.autoResolve ? "Resolves on recovery" : "Left open on recovery"}{s.serviceId ? ` | ${services?.find((x) => x.id === s.serviceId)?.name ?? "Service"}` : ""}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" className="h-8" onClick={() => test.mutate(s)}><FlaskConical /> Check a sample</Button>
                <Button size="sm" variant="outline" className="h-8" onClick={() => toggle.mutate(s)}>{s.active ? "Pause" : "Turn on"}</Button>
                <Button size="sm" variant="outline" className="h-8" onClick={() => { if (confirm("Make a new address? The old one stops working right away.")) rotate.mutate(s); }}><RefreshCw /> New address</Button>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Delete ${s.name}`} onClick={() => { if (confirm(`Delete ${s.name}?`)) del.mutate(s.id); }}><Trash2 /></Button>
              </div>
            </div>
            {tested[s.id] && <p className="text-xs">{tested[s.id]}</p>}
            <p className="text-xs text-muted-foreground">{s.lastUsed ? `Last heard from ${timeAgo(s.lastUsed)}${s.lastAction ? `: ${ACTIONS[s.lastAction.action] ?? s.lastAction.action}` : ""}` : "Has not sent anything yet."}</p>
          </div>
        ))}
        {!data?.sources.length && <p className="text-sm text-muted-foreground">No senders yet.</p>}
      </div>

      {!!data?.log.length && (
        <div className="space-y-2">
          <h3 className="font-semibold">Recent alerts</h3>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs" data-testid="table-alert-log">
              <thead className="bg-muted text-left"><tr><th className="p-2">When</th><th className="p-2">Sender</th><th className="p-2">Alert</th><th className="p-2">What happened</th><th className="p-2">Ticket</th></tr></thead>
              <tbody>{data.log.map((l) => (
                <tr key={l.id} className="border-t"><td className="p-2">{timeAgo(l.created)}</td><td className="p-2">{l.source ?? "Deleted"}</td><td className="max-w-[12rem] truncate p-2 font-mono">{l.key}</td><td className="p-2">{ACTIONS[l.action] ?? l.action}</td><td className="p-2">{l.ticketId ? `#${l.ticketId}` : ""}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
