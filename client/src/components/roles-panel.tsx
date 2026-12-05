import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

type Area = { key: string; label: string; help: string };
type Role = { key: string; label: string; builtin: boolean; locked: boolean; access: Record<string, number>; users: number };
type Data = { areas: Area[]; roles: Role[] };
const LEVELS = ["None", "View", "Edit"];
const clean = (m: string) => m.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, "");

export function RolesPanel() {
  const { toast } = useToast();
  const q = useQuery<Data>({ queryKey: ["/api/roles"] });
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ label: string; access: Record<string, number> } | null>(null);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState("");
  const done = () => { queryClient.invalidateQueries({ queryKey: ["/api/roles"] }); queryClient.invalidateQueries({ queryKey: ["/api/roles/names"] }); setErr(""); };
  const save = useMutation({
    mutationFn: () => creating ? api<Role>("POST", "/api/roles", draft) : api<Role>("PUT", `/api/roles/${sel}`, draft),
    onSuccess: (r) => { done(); setCreating(false); setSel(r.key); toast({ title: "Role saved" }); },
    onError: (e: Error) => setErr(clean(e.message)),
  });
  const del = useMutation({
    mutationFn: (k: string) => api("DELETE", `/api/roles/${k}`),
    onSuccess: () => { done(); setSel(null); setDraft(null); toast({ title: "Role deleted" }); },
    onError: (e: Error) => setErr(clean(e.message)),
  });
  if (!q.data) return <div className="text-sm text-muted-foreground">Loading...</div>;
  const { areas, roles } = q.data;
  const cur = roles.find((r) => r.key === sel);
  const open = (r: Role) => { setSel(r.key); setCreating(false); setErr(""); setDraft({ label: r.label, access: { ...r.access } }); };
  const start = () => { setSel(null); setCreating(true); setErr(""); setDraft({ label: "", access: Object.fromEntries(areas.map((a) => [a.key, 0])) }); };
  const readOnly = !creating && !!cur?.locked;
  return (
    <div className="grid gap-4 md:grid-cols-[240px_1fr]" data-testid="roles-panel">
      <div className="space-y-1">
        {roles.map((r) => (
          <button key={r.key} onClick={() => open(r)} data-testid={`role-${r.key}`} className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm hover-elevate ${sel === r.key ? "border-primary" : ""}`}>
            <span>{r.label}</span><span className="text-xs text-muted-foreground">{r.users} user{r.users === 1 ? "" : "s"}</span>
          </button>
        ))}
        <Button variant="outline" size="sm" className="mt-2 w-full" onClick={start} data-testid="button-new-role">New role</Button>
      </div>
      {draft ? (
        <div className="space-y-3 rounded-md border p-4">
          <div className="flex items-center gap-2">
            <Input value={draft.label} disabled={readOnly} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="Role name" className="max-w-xs" data-testid="input-role-name" />
            {readOnly && <span className="text-xs text-muted-foreground">{cur?.key === "admin" ? "Admin always has full access" : "Full access, cannot be changed"}</span>}
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1">Area</th>{LEVELS.map((l) => <th key={l} className="w-16 py-1 text-center">{l}</th>)}</tr></thead>
            <tbody>
              {areas.map((a) => (
                <tr key={a.key} className="border-t">
                  <td className="py-1.5"><div>{a.label}</div><div className="text-xs text-muted-foreground">{a.help}</div></td>
                  {LEVELS.map((_, i) => (
                    <td key={i} className="text-center">
                      <input type="radio" name={`a-${a.key}`} aria-label={`${a.label} ${LEVELS[i]}`} data-testid={`radio-${a.key}-${i}`} disabled={readOnly} checked={(draft.access[a.key] ?? 0) === i} onChange={() => setDraft({ ...draft, access: { ...draft.access, [a.key]: i } })} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-muted-foreground">Settings, Agents, Audit log, Recurring tickets and Ticket templates stay admin only. Changes apply on the next click a person makes.</p>
          {err && <p className="text-sm text-destructive" data-testid="role-error">{err}</p>}
          {!readOnly && (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-role">Save role</Button>
              {cur && !cur.builtin && <Button size="sm" variant="outline" onClick={() => del.mutate(cur.key)} data-testid="button-delete-role">Delete</Button>}
            </div>
          )}
        </div>
      ) : <div className="text-sm text-muted-foreground">Pick a role to see what it allows, or make a new one. Assign roles on the Agents page.</div>}
    </div>
  );
}
