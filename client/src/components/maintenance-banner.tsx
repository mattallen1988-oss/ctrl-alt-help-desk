import { useQuery } from "@tanstack/react-query";
import { Wrench } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { clientParam } from "@/lib/client-link";

type W = { id: number; title: string; message: string; startsAt: string; endsAt: string; state: "active" | "upcoming" };
const fmt = (s: string) => new Date(s).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A notice pinned to the bottom of the screen, for planned maintenance. Shown on the portal and in the agent screens. */
export function MaintenanceBanner() {
  const { user } = useAuth();
  const q = useQuery<W[]>({ queryKey: ["/api/public/maintenance", user ? {} : clientParam()], refetchInterval: 60000 });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-3" data-testid="maintenance-banner">
      {list.map((w) => (
        <div key={w.id} role="status" className="pointer-events-auto flex max-w-2xl items-start gap-3 rounded-md border border-amber-600 bg-amber-100 p-3 text-sm text-amber-950 shadow-lg">
          <Wrench className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">{w.state === "active" ? "Maintenance in progress" : "Planned maintenance"}: {w.title}</p>
            <p>{w.state === "active" ? `Until ${fmt(w.endsAt)}` : `${fmt(w.startsAt)} to ${fmt(w.endsAt)}`}</p>
            {w.message && <p>{w.message}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}
