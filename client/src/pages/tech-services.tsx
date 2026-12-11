import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Network, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageHeader, cap } from "@/components/common";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { Expiries, daysText, LEVEL_CLASS, type Expiry } from "@/components/expiries";
import { AssetPicker, type PickedAsset } from "@/components/snipe-pickers";
import { api, queryClient } from "@/lib/queryClient";

export type Notice = { id: number; title: string; impact: string; service?: string };
export type TechService = {
  id: number; name: string; description: string; category: string; criticality: "critical" | "high" | "normal" | "low"; hours: "24x7" | "business";
  owner: string; team: string; vendor: string; vendorRep: string; vendorPhone: string; vendorEmail: string; vendorAccount: string; recovery: string; cjis: boolean; url: string; runbook: string; retired: boolean;
  dependsOn: number[]; dependents: number[]; openTickets: number;
  status: { level: "ok" | "degraded" | "outage" | "affected"; direct: Notice[]; via: Notice[] };
};
type Form = Omit<TechService, "id" | "dependents" | "openTickets" | "status"> & { id?: number };

const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const CRIT_CLASS: Record<string, string> = { critical: "bg-red-100 text-red-900", high: "bg-amber-100 text-amber-900", normal: "bg-muted", low: "bg-muted text-muted-foreground" };
export const STATUS_TEXT: Record<string, string> = { ok: "No known issues", degraded: "Degraded", outage: "Outage", affected: "Affected by a dependency" };
export const STATUS_CLASS: Record<string, string> = { ok: "bg-emerald-100 text-emerald-900", degraded: "bg-amber-100 text-amber-900", outage: "bg-red-100 text-red-900", affected: "bg-amber-100 text-amber-900" };
const blank = (): Form => ({ name: "", description: "", category: "", criticality: "normal", hours: "business", owner: "", team: "", vendor: "", vendorRep: "", vendorPhone: "", vendorEmail: "", vendorAccount: "", recovery: "", cjis: false, url: "", runbook: "", retired: false, dependsOn: [] });

