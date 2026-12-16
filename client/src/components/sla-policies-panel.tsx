import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { api, queryClient } from "@/lib/queryClient";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

type T = { response: number; resolve: number };
type Targets = Record<"critical" | "high" | "normal" | "low", T>;
type Policy = { id: number; name: string; category: string; team: string; department: string; type: string; always247: boolean; active: boolean; targets: Targets };
const PRIOS = ["critical", "high", "normal", "low"] as const;
const sel = "h-8 rounded-md border bg-background px-2 text-sm";

function Card({ p, first, last, lists }: { p: Policy; first: boolean; last: boolean; lists: { categories: string[]; teams: string[]; departments: string[] } }) {
  const [d, setD] = useState<Policy>(p);
  const [msg, setMsg] = useState("");
  useEffect(() => setD(p), [p]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/settings/sla-policies"] });
  const save = useMutation({
    mutationFn: () => api("PUT", `/api/settings/sla-policies/${p.id}`, d),
    onSuccess: () => { setMsg("Saved"); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const del = useMutation({ mutationFn: () => api("DELETE", `/api/settings/sla-policies/${p.id}`), onSuccess: refresh });
  const move = useMutation({ mutationFn: (direction: string) => api("POST", `/api/settings/sla-policies/${p.id}/move`, { direction }), onSuccess: refresh });
  const pick = (k: "category" | "team" | "department" | "type", label: string, opts: string[]) => (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">{label}
      <select className={sel} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} data-testid={`select-policy-${k}-${p.id}`}>
        <option value="">Any</option>
        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
  return (
    <div className={`space-y-3 rounded-md border p-3 ${d.active ? "" : "opacity-60"}`} data-testid={`card-policy-${p.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-8 w-60" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} aria-label="Policy name" data-testid={`input-policy-name-${p.id}`} />
        <Button size="icon" variant="ghost" disabled={first || move.isPending} onClick={() => move.mutate("up")} aria-label="Move up"><ArrowUp /></Button>
        <Button size="icon" variant="ghost" disabled={last || move.isPending} onClick={() => move.mutate("down")} aria-label="Move down"><ArrowDown /></Button>
        <Button size="icon" variant="ghost" onClick={() => { if (confirm(`Delete the policy "${p.name}"?`)) del.mutate(); }} aria-label="Delete policy" data-testid={`button-policy-delete-${p.id}`}><Trash2 /></Button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {pick("category", "Category", lists.categories)}
        {pick("team", "Team", lists.teams)}
        {pick("department", "Department", lists.departments)}
        {pick("type", "Type", ["incident", "request"])}
      </div>
      <table className="text-sm">
        <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-1 pr-4 font-medium">Hours</th><th className="pb-1 pr-4 font-medium">First response</th><th className="pb-1 font-medium">Resolve</th></tr></thead>
        <tbody>
          {PRIOS.map((k) => (
            <tr key={k}>
              <td className="py-0.5 pr-4 capitalize">{k}</td>
              {(["response", "resolve"] as const).map((f) => (
                <td key={f} className="py-0.5 pr-4">
                  <Input type="number" min={0} step="0.25" className="h-8 w-24" value={d.targets[k][f]} aria-label={`${k} ${f}`}
                    onChange={(e) => setD({ ...d, targets: { ...d.targets, [k]: { ...d.targets[k], [f]: Number(e.target.value) } } })} data-testid={`input-policy-${p.id}-${k}-${f}`} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2"><Checkbox checked={d.always247} onCheckedChange={(v) => setD({ ...d, always247: v === true })} data-testid={`check-policy-247-${p.id}`} /> Count every hour of the day (24x7)</label>
        <label className="flex items-center gap-2"><Checkbox checked={d.active} onCheckedChange={(v) => setD({ ...d, active: v === true })} data-testid={`check-policy-active-${p.id}`} /> Active</label>
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid={`button-policy-save-${p.id}`}>Save</Button>
        {msg ? <span className="text-xs text-muted-foreground" role="status">{msg}</span> : null}
      </div>
    </div>
  );
}

export function SlaPoliciesPanel({ base, lists }: { base: Targets; lists: { categories: string[]; teams: string[]; departments: string[] } }) {
  const key = ["/api/settings/sla-policies"];
  const { data } = useQuery<{ policies: Policy[]; max: number }>({ queryKey: key });
  const [err, setErr] = useState("");
  const add = useMutation({
    mutationFn: () => api("POST", "/api/settings/sla-policies", { name: "New policy", category: "", team: "", department: "", type: "", always247: false, active: true, targets: base }),
    onSuccess: () => { setErr(""); queryClient.invalidateQueries({ queryKey: key }); },
    onError: (e: Error) => setErr(e.message),
  });
  const list = data?.policies ?? [];
  return (
    <div className="space-y-3" data-testid="panel-sla-policies">
      <div>
        <div className="text-sm font-medium">SLA policies</div>
        <p className="text-xs text-muted-foreground">Different targets for different tickets. Policies are checked from the top and the first match wins. Leave a field on Any to match everything. A ticket that matches no policy uses the main targets above.</p>
      </div>
      {list.map((p, i) => <Card key={p.id} p={p} first={i === 0} last={i === list.length - 1} lists={lists} />)}
      {!list.length ? <p className="text-sm text-muted-foreground">No policies yet.</p> : null}
      <div className="flex items-center gap-3">
        <Button size="sm" variant="outline" onClick={() => add.mutate()} disabled={add.isPending || list.length >= (data?.max ?? 20)} data-testid="button-policy-add"><Plus /> Add policy</Button>
        {err ? <span className="text-xs text-destructive" role="alert">{err}</span> : null}
      </div>
    </div>
  );
}
