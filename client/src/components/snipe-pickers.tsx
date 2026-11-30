import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SnipeAsset, SnipeUser } from "@shared/schema";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { HardDrive, Search, UserRound, X } from "lucide-react";

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export type PickedAsset = { assetId: number; assetTag: string; assetName: string } | null;

export function AssetPicker({
  value,
  onChange,
  suggestions,
}: {
  value: PickedAsset;
  onChange: (a: PickedAsset) => void;
  suggestions?: SnipeAsset[];
}) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim());
  const { data: results, isFetching, error } = useQuery<(SnipeAsset & { tickets?: { open: number; total: number } })[]>({
    queryKey: ["/api/snipeit/assets", { q: dq }],
    enabled: dq.length >= 2,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2" data-testid="asset-selected">
        <div className="flex min-w-0 items-center gap-2">
          <HardDrive className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-mono text-sm">{value.assetTag}</span>
          <span className="truncate text-sm text-muted-foreground">{value.assetName}</span>
        </div>
        <Button variant="ghost" size="icon" onClick={() => onChange(null)} aria-label="Remove asset" data-testid="button-clear-asset">
          <X />
        </Button>
      </div>
    );
  }

  const pick = (a: SnipeAsset) => {
    onChange({ assetId: a.id, assetTag: a.assetTag, assetName: a.name || a.model });
    setQ("");
  };

  return (
    <div className="space-y-2">
      {suggestions && suggestions.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="asset-suggestions">
          <span className="w-full text-xs text-muted-foreground">Assigned to this person in Snipe-IT</span>
          {suggestions.map((a) => (
            <Button key={a.id} type="button" variant="outline" size="sm" onClick={() => pick(a)} data-testid={`button-suggest-asset-${a.id}`}>
              <HardDrive /> <span className="font-mono">{a.assetTag}</span>
              <span className="max-w-[10rem] truncate text-muted-foreground">{a.model || a.name}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search Snipe-IT by tag, serial or name"
          className="pl-8"
          data-testid="input-asset-search"
        />
      </div>
      {dq.length >= 2 ? (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          {error ? (
            <p className="p-3 text-sm text-destructive">{(error as Error).message}</p>
          ) : isFetching && !results ? (
            <p className="p-3 text-sm text-muted-foreground">Searching Snipe-IT...</p>
          ) : !results?.length ? (
            <p className="p-3 text-sm text-muted-foreground">No assets found.</p>
          ) : (
            results.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => pick(a)}
                className="flex w-full items-center justify-between gap-3 border-b px-3 py-2 text-left last:border-b-0 hover-elevate"
                data-testid={`option-asset-${a.id}`}
              >
                <span className="min-w-0">
                  <span className="block font-mono text-sm">{a.assetTag}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[a.model, a.assignedTo, a.location].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {a.tickets && a.tickets.open > 0 ? (
                  <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">{a.tickets.open} open</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

export function SnipeUserSearch({ onPick }: { onPick: (u: SnipeUser) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim());
  const { data, isFetching } = useQuery<SnipeUser[]>({ queryKey: ["/api/snipeit/users", { q: dq }], enabled: dq.length >= 2 });
  return (
    <div className="space-y-2">
      <div className="relative">
        <UserRound className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Look up a person in Snipe-IT"
          className="pl-8"
          data-testid="input-user-search"
        />
      </div>
      {dq.length >= 2 ? (
        <div className="max-h-48 overflow-y-auto rounded-md border">
          {isFetching && !data ? (
            <p className="p-3 text-sm text-muted-foreground">Searching...</p>
          ) : !data?.length ? (
            <p className="p-3 text-sm text-muted-foreground">No matching people. Type the name and email below instead.</p>
          ) : (
            data.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => {
                  onPick(u);
                  setQ("");
                }}
                className="flex w-full items-center justify-between gap-3 border-b px-3 py-2 text-left last:border-b-0 hover-elevate"
                data-testid={`option-user-${u.id}`}
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{u.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[u.email, u.department].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{u.assetsCount} assets</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
