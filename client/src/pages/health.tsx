import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/common";

type Check = { key: string; group: string; label: string; status: "ok" | "warn" | "fail" | "info"; detail: string; fix?: string };
type Health = { generatedAt: string; status: "ok" | "warn" | "fail"; ok: number; warn: number; fail: number; checks: Check[] };
const word = { ok: "OK", warn: "Check", fail: "Problem", info: "Info" } as const;
const tone = {
  ok: "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200",
  warn: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  fail: "bg-red-100 text-red-900 dark:bg-red-500/20 dark:text-red-200",
  info: "bg-muted text-muted-foreground",
} as const;

export default function HealthPage() {
  const { data, isLoading, isFetching, refetch } = useQuery<Health>({ queryKey: ["/api/system/health"], refetchInterval: 60000 });
  const groups = data ? Array.from(new Set(data.checks.map((c) => c.group))) : [];
  const banner = !data ? "" : data.status === "ok" ? "Everything that can be checked is working." : data.status === "warn" ? `${data.warn} thing${data.warn === 1 ? " needs" : "s need"} a look.` : `${data.fail} problem${data.fail === 1 ? "" : "s"} to fix${data.warn ? `, plus ${data.warn} to check` : ""}.`;
  return (
    <div>
      <PageHeader title="System health" description="Backups, certificate, connections and scheduled jobs in one place" actions={<Button variant="outline" disabled={isFetching} onClick={() => refetch()} data-testid="button-refresh-health">{isFetching ? "Checking" : "Check now"}</Button>} />
      {isLoading || !data ? (
        <div className="space-y-3 p-4 md:p-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : (
        <div className="max-w-4xl space-y-4 p-4 md:p-6">
          <div className={`rounded-md px-4 py-3 text-sm font-medium ${tone[data.status]}`} data-testid="health-banner" role="status">{banner}</div>
          {groups.map((g) => (
            <section key={g} className="rounded-md border" aria-label={g}>
              <h2 className="border-b px-4 py-2 text-sm font-semibold">{g}</h2>
              <ul className="divide-y">
                {data.checks.filter((c) => c.group === g).map((c) => (
                  <li key={c.key} className="flex gap-3 px-4 py-2.5 text-sm" data-testid={`health-${c.key}`}>
                    <span className={`mt-0.5 h-fit w-16 shrink-0 rounded px-1.5 py-0.5 text-center text-xs font-medium ${tone[c.status]}`}>{word[c.status]}</span>
                    <div className="min-w-0">
                      <div className="font-medium">{c.label}</div>
                      <div className="text-muted-foreground wrap-anywhere">{c.detail}</div>
                      {c.fix ? <div className="mt-0.5 wrap-anywhere">What to do: {c.fix}</div> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="text-xs text-muted-foreground">Checked {new Date(data.generatedAt).toLocaleTimeString()}. This page refreshes every minute. The certificate is read from this server, so a certificate shown by a service in front of it, such as Cloudflare, is the one you will see here.</p>
        </div>
      )}
    </div>
  );
}
