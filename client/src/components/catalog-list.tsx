import { useMemo, useState } from "react";
import { Clock, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { PortalTemplate } from "@/components/template-fields";

const norm = (v: string) => v.toLowerCase();

/** The service catalog on the portal: request types grouped by service, with a search box. */
export function CatalogList({ templates, onPick }: { templates: PortalTemplate[]; onPick: (id: number | "free") => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const hit = templates.filter((t) => {
      const hay = norm([t.name, t.description, t.includes, t.keywords, t.serviceGroup].filter(Boolean).join(" "));
      return words.every((w) => hay.includes(w));
    });
    const map = new Map<string, PortalTemplate[]>();
    for (const t of hit) {
      const g = t.serviceGroup?.trim() || "General";
      map.set(g, [...(map.get(g) ?? []), t]);
    }
    // Groups keep the order of their first item; "General" goes last
    return Array.from(map.entries()).sort((a, b) => Number(a[0] === "General") - Number(b[0] === "General"));
  }, [templates, q]);
  const showSearch = templates.length > 6;

  return (
    <div className="space-y-4" data-testid="catalog-list">
      {showSearch ? (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
          <Input aria-label="Search services" className="pl-9" placeholder="Search services, such as printer or password" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-catalog-search" />
        </div>
      ) : null}
      {groups.map(([group, items]) => (
        <section key={group} className="space-y-2" data-testid={`catalog-group-${group}`}>
          {groups.length > 1 || group !== "General" ? <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</h2> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            {items.map((t) => (
              <button key={t.id} type="button" onClick={() => onPick(t.id)} className="flex flex-col items-start gap-1 rounded-lg border bg-background p-4 text-left hover-elevate" data-testid={`button-template-${t.id}`}>
                <span className="text-sm font-medium">{t.name}</span>
                {t.description ? <span className="text-xs text-muted-foreground">{t.description}</span> : null}
                {t.includes ? <span className="text-xs text-muted-foreground">Includes: {t.includes}</span> : null}
                {t.eta || t.cost ? (
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    {t.eta ? <span className="inline-flex items-center gap-1"><Clock className="size-3" /> Typical time: {t.eta}</span> : null}
                    {t.cost ? <span>Cost: {t.cost}</span> : null}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </section>
      ))}
      {!groups.length ? <p className="text-sm text-muted-foreground" data-testid="catalog-empty">Nothing matches. Choose Something else below and describe it.</p> : null}
      <button type="button" onClick={() => onPick("free")} className="flex w-full flex-col items-start gap-1 rounded-lg border border-dashed bg-background p-4 text-left hover-elevate" data-testid="button-template-free">
        <span className="text-sm font-medium">Something else</span>
        <span className="text-xs text-muted-foreground">Describe it in your own words</span>
      </button>
    </div>
  );
}
