import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicUser } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/common";
import { api, queryClient } from "@/lib/queryClient";
import { Trash2 } from "lucide-react";

type Ap = { id: number; userId: number | null; email: string; name: string; scope: string; maxCents: number | null };
const control = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const field = "grid gap-1.5 text-sm font-medium";
const SCOPES: Record<string, string> = { both: "Purchases and permissions", purchase: "Purchases only", permission: "Permissions only" };
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n / 100);

export default function ApproversPage() {
  const { data } = useQuery<{ restricted: boolean; approvers: Ap[] }>({ queryKey: ["/api/approvers"] });
  const { data: users } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [type, setType] = useState<"agent" | "email">("agent");
  const [userId, setUserId] = useState(""), [name, setName] = useState(""), [email, setEmail] = useState("");
  const [scope, setScope] = useState("both"), [limit, setLimit] = useState("");
  const [msg, setMsg] = useState("");
  const done = () => { queryClient.invalidateQueries({ queryKey: ["/api/approvers"] }); setMsg(""); };
  const add = useMutation({
    mutationFn: () => api("POST", "/api/approvers", { ...(type === "agent" ? { userId: Number(userId) } : { name, email }), scope, maxDollars: limit ? Number(limit) : null }),
    onSuccess: () => { done(); setUserId(""); setName(""); setEmail(""); setLimit(""); },
    onError: (e: Error) => setMsg(e.message),
  });
  const edit = useMutation({ mutationFn: (v: { id: number; scope: string; maxDollars: number | null }) => api("PATCH", `/api/approvers/${v.id}`, v), onSuccess: done, onError: (e: Error) => setMsg(e.message) });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/approvers/${id}`), onSuccess: done, onError: (e: Error) => setMsg(e.message) });
  const taken = new Set((data?.approvers ?? []).map((a) => a.userId));
  const agents = (users ?? []).filter((u) => u.active && !taken.has(u.id));

  return (
    <div>
      <PageHeader title="Approvers" description="Choose who can approve purchases and permission requests" />
      <div className="max-w-3xl space-y-4 p-4 md:p-6">
        <p className={`rounded-md border p-3 text-sm ${data?.restricted ? "" : "bg-muted"}`} data-testid="approvers-status">
          {data?.restricted ? "Only the people below can be chosen as an approver. Remove everyone to go back to letting any agent be chosen." : "No approvers are set up, so any agent (or someone by email) can be chosen. Add a person to limit it to a list."}
        </p>
        {msg && <p role="alert" className="text-sm text-destructive" data-testid="approvers-error">{msg}</p>}

        {!!data?.approvers.length && (
          <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead><tr className="border-b text-left">{["Name", "Can approve", "Purchase limit", ""].map((h) => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead><tbody>
            {data.approvers.map((a) => (
              <tr key={a.id} className="border-b last:border-0" data-testid={`approver-${a.id}`}>
                <td className="p-2"><div className="font-medium">{a.name}</div><div className="text-xs text-muted-foreground">{a.userId ? "Agent" : a.email + " (no login, approves by email link)"}</div></td>
                <td className="p-2"><select className={control} aria-label={`Scope for ${a.name}`} value={a.scope} onChange={(e) => edit.mutate({ id: a.id, scope: e.target.value, maxDollars: a.maxCents === null ? null : a.maxCents / 100 })}>{Object.entries(SCOPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td className="p-2">
                  <Input aria-label={`Limit for ${a.name}`} type="number" min="0" step="1" placeholder="No limit" disabled={a.scope === "permission"} defaultValue={a.maxCents === null ? "" : a.maxCents / 100}
                    onBlur={(e) => { const v = e.target.value ? Number(e.target.value) : null; if ((v === null ? null : Math.round(v * 100)) !== a.maxCents) edit.mutate({ id: a.id, scope: a.scope, maxDollars: v }); }} />
                  {a.maxCents !== null && <div className="text-xs text-muted-foreground">Up to {usd(a.maxCents)}</div>}
                </td>
                <td className="p-2 text-right"><Button size="icon" variant="ghost" aria-label={`Remove ${a.name}`} onClick={() => del.mutate(a.id)} data-testid={`button-remove-approver-${a.id}`}><Trash2 className="size-4" /></Button></td>
              </tr>
            ))}
          </tbody></table></div>
        )}

        <form className="space-y-3 rounded-md border p-4" onSubmit={(e) => { e.preventDefault(); setMsg(""); add.mutate(); }}>
          <h2 className="text-sm font-semibold">Add an approver</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>Type<select className={control} value={type} onChange={(e) => setType(e.target.value as "agent" | "email")} data-testid="select-approver-type"><option value="agent">Help desk agent</option><option value="email">Someone without a login (supervisor)</option></select></label>
            {type === "agent" ? (
              <label className={field}>Agent<select className={control} required value={userId} onChange={(e) => setUserId(e.target.value)} data-testid="select-approver-agent"><option value="">Select an agent</option>{agents.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
            ) : (<>
              <label className={field}>Name<Input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chief Smith" data-testid="input-new-approver-name" /></label>
              <label className={field}>Email<Input type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-new-approver-email" /></label>
            </>)}
            <label className={field}>Can approve<select className={control} value={scope} onChange={(e) => setScope(e.target.value)} data-testid="select-approver-scope">{Object.entries(SCOPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className={field}>Purchase limit in dollars (optional)<Input type="number" min="1" step="1" disabled={scope === "permission"} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" data-testid="input-approver-limit" /></label>
          </div>
          <Button type="submit" disabled={add.isPending} data-testid="button-add-approver">Add approver</Button>
        </form>
      </div>
    </div>
  );
}
