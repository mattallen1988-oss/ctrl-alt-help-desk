import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ServerCrash } from "lucide-react";

export type Check = { id: number; name: string; target: string; kind: "http" | "tcp"; intervalSeconds: number; timeoutSeconds: number; failAfter: number; enabled: boolean; state: "up" | "down" | "unknown" | "paused" | "maintenance"; since: string; lastChecked: string; lastOk: string; lastError: string; latencyMs: number | null };
export type Uptime = { checks: Check[]; summary: { total: number; down: number; up: number }; maintenance: boolean };

/** A red strip at the top of every agent screen while a watched system is down. */
export function SystemsBanner() {
  const q = useQuery<Uptime>({ queryKey: ["/api/uptime"], refetchInterval: 30000 });
  const down = (q.data?.checks ?? []).filter((c) => c.state === "down");
  if (!down.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 bg-red-700 px-4 py-2 text-sm font-semibold text-white" role="alert" data-testid="systems-banner">
      <ServerCrash className="h-4 w-4 shrink-0" aria-hidden />
      <span>{down.length === 1 ? "System down" : `${down.length} systems down`}: {down.map((d) => d.name).join(", ")}</span>
      <Link href="/systems" className="ml-auto underline">View systems</Link>
    </div>
  );
}
