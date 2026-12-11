import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import type { SnipeAsset, TicketWithAssignee } from "@shared/schema";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, PageHeader, StatusPill, timeAgo } from "@/components/common";
import { ExternalLink, HardDrive, Search, Unplug } from "lucide-react";
import { cn } from "@/lib/utils";

type Row = SnipeAsset & { tickets: { open: number; total: number } };

export default function AssetsPage() {
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data: status } = useQuery<{ configured: boolean; ok?: boolean; totalAssets?: number; message?: string }>({
    queryKey: ["/api/snipeit/status"],
  });
  const { data: rows, isFetching, error } = useQuery<Row[]>({ queryKey: ["/api/snipeit/assets", { q: dq }], enabled: dq.length >= 2 });
  const { data: detail, isLoading: dLoading } = useQuery<{ asset: SnipeAsset; tickets: TicketWithAssignee[]; services?: { id: number; name: string; criticality: string; retired: boolean }[] }>({
    queryKey: ["/api/snipeit/assets", sel],
    enabled: sel !== null,
  });

  if (status && !status.configured)
    return (
      <div>
        <PageHeader title="Assets" />
        <EmptyState
          icon={<Unplug className="size-8" />}
          title="Snipe-IT is not connected"
          body="Add your Snipe-IT URL and API token in Settings to search assets and build device repair history."
          action={
            <Link href="/settings" className="text-sm text-primary">
              Open Settings
            </Link>
          }
        />
      </div>
    );

  return (
    <div>
      <PageHeader
        title="Assets"
        description={
          status?.ok
            ? `Live from Snipe-IT · ${status.totalAssets?.toLocaleString()} assets`
            : status?.message
              ? `Snipe-IT error: ${status.message}`
              : "Live from Snipe-IT"
        }
      />
      <div className="grid gap-0 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 p-4 md:p-6">
          <div className="relative mb-4 max-w-md">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Asset tag, serial, model or person" className="pl-8" data-testid="input-asset-page-search" />
          </div>
          {dq.length < 2 ? (
            <EmptyState icon={<HardDrive className="size-8" />} title="Search your Snipe-IT inventory" body="See each device's open tickets and full repair history." />
          ) : error ? (
            <p className="text-sm text-destructive">{(error as Error).message}</p>
          ) : isFetching && !rows ? (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : !rows?.length ? (
            <EmptyState icon={<HardDrive className="size-8" />} title="No assets found" />
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm" data-testid="table-assets">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Tag</th>
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="hidden px-3 py-2 font-medium md:table-cell">Assigned to</th>
                    <th className="hidden px-3 py-2 font-medium sm:table-cell">Status</th>
                    <th className="px-3 py-2 text-right font-medium">Tickets</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => setSel(a.id)}
                      className={cn("cursor-pointer border-b last:border-b-0 hover-elevate", sel === a.id && "bg-accent/50")}
                      data-testid={`row-asset-${a.id}`}
                    >
                      <td className="px-3 py-2 font-mono text-xs">{a.assetTag}</td>
                      <td className="px-3 py-2">{a.model || a.name}</td>
                      <td className="hidden px-3 py-2 text-xs md:table-cell">{a.assignedTo || <span className="text-muted-foreground">Nobody</span>}</td>
                      <td className="hidden px-3 py-2 text-xs sm:table-cell">{a.status}</td>
                      <td className="px-3 py-2 text-right text-xs tabular-nums">
                        {a.tickets.open > 0 ? <span className="font-medium text-amber-700 dark:text-amber-400">{a.tickets.open} open</span> : null}
                        <span className="ml-2 text-muted-foreground">{a.tickets.total} total</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <aside className="border-t p-4 md:p-6 lg:border-l lg:border-t-0">
          {sel === null ? (
            <p className="text-sm text-muted-foreground">Pick an asset to see its ticket history.</p>
          ) : dLoading || !detail ? (
            <Skeleton className="h-48" />
          ) : (
            <div className="space-y-4" data-testid="panel-asset-detail">
              <div>
                <div className="font-mono text-base font-semibold">{detail.asset.assetTag}</div>
                <div className="text-sm text-muted-foreground">{detail.asset.model || detail.asset.name}</div>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">Serial</dt>
                <dd className="font-mono wrap-anywhere">{detail.asset.serial || "None"}</dd>
                <dt className="text-muted-foreground">Category</dt>
                <dd>{detail.asset.category}</dd>
                <dt className="text-muted-foreground">Status</dt>
                <dd>{detail.asset.status}</dd>
                <dt className="text-muted-foreground">Assigned</dt>
                <dd>{detail.asset.assignedTo || "Nobody"}</dd>
                <dt className="text-muted-foreground">Location</dt>
                <dd>{detail.asset.location || "None"}</dd>
              </dl>
              {detail.asset.url ? (
                <a href={detail.asset.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary" data-testid="link-asset-snipeit">
                  Open in Snipe-IT <ExternalLink className="size-3" />
                </a>
              ) : null}
              {detail.services?.length ? (
                <div className="space-y-1 border-t pt-3" data-testid="asset-services">
                  <div className="text-xs font-semibold">Technical services using this asset</div>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.services.map((x) => <Link key={x.id} href="/tech-services" className="rounded border px-1.5 py-0.5 text-xs hover-elevate">{x.name} <span className="text-muted-foreground">({x.criticality})</span></Link>)}
                  </div>
                </div>
              ) : null}
              <div className="space-y-1 border-t pt-3">
                <div className="text-xs font-semibold">Ticket history ({detail.tickets.length})</div>
                {detail.tickets.length === 0 ? <p className="text-xs text-muted-foreground">No tickets for this device yet.</p> : null}
                {detail.tickets.map((t) => (
                  <Link key={t.id} href={`/tickets/${t.id}`} className="flex items-center justify-between gap-2 rounded px-1 py-1 text-xs hover-elevate" data-testid={`link-asset-ticket-${t.id}`}>
                    <span className="min-w-0 truncate">
                      <span className="font-mono text-muted-foreground">#{t.id}</span> {t.subject}
                      <span className="ml-1 text-muted-foreground">· {timeAgo(t.createdAt)}</span>
                    </span>
                    <StatusPill status={t.status} />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
