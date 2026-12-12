import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

type V = { enabled: boolean; restrictedTeams: string[]; lockCjis: boolean; cleared: number[]; teams: string[]; people: { id: number; name: string; role: string }[] };

export function VisibilityPanel() {
  const { toast } = useToast();
  const q = useQuery<V>({ queryKey: ["/api/settings/visibility"] });
  const [f, setF] = useState<Pick<V, "enabled" | "restrictedTeams" | "lockCjis" | "cleared"> | null>(null);
  useEffect(() => { if (q.data && !f) setF({ enabled: q.data.enabled, restrictedTeams: q.data.restrictedTeams, lockCjis: q.data.lockCjis, cleared: q.data.cleared }); }, [q.data, f]);
  const save = useMutation({
    mutationFn: () => api("PUT", "/api/settings/visibility", f),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/settings/visibility"] }); queryClient.invalidateQueries(); toast({ title: "Ticket visibility saved" }); },
    onError: (e: Error) => toast({ title: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  if (!q.data || !f) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const toggle = <T,>(a: T[], x: T) => (a.includes(x) ? a.filter((y) => y !== x) : [...a, x]);
  return (
    <div className="space-y-5" data-testid="visibility-panel">
      <div>
        <h2 className="text-base font-semibold">Ticket visibility</h2>
        <p className="mt-1 text-sm text-muted-foreground">Limit who can see which tickets. Admins always see everything. A ticket someone cannot see answers "not found" in lists, search, counts, exports and alerts. The CJIS lock only hides tickets inside this app. It is not a CJIS certification.</p>
      </div>
      <label className="flex items-center gap-2 text-sm"><Switch checked={f.enabled} onCheckedChange={(v) => setF({ ...f, enabled: v })} data-testid="vis-enabled" />Turn on ticket visibility rules</label>
      <fieldset className="space-y-2 rounded-md border p-4">
        <legend className="px-1 text-sm font-medium">Restricted teams</legend>
        <p className="text-xs text-muted-foreground">Tickets for a checked team are visible only to that team's members, the assignee and admins.</p>
        {q.data.teams.length === 0 ? <p className="text-sm text-muted-foreground">No support teams yet. Add them under Teams.</p> : null}
        {q.data.teams.map((t) => (
          <label key={t} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.restrictedTeams.includes(t)} onChange={() => setF({ ...f, restrictedTeams: toggle(f.restrictedTeams, t) })} data-testid={`vis-team-${t}`} />{t}</label>
        ))}
      </fieldset>
      <fieldset className="space-y-2 rounded-md border p-4">
        <legend className="px-1 text-sm font-medium">CJIS lock</legend>
        <label className="flex items-center gap-2 text-sm"><Switch checked={f.lockCjis} onCheckedChange={(v) => setF({ ...f, lockCjis: v })} data-testid="vis-lock" />Only cleared people can see tickets marked CJIS</label>
        <p className="text-xs text-muted-foreground">Alerts for marked tickets show "Restricted ticket" instead of the subject. Choose who is cleared:</p>
        <div className="grid gap-1 sm:grid-cols-2">
          {q.data.people.filter((p) => p.role !== "admin").map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.cleared.includes(p.id)} onChange={() => setF({ ...f, cleared: toggle(f.cleared, p.id) })} data-testid={`vis-clear-${p.id}`} />{p.name}</label>
          ))}
        </div>
      </fieldset>
      <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="vis-save">Save visibility</Button>
    </div>
  );
}
