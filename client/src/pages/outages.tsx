import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";
import { PageHeader } from "@/components/common";
import { ClientPicker } from "@/components/client-links";
import { useClients } from "@/lib/client-link";

export type OutageUpdate = { id: number; state: string; body: string; createdAt: string; author?: string };
export type OutagePost = { id: number; title: string; impact: "degraded" | "outage"; portal?: boolean; state: string; startedAt: string; resolvedAt: string | null; createdBy?: string; serviceId?: number | null; serviceName?: string | null; client?: string; updates: OutageUpdate[] };
export const STATE_LABEL: Record<string, string> = { investigating: "Investigating", identified: "Cause found", monitoring: "Monitoring", resolved: "Resolved" };
export const when = (s: string) => new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const select = "flex h-9 rounded-md border border-input bg-background px-3 text-sm";

function Post({ p, canDelete }: { p: OutagePost; canDelete: boolean }) {
  const { toast } = useToast();
  const [state, setState] = useState("identified"), [body, setBody] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/outages"] });
  const fail = (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
  const vis = useMutation({ mutationFn: () => api("PATCH", `/api/outages/${p.id}`, { portal: p.portal === false }), onSuccess: refresh, onError: fail });
  const post = useMutation({ mutationFn: () => api("POST", `/api/outages/${p.id}/updates`, { state, body }), onSuccess: () => { setBody(""); refresh(); }, onError: fail });
  const del = useMutation({ mutationFn: () => api("DELETE", `/api/outages/${p.id}`), onSuccess: refresh, onError: fail });
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm" data-testid={`outage-${p.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{p.title}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{p.impact === "outage" ? "Outage" : "Degraded"}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{STATE_LABEL[p.state]}</span>
        {!p.resolvedAt ? <span className={`rounded px-1.5 py-0.5 text-xs ${p.portal === false ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`} data-testid={`badge-outage-portal-${p.id}`}>{p.portal === false ? "Staff only" : "On the portal"}</span> : null}
        {p.client ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{p.client} only</span> : null}
        {p.serviceName ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs" data-testid={`badge-outage-service-${p.id}`}>{p.serviceName}</span> : null}
        <span className="text-xs text-muted-foreground">Started {when(p.startedAt)}{p.createdBy ? ` by ${p.createdBy}` : ""}</span>
        {!p.resolvedAt ? <Button size="sm" variant="outline" className="ml-auto" disabled={vis.isPending} onClick={() => vis.mutate()} data-testid={`button-outage-portal-${p.id}`}>{p.portal === false ? "Show on portal" : "Hide from portal"}</Button> : null}
        {canDelete ? <Button size="sm" variant="ghost" onClick={() => confirm(`Delete "${p.title}" and its updates?`) && del.mutate()} data-testid={`button-delete-outage-${p.id}`}>Delete</Button> : null}
      </div>
      <ul className="space-y-1 border-l pl-3 text-xs">
        {p.updates.map((u) => <li key={u.id}><span className="font-medium">{STATE_LABEL[u.state]}</span> · {when(u.createdAt)}{u.author ? ` · ${u.author}` : ""}<div className="whitespace-pre-wrap text-sm wrap-anywhere">{u.body}</div></li>)}
      </ul>
      {!p.resolvedAt ? (
        <form className="flex flex-wrap items-start gap-2" onSubmit={(e) => { e.preventDefault(); post.mutate(); }}>
          <select className={select} value={state} onChange={(e) => setState(e.target.value)} aria-label="New state" data-testid={`select-outage-state-${p.id}`}>
            {Object.entries(STATE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <Input className="min-w-[14rem] flex-1" value={body} onChange={(e) => setBody(e.target.value)} placeholder="What changed?" aria-label="Update" data-testid={`input-outage-update-${p.id}`} />
          <Button size="sm" disabled={post.isPending || body.trim().length < 3} data-testid={`button-outage-update-${p.id}`}>Post update</Button>
        </form>
      ) : null}
    </div>
  );
}

export default function OutagesPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const q = useQuery<{ open: OutagePost[]; resolved: OutagePost[] }>({ queryKey: ["/api/outages"], refetchInterval: 60000 });
  const [title, setTitle] = useState(""), [impact, setImpact] = useState("degraded"), [body, setBody] = useState(""), [portal, setPortal] = useState(true), [serviceId, setServiceId] = useState("");
  const clients = useClients(), [client, setClient] = useState<string | null>(null);
  const { data: services } = useQuery<{ id: number; name: string; retired: boolean }[]>({ queryKey: ["/api/tech-services"], retry: false });
  const create = useMutation({
    mutationFn: () => api("POST", "/api/outages", { title, impact, body, portal, serviceId: serviceId ? Number(serviceId) : null, ...(clients.length ? { client: client ?? undefined } : {}) }),
    onSuccess: () => { setTitle(""); setBody(""); setServiceId(""); setClient(null); queryClient.invalidateQueries({ queryKey: ["/api/tech-services"] }); queryClient.invalidateQueries({ queryKey: ["/api/outages"] }); toast({ title: "Posted", description: portal ? "It is now on the request portal main page and the public service status page." : "It is saved for staff only. Nothing is shown on the request portal." }); },
    onError: (e: Error) => toast({ title: "Could not post", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  const admin = user?.role === "admin";
  return (
    <div>
      <PageHeader title="Outages" description="Tell staff what is down and keep them updated. Everything here is published on the service status page." />
      <div className="max-w-4xl space-y-4 p-4 md:p-6">
        <form className="space-y-2 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="flex flex-wrap gap-2">
            <Input className="min-w-[14rem] flex-1" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is affected, for example CAD is slow" aria-label="Title" data-testid="input-outage-title" />
            <select className={select} value={impact} onChange={(e) => setImpact(e.target.value)} aria-label="Impact" data-testid="select-outage-impact"><option value="degraded">Degraded</option><option value="outage">Outage</option></select>
          </div>
          {services?.length ? (
            <select className={select + " w-full sm:w-auto"} value={serviceId} onChange={(e) => setServiceId(e.target.value)} aria-label="Technical service affected" data-testid="select-outage-service">
              <option value="">Technical service affected (optional)</option>
              {services.filter((x) => !x.retired).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          ) : null}
          <ClientPicker clients={clients} value={client} onChange={setClient} testid="select-outage-client" />
          <Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What people will notice and what you are doing. Plain words, nothing sensitive." aria-label="Message" data-testid="input-outage-body" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={portal} onChange={(e) => setPortal(e.target.checked)} data-testid="check-outage-portal" /> Show on the request portal main page and the public status page</label>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={create.isPending || (clients.length > 0 && client === null) || title.trim().length < 3 || body.trim().length < 3} data-testid="button-post-outage">Post notice</Button>
            <span className="text-xs text-muted-foreground">When shown, anyone with the address can read it, with no sign-in. Do not include names, ticket details or security information.</span>
          </div>
        </form>
        <h2 className="text-sm font-semibold">Open</h2>
        {!q.data?.open.length ? <p className="text-sm text-muted-foreground">No open notices.</p> : q.data.open.map((p) => <Post key={p.id} p={p} canDelete={admin} />)}
        <h2 className="text-sm font-semibold">Resolved in the last 30 days</h2>
        {!q.data?.resolved.length ? <p className="text-sm text-muted-foreground">Nothing resolved recently.</p> : q.data.resolved.map((p) => <Post key={p.id} p={p} canDelete={admin} />)}
      </div>
    </div>
  );
}
