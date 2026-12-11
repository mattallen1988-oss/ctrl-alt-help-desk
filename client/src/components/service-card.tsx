import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { api, queryClient } from "@/lib/queryClient";
import { STATUS_CLASS, STATUS_TEXT, type TechService } from "@/pages/tech-services";

type Data = { service: (TechService & { dependsOnNames: string[]; affectsNames: string[] }) | null; suggestions?: { id: number; name: string; criticality: string }[] };
const control = "flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm";

/** The technical service a ticket is about, with owner, what it affects, and any open notice. */
export function ServiceCard({ ticketId }: { ticketId: number }) {
  const key = [`/api/tickets/${ticketId}/service`];
  const { data } = useQuery<Data>({ queryKey: key });
  const { data: all } = useQuery<TechService[]>({ queryKey: ["/api/tech-services"], retry: false });
  const set = useMutation({
    mutationFn: (serviceId: number | null) => api("PUT", `/api/tickets/${ticketId}/service`, { serviceId }) as Promise<Data>,
    onSuccess: (d) => { queryClient.setQueryData(key, d); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); queryClient.invalidateQueries({ queryKey: ["/api/tech-services"] }); },
  });
  // Roles without access to the catalog list still see the service that is set
  const choices = (all ?? []).filter((s) => !s.retired || s.id === data?.service?.id);
  if (!all && !data?.service) return null;
  const s = data?.service;
  return (
    <div className="space-y-2 rounded-lg border bg-card p-3 text-sm" data-testid="card-service">
      <h3 className="font-semibold">Technical service</h3>
      {all ? (
        <select aria-label="Technical service" className={control} value={s?.id ?? ""} disabled={set.isPending} onChange={(e) => set.mutate(e.target.value ? Number(e.target.value) : null)} data-testid="select-ticket-service">
          <option value="">Not set</option>
          {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      ) : null}
      {!s && data?.suggestions?.length ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="service-suggestions">
          <span className="text-muted-foreground">This asset runs:</span>
          {data.suggestions.map((x) => <button key={x.id} type="button" className="rounded border px-1.5 py-0.5 hover-elevate" disabled={set.isPending} onClick={() => set.mutate(x.id)} data-testid={`button-suggest-service-${x.id}`}>{x.name}</button>)}
        </div>
      ) : null}
      {set.isError ? <p role="alert" className="text-xs text-destructive">{(set.error as Error).message.replace(/^\d+:\s*/, "")}</p> : null}
      {s ? (
        <div className="space-y-1 text-xs text-muted-foreground" data-testid="service-info">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">{s.criticality.charAt(0).toUpperCase() + s.criticality.slice(1)}</span>
            {s.cjis ? <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">CJIS</span> : null}
            <span className={`rounded px-1.5 py-0.5 ${STATUS_CLASS[s.status.level]}`}>{STATUS_TEXT[s.status.level]}</span>
          </div>
          {s.owner || s.team ? <p>{[s.owner && `Owner: ${s.owner}`, s.team && `Team: ${s.team}`].filter(Boolean).join(" · ")}</p> : null}
          {s.vendor || s.vendorRep || s.vendorPhone ? (
            <p data-testid="service-vendor">Vendor: {[s.vendor, s.vendorRep].filter(Boolean).join(", ")}{s.vendorPhone ? <> · <a className="text-primary underline" href={`tel:${s.vendorPhone.replace(/[^+\d]/g, "")}`}>{s.vendorPhone}</a></> : null}{s.vendorEmail ? <> · <a className="text-primary underline wrap-anywhere" href={`mailto:${s.vendorEmail}`}>{s.vendorEmail}</a></> : null}</p>
          ) : null}
          {s.recovery ? <p>Recovery target: {s.recovery}</p> : null}
          {s.dependsOnNames.length ? <p>Depends on: {s.dependsOnNames.join(", ")}</p> : null}
          {s.affectsNames.length ? <p>If down, also affects: {s.affectsNames.join(", ")}</p> : null}
          {s.status.direct.concat(s.status.via).map((n) => <p key={n.id}><Link href="/outages" className="text-primary underline">{n.title}</Link></p>)}
        </div>
      ) : null}
    </div>
  );
}