export function TechServicesPage() {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  const { toast } = useToast();
  const { data, isLoading } = useQuery<TechService[]>({ queryKey: ["/api/tech-services"], refetchInterval: 60000 });
  const { data: settings } = useQuery<{ supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"], enabled: admin });
  const [edit, setEdit] = useState<Form | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const names = useMemo(() => new Map((data ?? []).map((s) => [s.id, s.name])), [data]);
  const inv = () => { queryClient.invalidateQueries({ queryKey: ["/api/tech-services"] }); queryClient.invalidateQueries({ queryKey: ["/api/outages"] }); };
  const save = useMutation({
    mutationFn: (f: Form) => (f.id ? api("PUT", `/api/tech-services/${f.id}`, f) : api("POST", "/api/tech-services", f)),
    onSuccess: () => { inv(); setEdit(null); toast({ title: "Service saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const remove = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/tech-services/${id}`), onSuccess: inv });
  const groups = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (data ?? []).filter((s) => words.every((w) => [s.name, s.description, s.category, s.owner, s.team, s.vendor, s.vendorRep].join(" ").toLowerCase().includes(w)));
    const map = new Map<string, TechService[]>();
    for (const s of hit) { const g = s.retired ? "Retired" : s.category || "Other"; map.set(g, [...(map.get(g) ?? []), s]); }
    return Array.from(map.entries()).sort((a, b) => Number(a[0] === "Retired") - Number(b[0] === "Retired") || a[0].localeCompare(b[0]));
  }, [data, q]);
  const set = (p: Partial<Form>) => setEdit((e) => (e ? { ...e, ...p } : e));
  const others = (edit ? (data ?? []).filter((s) => s.id !== edit.id) : []);
  const bad = new Set(edit?.id ? (data ?? []).find((s) => s.id === edit.id)?.dependents ?? [] : []);

  return (
    <div>
      <PageHeader
        title="Technical services"
        description="The systems IT runs: who owns each one, how critical it is, what it depends on, and whether anything is wrong right now."
        actions={admin ? <Button size="sm" onClick={() => setEdit(blank())} data-testid="button-add-tech-service"><Plus /> New service</Button> : undefined}
      />
      <div className="space-y-4 p-4 md:p-6">
        {data?.length ? <Input aria-label="Search services" className="max-w-sm" placeholder="Search services" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-tech-search" /> : null}
        {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !data?.length ? (
          <EmptyState icon={<Network className="size-6" />} title="No services yet" body={admin ? "Add the systems your team supports, such as email, the network or dispatch." : "An administrator has not added any services yet."} />
        ) : groups.map(([group, items]) => (
          <section key={group} className="space-y-2" data-testid={`tech-group-${group}`}>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</h2>
            {items.map((s) => (
              <div key={s.id} className={`rounded-md border ${s.retired ? "opacity-60" : ""}`} data-testid={`row-tech-${s.id}`}>
                <div className="flex flex-wrap items-center gap-2 p-3">
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id} data-testid={`button-tech-${s.id}`}>
                    <span className="font-medium wrap-anywhere">{s.name}</span>
                    {s.description ? <span className="block text-xs text-muted-foreground wrap-anywhere">{s.description}</span> : null}
                  </button>
                  <span className={`rounded px-1.5 py-0.5 text-xs ${CRIT_CLASS[s.criticality]}`}>{cap(s.criticality)}</span>
                  {s.cjis ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">CJIS</span> : null}
                  {s.openTickets ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs" data-testid={`tech-tickets-${s.id}`}>{s.openTickets} open ticket{s.openTickets === 1 ? "" : "s"}</span> : null}
                  <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_CLASS[s.status.level]}`} data-testid={`tech-status-${s.id}`}>{STATUS_TEXT[s.status.level]}</span>
                  {admin ? <>
                    <Button size="icon" variant="ghost" className="size-8" aria-label="Edit" onClick={() => setEdit(structuredClone({ ...s }))} data-testid={`button-edit-tech-${s.id}`}><Pencil /></Button>
                    <Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Delete "${s.name}"? Tickets keep their history but lose the link.`) && remove.mutate(s.id)}><Trash2 /></Button>
                  </> : null}
                </div>
                {open === s.id ? (
                  <dl className="grid gap-x-6 gap-y-1 border-t p-3 text-sm sm:grid-cols-2" data-testid={`detail-tech-${s.id}`}>
                    <Info k="Owner" v={s.owner} /><Info k="Support team" v={s.team} /><Info k="Vendor" v={s.vendor} /><Info k="Vendor rep" v={s.vendorRep} />
                    {s.vendorPhone ? <div><dt className="text-xs text-muted-foreground">Vendor phone</dt><dd><a className="text-primary underline" href={`tel:${s.vendorPhone.replace(/[^+\d]/g, "")}`}>{s.vendorPhone}</a></dd></div> : null}
                    {s.vendorEmail ? <div><dt className="text-xs text-muted-foreground">Vendor email</dt><dd><a className="text-primary underline wrap-anywhere" href={`mailto:${s.vendorEmail}`}>{s.vendorEmail}</a></dd></div> : null}
                    <Info k="Account or contract number" v={s.vendorAccount} />
                    <Info k="Hours" v={s.hours === "24x7" ? "Around the clock" : "Business hours"} /><Info k="Recovery target" v={s.recovery} />
                    <Info k="Depends on" v={s.dependsOn.map((i) => names.get(i)).filter(Boolean).join(", ")} />
                    <Info k="Affects if down" v={s.dependents.map((i) => names.get(i)).filter(Boolean).join(", ")} />
                    {s.url ? <div><dt className="text-xs text-muted-foreground">Address</dt><dd><a className="text-primary underline wrap-anywhere" href={s.url} target="_blank" rel="noreferrer noopener">{s.url}</a></dd></div> : null}
                    {s.runbook ? <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Runbook and notes</dt><dd className="whitespace-pre-wrap wrap-anywhere">{s.runbook}</dd></div> : null}
                    <div className="sm:col-span-2"><ServiceAssets id={s.id} admin={admin} /></div>
                    <ServiceExpiries id={s.id} />
                    <ServiceDocuments id={s.id} />
                    {s.status.direct.concat(s.status.via).length ? (
                      <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Open notices</dt>
                        <dd>{s.status.direct.map((n) => <Link key={n.id} href="/outages" className="block underline">{n.title} ({n.impact === "outage" ? "outage" : "degraded"})</Link>)}
                          {s.status.via.map((n) => <Link key={`v${n.id}`} href="/outages" className="block underline">{n.title} on {n.service}</Link>)}</dd></div>
                    ) : null}
                  </dl>
                ) : null}
              </div>
            ))}
          </section>
        ))}
        <Expiries admin={admin} services={(data ?? []).filter((s) => !s.retired).map((s) => ({ id: s.id, name: s.name }))} />
      </div>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit service" : "New service"}</DialogTitle><DialogDescription>Only the name is required. Add the rest as you learn it.</DialogDescription></DialogHeader>
          {edit ? (
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
              <div className="space-y-1.5"><Label htmlFor="ts-name">Name</Label><Input id="ts-name" required minLength={2} maxLength={80} value={edit.name} onChange={(e) => set({ name: e.target.value })} data-testid="input-tech-name" /></div>
              <div className="space-y-1.5"><Label htmlFor="ts-desc">What it does (optional)</Label><Input id="ts-desc" maxLength={400} value={edit.description} onChange={(e) => set({ description: e.target.value })} /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ts-cat">Group (optional)</Label><Input id="ts-cat" list="ts-cats" maxLength={40} placeholder="Public safety" value={edit.category} onChange={(e) => set({ category: e.target.value })} /><datalist id="ts-cats">{Array.from(new Set((data ?? []).map((s) => s.category).filter(Boolean))).map((c) => <option key={c} value={c} />)}</datalist></div>
                <div className="space-y-1.5"><Label htmlFor="ts-crit">How critical</Label><select id="ts-crit" className={control} value={edit.criticality} onChange={(e) => set({ criticality: e.target.value as Form["criticality"] })}>{["critical", "high", "normal", "low"].map((c) => <option key={c} value={c}>{cap(c)}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="ts-hours">Hours</Label><select id="ts-hours" className={control} value={edit.hours} onChange={(e) => set({ hours: e.target.value as Form["hours"] })}><option value="24x7">Around the clock</option><option value="business">Business hours</option></select></div>
                <div className="space-y-1.5"><Label htmlFor="ts-rec">Recovery target (optional)</Label><Input id="ts-rec" maxLength={60} placeholder="Back within 4 hours" value={edit.recovery} onChange={(e) => set({ recovery: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-owner">Owner (optional)</Label><Input id="ts-owner" maxLength={80} value={edit.owner} onChange={(e) => set({ owner: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-team">Support team (optional)</Label><select id="ts-team" className={control} value={edit.team} onChange={(e) => set({ team: e.target.value })}><option value="">None</option>{(settings?.supportTeams ?? []).map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="ts-vendor">Vendor (optional)</Label><Input id="ts-vendor" maxLength={80} value={edit.vendor} onChange={(e) => set({ vendor: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-rep">Vendor rep (optional)</Label><Input id="ts-rep" maxLength={80} value={edit.vendorRep} onChange={(e) => set({ vendorRep: e.target.value })} data-testid="input-tech-rep" /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-vphone">Vendor phone (optional)</Label><Input id="ts-vphone" type="tel" maxLength={40} value={edit.vendorPhone} onChange={(e) => set({ vendorPhone: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-vemail">Vendor email (optional)</Label><Input id="ts-vemail" type="email" maxLength={120} value={edit.vendorEmail} onChange={(e) => set({ vendorEmail: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-vacct">Account or contract number (optional)</Label><Input id="ts-vacct" maxLength={80} value={edit.vendorAccount} onChange={(e) => set({ vendorAccount: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ts-url">Address (optional)</Label><Input id="ts-url" maxLength={300} placeholder="https://" value={edit.url} onChange={(e) => set({ url: e.target.value })} /></div>
              </div>
              {others.length ? (
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">Depends on (optional)</legend>
                  <div className="grid max-h-40 gap-1 overflow-auto rounded-md border p-2 sm:grid-cols-2">
                    {others.map((o) => (
                      <label key={o.id} className={`flex items-center gap-2 text-sm ${bad.has(o.id) ? "opacity-50" : ""}`}>
                        <input type="checkbox" className="size-4" disabled={bad.has(o.id)} checked={edit.dependsOn.includes(o.id)} onChange={(e) => set({ dependsOn: e.target.checked ? [...edit.dependsOn, o.id] : edit.dependsOn.filter((x) => x !== o.id) })} data-testid={`check-dep-${o.id}`} /> {o.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              <div className="space-y-1.5"><Label htmlFor="ts-run">Runbook and notes (optional)</Label><Textarea id="ts-run" rows={4} maxLength={2000} placeholder="Where the runbook lives, restart order, vendor support number. No passwords." value={edit.runbook} onChange={(e) => set({ runbook: e.target.value })} /></div>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm"><Switch checked={edit.cjis} onCheckedChange={(v) => set({ cjis: v })} /> Handles CJIS data</label>
                <label className="flex items-center gap-2 text-sm"><Switch checked={edit.retired} onCheckedChange={(v) => set({ retired: v })} /> Retired</label>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
                <Button type="submit" disabled={save.isPending} data-testid="button-save-tech-service">{save.isPending ? "Saving..." : "Save service"}</Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Info({ k, v }: { k: string; v: string }) {
  if (!v) return null;
  return <div><dt className="text-xs text-muted-foreground">{k}</dt><dd className="wrap-anywhere">{v}</dd></div>;
}

type LinkedAsset = { assetId: number; assetTag: string; name: string; model: string; status: string; assignedTo: string; location: string; url: string };

/** Snipe-IT assets that run one service. Details come live from Snipe-IT when it is reachable. */
function ServiceAssets({ id, admin }: { id: number; admin: boolean }) {
  const { toast } = useToast();
  const key = [`/api/tech-services/${id}/assets`];
  const { data } = useQuery<{ configured: boolean; live: boolean; assets: LinkedAsset[] }>({ queryKey: key });
  const [pick, setPick] = useState<PickedAsset>(null);
  const refresh = () => { queryClient.invalidateQueries({ queryKey: key }); queryClient.invalidateQueries({ queryKey: ["/api/tech-services"] }); };
  const add = useMutation({
    mutationFn: (assetId: number) => api("POST", `/api/tech-services/${id}/assets`, { assetId }),
    onSuccess: () => { setPick(null); refresh(); },
    onError: (e: Error) => toast({ title: "Could not link asset", description: clean(e.message), variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: (assetId: number) => api("DELETE", `/api/tech-services/${id}/assets/${assetId}`), onSuccess: refresh });
  if (!data) return null;
  if (!data.assets.length && !admin) return null;
  return (
    <div className="space-y-1.5" data-testid={`assets-tech-${id}`}>
      <dt className="text-xs text-muted-foreground">Snipe-IT assets</dt>
      {data.assets.length ? (
        <ul className="space-y-1">
          {data.assets.map((a) => (
            <li key={a.assetId} className="flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-xs" data-testid={`linked-asset-${a.assetId}`}>
              <span className="font-mono font-medium">{a.assetTag}</span>
              <span className="min-w-0 flex-1 truncate">{a.name}{a.location ? ` · ${a.location}` : ""}{a.assignedTo ? ` · ${a.assignedTo}` : ""}</span>
              {a.status ? <span className="rounded bg-muted px-1.5 py-0.5">{a.status}</span> : null}
              {a.url ? <a href={a.url} target="_blank" rel="noreferrer noopener" className="text-primary underline">Snipe-IT</a> : null}
              {admin ? <Button size="icon" variant="ghost" className="size-6" aria-label={`Unlink ${a.assetTag}`} onClick={() => del.mutate(a.assetId)} data-testid={`button-unlink-${a.assetId}`}><Trash2 /></Button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No assets linked yet.</p>}
      {data.assets.length && data.configured && !data.live ? <p className="text-xs text-muted-foreground">Snipe-IT could not be reached, so status shows as last saved.</p> : null}
      {admin ? (data.configured ? (
        <div className="space-y-1">
          <AssetPicker value={pick} onChange={(a) => { if (a) add.mutate(a.assetId); else setPick(null); }} />
        </div>
      ) : <p className="text-xs text-muted-foreground">Set up Snipe-IT in Settings to link assets.</p>) : null}
    </div>
  );
}

/** Domains and certificates that belong to one service. */
function ServiceExpiries({ id }: { id: number }) {
  const { data } = useQuery<Expiry[]>({ queryKey: ["/api/tech-expiries"] });
  const mine = (data ?? []).filter((e) => e.serviceId === id);
  if (!mine.length) return null;
  return (
    <div className="sm:col-span-2" data-testid={`expiries-tech-${id}`}>
      <dt className="text-xs text-muted-foreground">Domains and certificates</dt>
      <dd className="space-y-1">{mine.map((e) => <div key={e.id} className="flex flex-wrap items-center gap-2 text-xs"><span className="font-medium">{e.name}</span><span className={`rounded px-1.5 py-0.5 ${LEVEL_CLASS[e.level]}`}>{daysText(e)}</span></div>)}</dd>
    </div>
  );
}

function ServiceDocuments({ id }: { id: number }) {
  const { data } = useQuery<{ id: number; title: string; typeName: string }[]>({ queryKey: ["/api/documents", { service: id }] });
  if (!data?.length) return null;
  return (
    <div className="mt-3" data-testid={`service-docs-${id}`}>
      <h4 className="text-sm font-medium">Documents</h4>
      <ul className="mt-1 space-y-1 text-sm">
        {data.map((d) => <li key={d.id}><a className="text-primary underline" href={`#/documents/${d.id}`}>{d.title}</a> <span className="text-xs text-muted-foreground">{d.typeName}</span></li>)}
      </ul>
    </div>
  );
}
