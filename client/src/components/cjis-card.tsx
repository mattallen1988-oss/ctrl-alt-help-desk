import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { api, queryClient } from "@/lib/queryClient";

type C = { flagged: boolean; system: string; flaggedBy: string; flaggedAt: string; systems: string[] };
/** Optional mark for tickets that touch a CJIS-scoped system. Feeds the CJIS report. */
export function CjisCard({ ticket }: { ticket: number }) {
  const key = `/api/tickets/${ticket}/cjis`;
  const q = useQuery<C>({ queryKey: [key] });
  const [sys, setSys] = useState("");
  const save = useMutation({ mutationFn: (b: { flagged: boolean; system: string }) => api("PUT", key, b), onSuccess: () => { queryClient.invalidateQueries({ queryKey: [key] }); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticket}`] }); } });
  if (!q.data) return null;
  const c = q.data;
  return <section className="rounded-md border p-4 space-y-2" aria-label="CJIS" data-testid="cjis-card">
    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={c.flagged} disabled={save.isPending} onChange={(e) => save.mutate({ flagged: e.target.checked, system: e.target.checked ? sys || c.system : "" })} data-testid="checkbox-cjis" /><ShieldAlert className="size-4" />Touches a CJIS system</label>
    {c.flagged ? <>
      <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" aria-label="Which system" value={c.system} onChange={(e) => { setSys(e.target.value); save.mutate({ flagged: true, system: e.target.value }); }}><option value="">Which system (optional)</option>{c.systems.map((s) => <option key={s}>{s}</option>)}</select>
      <p className="text-xs text-muted-foreground">Marked by {c.flaggedBy}. It appears in the CJIS report.</p></> : <p className="text-xs text-muted-foreground">Leave unchecked for ordinary tickets.</p>}
    {save.error && <p role="alert" className="text-sm text-destructive">{save.error.message.replace(/^\d+:\s*/, "")}</p>}
  </section>;
}
