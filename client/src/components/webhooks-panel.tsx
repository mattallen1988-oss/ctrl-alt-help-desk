import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, queryClient } from "@/lib/queryClient";
import { Copy, Trash2, Send, RefreshCw } from "lucide-react";
import { timeAgo } from "@/components/common";

type Hook = { id: number; name: string; url: string; events: string[]; active: boolean; created: string; last: { ok: boolean; status: number | null; error: string; at: string } | null };
type Delivery = { id: number; webhookName: string | null; event: string; ticketId: number | null; attempt: number; status: number | null; ok: number; error: string; ms: number; created: string };
type Data = { hooks: Hook[]; events: string[]; max: number; deliveries: Delivery[] };

const LABELS: Record<string, string> = {
  "ticket.created": "Ticket created",
  "ticket.status_changed": "Status changed",
  "ticket.assigned": "Assigned",
  "ticket.priority_changed": "Priority changed",
  "ticket.commented": "Reply or note added",
};

export function WebhooksPanel() {
  const key = ["/api/settings/webhooks"];
  const { data } = useQuery<Data>({ queryKey: key });
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["ticket.created", "ticket.status_changed"]);
  const [msg, setMsg] = useState("");
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [tested, setTested] = useState<Record<number, string>>({});
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const create = useMutation({
    mutationFn: () => api("POST", "/api/settings/webhooks", { name, url, events }) as Promise<{ hook: Hook; secret: string }>,
    onSuccess: (r) => { setSecret({ name: r.hook.name, value: r.secret }); setName(""); setUrl(""); setMsg(""); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const toggle = useMutation({ mutationFn: (h: Hook) => api("PUT", `/api/settings/webhooks/${h.id}`, { active: !h.active }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/settings/webhooks/${id}`), onSuccess: refresh });
  const rotate = useMutation({
    mutationFn: (h: Hook) => api("POST", `/api/settings/webhooks/${h.id}/rotate`, {}).then((r: any) => ({ name: h.name, value: r.secret as string })),
    onSuccess: (s) => setSecret(s),
  });
  const test = useMutation({
    mutationFn: (h: Hook) => api("POST", `/api/settings/webhooks/${h.id}/test`, {}).then((r: any) => [h.id, r] as const),
    onSuccess: ([id, r]) => { setTested((t) => ({ ...t, [id]: r.ok ? `Worked (${r.status}, ${r.ms} ms)` : `Failed: ${r.error}` })); refresh(); },
  });
  const flip = (e: string) => setEvents((v) => (v.includes(e) ? v.filter((x) => x !== e) : [...v, e]));

  return (
    <div className="space-y-6 py-4" data-testid="panel-webhooks">
      <p className="text-sm text-muted-foreground">
        Webhooks let other systems react to tickets. When something happens, the help desk sends a short signed message to a web address you choose. The message holds the ticket number, subject, status, priority, category, team, assignee, tags and a link. It never holds the description, requester email or phone. Tickets flagged CJIS are never sent. If a receiver is down, the help desk tries three times, then stops. Retries are kept in memory, so a restart cancels any waiting retry.
      </p>

      {secret && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10" data-testid="webhook-secret">
          <p className="font-medium">Signing secret for {secret.name}</p>
          <p className="text-xs">Copy it now. It is shown once. Your receiver uses it to check that messages really came from this help desk.</p>
          <div className="flex gap-2">
            <code className="min-w-0 flex-1 truncate rounded border bg-background px-2 py-1.5 font-mono text-xs">{secret.value}</code>
            <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(secret.value)}><Copy /> Copy</Button>
            <Button size="sm" variant="ghost" onClick={() => setSecret(null)}>Done</Button>
          </div>
        </div>
      )}

      <div className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold">Add a webhook</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="wh-name">Name</Label><Input id="wh-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Chat alerts" data-testid="input-webhook-name" /></div>
          <div className="space-y-1.5"><Label htmlFor="wh-url">Web address</Label><Input id="wh-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.org/hooks/helpdesk" data-testid="input-webhook-url" /></div>
        </div>
        <div className="space-y-1.5">
          <Label>Send when</Label>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {(data?.events ?? Object.keys(LABELS)).map((e) => (
              <label key={e} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={events.includes(e)} onChange={() => flip(e)} /> {LABELS[e] ?? e}</label>
            ))}
          </div>
        </div>
        {url.trim().startsWith("http://") && <p className="text-xs text-amber-700 dark:text-amber-300">This address does not use https, so messages travel unencrypted. Use https for anything outside this server.</p>}
        {msg && <p role="alert" className="text-sm text-destructive" data-testid="webhook-error">{msg}</p>}
        <Button onClick={() => create.mutate()} disabled={!name.trim() || !url.trim() || !events.length || create.isPending || (data?.hooks.length ?? 0) >= (data?.max ?? 10)} data-testid="button-add-webhook">Add webhook</Button>
      </div>

      <div className="space-y-3">
        {(data?.hooks ?? []).map((h) => (
          <div key={h.id} className="space-y-2 rounded-lg border p-3 text-sm" data-testid={`webhook-${h.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">{h.name} <span className={`ml-1 rounded px-1.5 py-0.5 text-[11px] ${h.active ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}>{h.active ? "On" : "Paused"}</span></p>
                <p className="truncate font-mono text-xs text-muted-foreground">{h.url}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" className="h-8" onClick={() => test.mutate(h)} disabled={test.isPending} data-testid={`button-test-webhook-${h.id}`}><Send /> Send test</Button>
                <Button size="sm" variant="outline" className="h-8" onClick={() => toggle.mutate(h)}>{h.active ? "Pause" : "Turn on"}</Button>
                <Button size="sm" variant="outline" className="h-8" onClick={() => { if (confirm("Make a new signing secret? The old one stops working right away.")) rotate.mutate(h); }}><RefreshCw /> New secret</Button>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Delete ${h.name}`} onClick={() => { if (confirm(`Delete ${h.name}?`)) del.mutate(h.id); }}><Trash2 /></Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Sends: {h.events.map((e) => LABELS[e] ?? e).join(", ")}</p>
            {tested[h.id] && <p className="text-xs" data-testid={`webhook-test-result-${h.id}`}>{tested[h.id]}</p>}
            {h.last && <p className={`text-xs ${h.last.ok ? "text-muted-foreground" : "text-destructive"}`}>Last delivery {timeAgo(h.last.at)}: {h.last.ok ? `worked (${h.last.status})` : h.last.error}</p>}
          </div>
        ))}
        {!data?.hooks.length && <p className="text-sm text-muted-foreground">No webhooks yet.</p>}
      </div>

      {!!data?.deliveries.length && (
        <div className="space-y-2">
          <h3 className="font-semibold">Recent deliveries</h3>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs" data-testid="table-deliveries">
              <thead className="bg-muted text-left"><tr><th className="p-2">When</th><th className="p-2">Webhook</th><th className="p-2">Event</th><th className="p-2">Ticket</th><th className="p-2">Try</th><th className="p-2">Result</th></tr></thead>
              <tbody>
                {data.deliveries.map((d) => (
                  <tr key={d.id} className="border-t">
                    <td className="p-2">{timeAgo(d.created)}</td><td className="p-2">{d.webhookName ?? "Deleted"}</td><td className="p-2">{d.event}</td><td className="p-2">{d.ticketId ? `#${d.ticketId}` : ""}</td><td className="p-2">{d.attempt}</td>
                    <td className={`p-2 ${d.ok ? "" : "text-destructive"}`}>{d.ok ? `${d.status} in ${d.ms} ms` : d.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
