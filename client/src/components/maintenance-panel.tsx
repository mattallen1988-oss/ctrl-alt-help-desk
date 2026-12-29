import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { ClientPicker } from "@/components/client-links";
import { useClients } from "@/lib/client-link";

type W = { id: number; title: string; message: string; startsAt: string; endsAt: string; pauseSla: boolean; showBanner: boolean; cancelled: boolean; createdBy: string; client?: string; state: "active" | "upcoming" | "past" | "cancelled" };
const fmt = (s: string) => new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
// datetime-local works in the browser's own time zone
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const blank = () => { const s = new Date(); s.setHours(s.getHours() + 1, 0, 0, 0); return { title: "", message: "", startsAt: local(s), endsAt: local(new Date(s.getTime() + 2 * 3600000)), pauseSla: true, showBanner: true }; };
const refresh = () => { queryClient.invalidateQueries({ queryKey: ["/api/maintenance"] }); queryClient.invalidateQueries({ queryKey: ["/api/public/maintenance"] }); };

export function MaintenancePanel() {
  const { toast } = useToast();
  const isAdmin = useAuth().user?.role === "admin";
  const q = useQuery<W[]>({ queryKey: ["/api/maintenance"] });
  const clients = useClients(), [client, setClient] = useState<string | null>(null);
  const [f, setF] = useState(blank());
  const [err, setErr] = useState("");
  const add = useMutation({
    mutationFn: () => api("POST", "/api/maintenance", { ...f, ...(clients.length ? { client: client ?? undefined } : {}), startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt).toISOString() }),
    onSuccess: () => { refresh(); setF(blank()); setClient(null); setErr(""); toast({ title: "Maintenance window saved" }); },
    onError: (e: Error) => setErr(e.message.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, "")),
  });
  const cancel = useMutation({
    mutationFn: (id: number) => api("DELETE", `/api/maintenance/${id}`),
    onSuccess: () => { refresh(); toast({ title: "Maintenance window cancelled" }); },
    onError: (e: Error) => toast({ title: e.message, variant: "destructive" }),
  });
  const up = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setErr(""); };
  const list = q.data ?? [];

  return (
    <section className="space-y-5 py-4" data-testid="maintenance-panel">
      <div>
        <h2 className="font-semibold">Maintenance windows</h2>
        <p className="text-sm text-muted-foreground">Plan downtime ahead of time. A notice shows on the request portal and in the help desk. If you choose to pause SLA, warnings and breach alerts stop during the window, and when it ends the response and resolution targets of open tickets are pushed out by the working time it covered.</p>
      </div>
      {isAdmin ? <div className="space-y-3 rounded-md border p-4">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block space-y-1 text-sm md:col-span-2"><span className="font-medium">Title</span><Input value={f.title} onChange={(e) => up({ title: e.target.value })} placeholder="Core switch upgrade" data-testid="input-maint-title" /></label>
          <label className="block space-y-1 text-sm"><span className="font-medium">Starts</span><Input type="datetime-local" value={f.startsAt} onChange={(e) => up({ startsAt: e.target.value })} data-testid="input-maint-start" /></label>
          <label className="block space-y-1 text-sm"><span className="font-medium">Ends</span><Input type="datetime-local" value={f.endsAt} onChange={(e) => up({ endsAt: e.target.value })} data-testid="input-maint-end" /></label>
          <label className="block space-y-1 text-sm md:col-span-2"><span className="font-medium">Message for staff (optional)</span><Input value={f.message} onChange={(e) => up({ message: e.target.value })} placeholder="Network access may drop for a few minutes." maxLength={500} /></label>
        </div>
        <ClientPicker clients={clients} value={client} onChange={setClient} testid="select-maint-client" />
        <div className="flex flex-wrap gap-6">
          <label className="flex items-center gap-2 text-sm"><Switch checked={f.showBanner} onCheckedChange={(x) => up({ showBanner: x })} />Show a notice to staff</label>
          <label className="flex items-center gap-2 text-sm"><Switch checked={f.pauseSla} onCheckedChange={(x) => up({ pauseSla: x })} data-testid="switch-maint-sla" />Pause SLA alerts and extend targets</label>
        </div>
        {err && <p className="text-sm text-destructive" role="alert">{err}</p>}
        <Button size="sm" onClick={() => add.mutate()} disabled={add.isPending || (clients.length > 0 && client === null)} data-testid="button-maint-add">{add.isPending ? "Saving…" : "Add window"}</Button>
      </div> : <p className="text-sm text-muted-foreground">Only an admin can add or cancel windows.</p>}
      <div className="space-y-2">
        {q.isLoading && <p className="text-sm">Loading…</p>}
        {!q.isLoading && !list.length && <p className="text-sm text-muted-foreground">No maintenance windows yet.</p>}
        {list.map((w) => (
          <div key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm" data-testid={`maint-${w.id}`}>
            <div>
              <p><strong>{w.title}</strong> <span className="rounded bg-muted px-1.5 py-0.5 text-xs capitalize">{w.state}</span></p>
              <p className="text-muted-foreground">{fmt(w.startsAt)} to {fmt(w.endsAt)}{w.pauseSla ? " · SLA paused" : ""}{w.showBanner ? "" : " · no notice"}{w.client ? ` · ${w.client} only` : ""} · by {w.createdBy}</p>
            </div>
            {isAdmin && (w.state === "upcoming" || w.state === "active") && <Button size="sm" variant="outline" onClick={() => window.confirm(`Cancel "${w.title}"?`) && cancel.mutate(w.id)}>Cancel</Button>}
          </div>
        ))}
      </div>
    </section>
  );
}
