import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarClock, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

export type Expiry = { id: number; kind: "domain" | "certificate"; name: string; expires: string; daysLeft: number | null; level: "ok" | "soon" | "urgent" | "expired" | "unknown"; serviceId: number | null; serviceName: string; auto: boolean; lastChecked: string; lastError: string };
type Form = { id?: number; kind: "domain" | "certificate"; name: string; expires: string; serviceId: number | null; auto: boolean };

const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const clean = (m: string) => m.replace(/^\d+:\s*/, "");
export const LEVEL_CLASS: Record<string, string> = { ok: "bg-emerald-100 text-emerald-900", soon: "bg-amber-100 text-amber-900", urgent: "bg-red-100 text-red-900", expired: "bg-red-200 text-red-950", unknown: "bg-muted text-muted-foreground" };
export const daysText = (e: Pick<Expiry, "daysLeft" | "level">) => (e.daysLeft === null ? "Date unknown" : e.daysLeft < 0 ? `Expired ${-e.daysLeft} day${e.daysLeft === -1 ? "" : "s"} ago` : e.daysLeft === 0 ? "Expires today" : `${e.daysLeft} day${e.daysLeft === 1 ? "" : "s"} left`);

/** Domains and certificates, soonest first. Administrators add and edit; everyone with access can read. */
export function Expiries({ admin, services }: { admin: boolean; services: { id: number; name: string }[] }) {
  const { toast } = useToast();
  const key = ["/api/tech-expiries"];
  const { data } = useQuery<Expiry[]>({ queryKey: key, refetchInterval: 120000 });
  const [edit, setEdit] = useState<Form | null>(null);
  const inv = () => queryClient.invalidateQueries({ queryKey: key });
  const save = useMutation({
    mutationFn: (f: Form) => (f.id ? api("PUT", `/api/tech-expiries/${f.id}`, f) : api("POST", "/api/tech-expiries", f)),
    onSuccess: () => { inv(); setEdit(null); toast({ title: "Saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/tech-expiries/${id}`), onSuccess: inv });
  const recheck = useMutation({ mutationFn: (id: number) => api("POST", `/api/tech-expiries/${id}/check`), onSuccess: inv });
  if (!data || (!data.length && !admin)) return null;
  const set = (p: Partial<Form>) => setEdit((e) => (e ? { ...e, ...p } : e));
  return (
    <section className="space-y-2" data-testid="section-expiries">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Domains and certificates</h2>
        {admin ? <Button size="sm" variant="outline" onClick={() => setEdit({ kind: "certificate", name: "", expires: "", serviceId: null, auto: true })} data-testid="button-add-expiry"><Plus /> Track one</Button> : null}
      </div>
      {!data.length ? <p className="text-sm text-muted-foreground">Nothing tracked yet. Add a domain name or a website certificate and the help desk warns you before it expires.</p> : null}
      {data.map((e) => (
        <div key={e.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm" data-testid={`row-expiry-${e.id}`}>
          <CalendarClock className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <span className="font-medium wrap-anywhere">{e.name}</span>
            <span className="block text-xs text-muted-foreground">
              {e.kind === "domain" ? "Domain" : "Certificate"}{e.expires ? ` · ends ${e.expires}` : ""}{e.serviceName ? ` · ${e.serviceName}` : ""}{e.auto ? " · checked automatically" : ""}
            </span>
            {e.lastError ? <span className="block text-xs text-destructive" data-testid={`expiry-error-${e.id}`}>Last check failed: {e.lastError}</span> : null}
          </div>
          <span className={`rounded px-1.5 py-0.5 text-xs ${LEVEL_CLASS[e.level]}`} data-testid={`expiry-level-${e.id}`}>{daysText(e)}</span>
          {admin ? <>
            {e.auto ? <Button size="icon" variant="ghost" className="size-8" aria-label={`Check ${e.name} now`} disabled={recheck.isPending} onClick={() => recheck.mutate(e.id)}><RefreshCw /></Button> : null}
            <Button size="icon" variant="ghost" className="size-8" aria-label="Edit" onClick={() => setEdit({ id: e.id, kind: e.kind, name: e.name, expires: e.expires, serviceId: e.serviceId, auto: e.auto })}><Pencil /></Button>
            <Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Stop tracking ${e.name}?`) && del.mutate(e.id)}><Trash2 /></Button>
          </> : null}
        </div>
      ))}
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit item" : "Track a domain or certificate"}</DialogTitle><DialogDescription>With automatic checking on, the help desk reads the end date for you. Certificates are read from the server. Domains are read from the public registration record.</DialogDescription></DialogHeader>
          {edit ? (
            <form className="grid gap-3" onSubmit={(ev) => { ev.preventDefault(); save.mutate(edit); }}>
              <div className="space-y-1.5"><Label htmlFor="ex-kind">Type</Label><select id="ex-kind" className={control} value={edit.kind} onChange={(ev) => set({ kind: ev.target.value as Form["kind"] })} data-testid="select-expiry-kind"><option value="certificate">Website certificate</option><option value="domain">Domain name</option></select></div>
              <div className="space-y-1.5"><Label htmlFor="ex-name">{edit.kind === "domain" ? "Domain name" : "Host name, with :port if not 443"}</Label><Input id="ex-name" required maxLength={255} placeholder={edit.kind === "domain" ? "example.org" : "mail.example.org"} value={edit.name} onChange={(ev) => set({ name: ev.target.value })} data-testid="input-expiry-name" /></div>
              <div className="space-y-1.5"><Label htmlFor="ex-svc">Service (optional)</Label><select id="ex-svc" className={control} value={edit.serviceId ?? ""} onChange={(ev) => set({ serviceId: ev.target.value ? Number(ev.target.value) : null })}><option value="">None</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
              <label className="flex items-center gap-2 text-sm"><Switch checked={edit.auto} onCheckedChange={(v) => set({ auto: v })} data-testid="switch-expiry-auto" /> Check automatically</label>
              {!edit.auto ? <div className="space-y-1.5"><Label htmlFor="ex-date">Expiry date</Label><Input id="ex-date" type="date" required value={edit.expires} onChange={(ev) => set({ expires: ev.target.value })} data-testid="input-expiry-date" /></div> : null}
              <DialogFooter><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button type="submit" disabled={save.isPending} data-testid="button-save-expiry">Save</Button></DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
