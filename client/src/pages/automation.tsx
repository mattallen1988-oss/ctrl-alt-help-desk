import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Zap } from "lucide-react";
import type { PublicUser } from "@shared/schema";
import { PRIORITIES } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageHeader, cap, fmtDate } from "@/components/common";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const FIELDS = [["subject", "Subject"], ["description", "Description"], ["category", "Category"], ["priority", "Priority"], ["type", "Type"], ["department", "Department"], ["team", "Support team"], ["source", "Channel"], ["requesterEmail", "Requester email"], ["workShift", "Shift"]];
const OPS = [["contains", "contains"], ["not_contains", "does not contain"], ["equals", "is"], ["not_equals", "is not"], ["starts_with", "starts with"], ["ends_with", "ends with"], ["is_empty", "is empty"], ["not_empty", "is not empty"]];
const ACTIONS = [["set_priority", "Set priority"], ["set_category", "Set category"], ["set_type", "Set type"], ["set_team", "Send to support team"], ["assign", "Assign to agent"], ["notify_teams", "Post to Teams"], ["email", "Email someone"], ["add_note", "Add an internal note"]];
type Cond = { field: string; op: string; value: string };
type Act = { type: string; value: string };
type Rule = { id: number; name: string; active: boolean; trigger: string; match: "all" | "any"; conditions: Cond[]; actions: Act[]; hits: number; lastHit: string | null };
type Settings = { categories: string[]; supportTeams: { name: string }[] };
type Shift = { id: number; team: string; userId: number; userName: string; role: string; starts: string; ends: string };
type Config = { oncallEnabled: boolean; oncallMinutes: number; oncallPriorities: string[]; oncallAfterHoursOnly: boolean; slaWarnPercent: number; supervisorIds: number[]; dailySummary: boolean; summaryHour: number };
const blank = () => ({ name: "", active: true, trigger: "created", match: "all" as "all" | "any", conditions: [{ field: "subject", op: "contains", value: "" }] as Cond[], actions: [{ type: "set_priority", value: "high" }] as Act[] });
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function RuleDialog({ edit, setEdit, agents, settings }: { edit: (ReturnType<typeof blank> & { id?: number }) | null; setEdit: (v: null) => void; agents: PublicUser[]; settings?: Settings }) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(edit);
  if (edit && draft !== edit && (!draft || draft.id !== edit.id)) setDraft(edit);
  const save = useMutation({
    mutationFn: () => (draft!.id ? api("PUT", `/api/rules/${draft!.id}`, draft) : api("POST", "/api/rules", draft)),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/rules"] }); setEdit(null); toast({ title: "Rule saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const d = draft; if (!d) return null;
  const upd = (p: Partial<typeof d>) => setDraft({ ...d, ...p });
  const valueInput = (a: Act, i: number) => {
    const setV = (value: string) => upd({ actions: d.actions.map((x, j) => (j === i ? { ...x, value } : x)) });
    const opts: [string, string][] | null = a.type === "set_priority" ? PRIORITIES.map((p) => [p, cap(p)]) : a.type === "set_type" ? [["incident", "Incident"], ["request", "Request"]]
      : a.type === "set_category" ? (settings?.categories ?? []).map((c) => [c, c]) : a.type === "set_team" ? (settings?.supportTeams ?? []).map((t) => [t.name, t.name])
      : a.type === "assign" ? agents.filter((u) => u.active).map((u) => [String(u.id), u.name]) : null;
    return opts ? (
      <select className={control} value={a.value} onChange={(e) => setV(e.target.value)} aria-label="Value"><option value="">Choose...</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    ) : <Input value={a.value} onChange={(e) => setV(e.target.value)} placeholder={a.type === "email" ? "name@example.org" : "Text"} aria-label="Value" />;
  };
  return (
    <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-auto">
        <DialogHeader><DialogTitle>{d.id ? "Edit rule" : "New rule"}</DialogTitle><DialogDescription>Rules run in order. Each one sees the changes the earlier ones made.</DialogDescription></DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="rule-name">Name</Label><Input id="rule-name" required value={d.name} onChange={(e) => upd({ name: e.target.value })} placeholder="e.g. Radio problems go to Public Safety" data-testid="input-rule-name" /></div>
            <div className="space-y-1.5"><Label htmlFor="rule-trigger">When</Label>
              <select id="rule-trigger" className={control} value={d.trigger} onChange={(e) => upd({ trigger: e.target.value })}><option value="created">A ticket is created</option><option value="sla_breach">An SLA is breached</option></select></div>
          </div>
          <fieldset className="space-y-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">If</legend>
            <div className="flex items-center gap-2 text-sm">Match <select className={control + " w-auto"} value={d.match} onChange={(e) => upd({ match: e.target.value as "all" | "any" })} aria-label="Match"><option value="all">all</option><option value="any">any</option></select> of these (none means every ticket)</div>
            {d.conditions.map((c, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_1.4fr_auto]">
                <select className={control} value={c.field} aria-label="Field" onChange={(e) => upd({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)) })}>{FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                <select className={control} value={c.op} aria-label="Operator" onChange={(e) => upd({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)) })}>{OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                <Input value={c.value} disabled={c.op === "is_empty" || c.op === "not_empty"} aria-label="Condition value" onChange={(e) => upd({ conditions: d.conditions.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                <Button type="button" size="icon" variant="ghost" aria-label="Remove condition" onClick={() => upd({ conditions: d.conditions.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
              </div>
            ))}
            {d.conditions.length < 8 ? <Button type="button" size="sm" variant="outline" onClick={() => upd({ conditions: [...d.conditions, { field: "subject", op: "contains", value: "" }] })}><Plus /> Add condition</Button> : null}
          </fieldset>
          <fieldset className="space-y-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Then</legend>
            {d.actions.map((a, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
                <select className={control} value={a.type} aria-label="Action" onChange={(e) => upd({ actions: d.actions.map((x, j) => (j === i ? { type: e.target.value, value: "" } : x)) })}>{ACTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                {valueInput(a, i)}
                <Button type="button" size="icon" variant="ghost" aria-label="Remove action" disabled={d.actions.length < 2} onClick={() => upd({ actions: d.actions.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
              </div>
            ))}
            {d.actions.length < 6 ? <Button type="button" size="sm" variant="outline" onClick={() => upd({ actions: [...d.actions, { type: "add_note", value: "" }] })}><Plus /> Add action</Button> : null}
          </fieldset>
          <label className="flex items-center gap-2 text-sm"><Switch checked={d.active} onCheckedChange={(v) => upd({ active: v })} /> Rule is on</label>
          <div className="flex gap-2"><Button disabled={save.isPending} data-testid="button-save-rule">Save rule</Button><Button type="button" variant="outline" onClick={() => setEdit(null)}>Cancel</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RulesTab({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const rules = useQuery<Rule[]>({ queryKey: ["/api/rules"] });
  const { data: settings } = useQuery<Settings>({ queryKey: ["/api/settings"] });
  const { data: agents = [] } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [edit, setEdit] = useState<(ReturnType<typeof blank> & { id?: number }) | null>(null);
  const inv = () => queryClient.invalidateQueries({ queryKey: ["/api/rules"] });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/rules/${id}`), onSuccess: inv });
  const toggle = useMutation({ mutationFn: (r: Rule) => api("PUT", `/api/rules/${r.id}`, { ...r, active: !r.active }), onSuccess: inv });
  const move = useMutation({
    mutationFn: ({ i, dir }: { i: number; dir: number }) => { const ids = rules.data!.map((r) => r.id); [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]]; return api("PUT", "/api/rules/order", { ids }); },
    onSuccess: inv, onError: (e: Error) => toast({ title: "Could not reorder", description: clean(e.message), variant: "destructive" }),
  });
  const label = (r: Rule) => `${r.trigger === "sla_breach" ? "On SLA breach" : "On new ticket"} · ${r.conditions.length ? `${r.conditions.length} condition${r.conditions.length > 1 ? "s" : ""} (${r.match})` : "every ticket"} · ${r.actions.length} action${r.actions.length > 1 ? "s" : ""}`;
  return (
    <div className="space-y-2">
      {isAdmin ? <div className="flex justify-end"><Button size="sm" onClick={() => setEdit(blank())} data-testid="button-add-rule"><Plus /> New rule</Button></div> : null}
      {rules.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !rules.data?.length ? <EmptyState icon={<Zap className="size-6" />} title="No rules yet" body="Rules sort and route tickets for you, such as sending anything about radios to Public Safety." /> :
        rules.data.map((r, i) => (
          <div key={r.id} className={`flex flex-wrap items-center gap-3 rounded-md border p-3 ${r.active ? "" : "opacity-60"}`} data-testid={`row-rule-${r.id}`}>
            <div className="min-w-0 basis-full sm:basis-0 sm:flex-1"><div className="font-medium wrap-anywhere">{i + 1}. {r.name}</div><div className="text-xs text-muted-foreground">{label(r)} · {r.hits} {r.hits === 1 ? "hit" : "hits"}{r.lastHit ? `, last ${fmtDate(r.lastHit)}` : ""}</div></div>
            {isAdmin ? <>
              <Switch checked={r.active} onCheckedChange={() => toggle.mutate(r)} aria-label={`Turn ${r.name} on or off`} />
              <Button size="icon" variant="ghost" className="size-8" aria-label="Move up" disabled={i === 0} onClick={() => move.mutate({ i, dir: -1 })}><ArrowUp className="size-4" /></Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Move down" disabled={i === rules.data!.length - 1} onClick={() => move.mutate({ i, dir: 1 })}><ArrowDown className="size-4" /></Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Edit" onClick={() => setEdit({ id: r.id, name: r.name, active: r.active, trigger: r.trigger, match: r.match, conditions: r.conditions, actions: r.actions })}><Pencil className="size-4" /></Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Delete the rule "${r.name}"?`) && del.mutate(r.id)}><Trash2 className="size-4" /></Button>
            </> : null}
          </div>
        ))}
      <RuleDialog edit={edit} setEdit={setEdit} agents={agents} settings={settings} />
    </div>
  );
}

import { HandoffPanel } from "@/components/handoff-panel";
function OnCallTab({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const now = useQuery<{ team: string; primary: string | null; backup: string | null }[]>({ queryKey: ["/api/oncall/now"], refetchInterval: 60000 });
  const shifts = useQuery<Shift[]>({ queryKey: ["/api/oncall/shifts"] });
  const { data: settings } = useQuery<Settings>({ queryKey: ["/api/settings"] });
  const { data: agents = [] } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const start = new Date(); start.setMinutes(0, 0, 0);
  const [f, setF] = useState({ team: "", userId: "", role: "primary", starts: localInput(start), ends: localInput(new Date(start.getTime() + 7 * 86400000)) });
  const inv = () => { queryClient.invalidateQueries({ queryKey: ["/api/oncall/shifts"] }); queryClient.invalidateQueries({ queryKey: ["/api/oncall/now"] }); };
  const add = useMutation({
    mutationFn: () => api("POST", "/api/oncall/shifts", { team: f.team, userId: Number(f.userId), role: f.role, starts: new Date(f.starts).toISOString(), ends: new Date(f.ends).toISOString() }),
    onSuccess: () => { inv(); toast({ title: "Shift added" }); }, onError: (e: Error) => toast({ title: "Could not add the shift", description: clean(e.message), variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/oncall/shifts/${id}`), onSuccess: inv });
  return (
    <div className="space-y-5">
      <section><h2 className="mb-2 text-sm font-semibold">On call right now</h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {now.data?.map((n) => <div key={n.team} className="rounded-md border p-3 text-sm"><div className="font-medium">{n.team}</div><div>Primary: {n.primary ?? <span className="text-muted-foreground">nobody</span>}</div><div>Backup: {n.backup ?? <span className="text-muted-foreground">nobody</span>}</div></div>)}
        </div></section>
      <HandoffPanel />
      {isAdmin ? (
        <form className="grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <div className="space-y-1.5"><Label htmlFor="oc-team">Team</Label><select id="oc-team" className={control} value={f.team} onChange={(e) => setF({ ...f, team: e.target.value })}><option value="">Everyone</option>{settings?.supportTeams.map((t) => <option key={t.name}>{t.name}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="oc-user">Agent</Label><select id="oc-user" required className={control} value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">Choose...</option>{agents.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="oc-role">Role</Label><select id="oc-role" className={control} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="primary">Primary</option><option value="backup">Backup</option></select></div>
          <div className="space-y-1.5"><Label htmlFor="oc-s">Starts</Label><Input id="oc-s" type="datetime-local" required value={f.starts} onChange={(e) => setF({ ...f, starts: e.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="oc-e">Ends</Label><Input id="oc-e" type="datetime-local" required value={f.ends} onChange={(e) => setF({ ...f, ends: e.target.value })} /></div>
          <div className="flex items-end"><Button disabled={add.isPending} data-testid="button-add-shift"><Plus /> Add shift</Button></div>
        </form>
      ) : null}
      <section><h2 className="mb-2 text-sm font-semibold">Upcoming shifts</h2>
        {!shifts.data?.length ? <p className="text-sm text-muted-foreground">No shifts scheduled. Shifts can run up to 31 days.</p> : shifts.data.map((s) => (
          <div key={s.id} className="mb-2 flex items-center gap-3 rounded-md border p-3 text-sm">
            <div className="min-w-0 flex-1"><span className="font-medium">{s.userName}</span> · {cap(s.role)} · {s.team || "Everyone"}<div className="text-xs text-muted-foreground">{new Date(s.starts).toLocaleString()} to {new Date(s.ends).toLocaleString()}</div></div>
            {isAdmin ? <Button size="icon" variant="ghost" className="size-8" aria-label="Delete shift" onClick={() => del.mutate(s.id)}><Trash2 className="size-4" /></Button> : null}
          </div>))}
      </section>
    </div>
  );
}

function ConfigTab({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const { data } = useQuery<Config>({ queryKey: ["/api/automation/config"] });
  const { data: agents = [] } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [c, setC] = useState<Config | null>(null);
  const v = c ?? data; const set = (p: Partial<Config>) => v && setC({ ...v, ...p });
  const save = useMutation({
    mutationFn: () => api("PUT", "/api/automation/config", c),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/automation/config"] }); setC(null); toast({ title: "Saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  if (!v) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const dis = !isAdmin;
  return (
    <form className="max-w-2xl space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <fieldset disabled={dis} className="space-y-3 rounded-md border p-4 text-sm">
        <legend className="px-1 font-medium">On-call paging</legend>
        <label className="flex items-center gap-2"><Switch checked={v.oncallEnabled} onCheckedChange={(x) => set({ oncallEnabled: x })} /> Page the person on call for urgent tickets</label>
        <label className="flex items-center gap-2"><Switch checked={v.oncallAfterHoursOnly} onCheckedChange={(x) => set({ oncallAfterHoursOnly: x })} /> Only outside business hours</label>
        <div className="flex flex-wrap items-center gap-3">Priorities that page: {PRIORITIES.map((p) => <label key={p} className="flex items-center gap-1"><input type="checkbox" checked={v.oncallPriorities.includes(p)} onChange={(e) => set({ oncallPriorities: e.target.checked ? [...v.oncallPriorities, p] : v.oncallPriorities.filter((x) => x !== p) })} /> {cap(p)}</label>)}</div>
        <div className="flex items-center gap-2"><Label htmlFor="oc-min">Page the backup after</Label><Input id="oc-min" className="w-20" type="number" min={5} max={240} value={v.oncallMinutes} onChange={(e) => set({ oncallMinutes: Number(e.target.value) })} /> minutes without a response</div>
      </fieldset>
      <fieldset disabled={dis} className="space-y-3 rounded-md border p-4 text-sm">
        <legend className="px-1 font-medium">SLA warnings</legend>
        <div className="flex items-center gap-2"><Label htmlFor="sla-pct">Warn supervisors at</Label><Input id="sla-pct" className="w-20" type="number" min={10} max={95} value={v.slaWarnPercent} onChange={(e) => set({ slaWarnPercent: Number(e.target.value) })} /> percent of the SLA time used</div>
        <div><div className="mb-1">Supervisors</div><div className="flex flex-wrap gap-3">{agents.filter((u) => u.active).map((u) => <label key={u.id} className="flex items-center gap-1"><input type="checkbox" checked={v.supervisorIds.includes(u.id)} onChange={(e) => set({ supervisorIds: e.target.checked ? [...v.supervisorIds, u.id] : v.supervisorIds.filter((x) => x !== u.id) })} /> {u.name}</label>)}</div></div>
        <label className="flex items-center gap-2"><Switch checked={v.dailySummary} onCheckedChange={(x) => set({ dailySummary: x })} /> Daily overdue summary</label>
        <div className="flex items-center gap-2"><Label htmlFor="sum-hr">Send it at hour</Label><Input id="sum-hr" className="w-20" type="number" min={0} max={23} value={v.summaryHour} onChange={(e) => set({ summaryHour: Number(e.target.value) })} /> (0 to 23, server time)</div>
      </fieldset>
      {isAdmin ? <Button disabled={!c || save.isPending} data-testid="button-save-automation">Save</Button> : <p className="text-xs text-muted-foreground">Only admins can change these.</p>}
    </form>
  );
}

export function AutomationPage() {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  return (
    <div>
      <PageHeader title="Automation" description="Routing rules, on-call shifts and escalation settings." />
      <div className="p-4 md:p-6">
        <Tabs defaultValue="rules">
          <TabsList><TabsTrigger value="rules" data-testid="tab-rules">Rules</TabsTrigger><TabsTrigger value="oncall" data-testid="tab-oncall">On call</TabsTrigger><TabsTrigger value="config" data-testid="tab-escalation">Escalation</TabsTrigger></TabsList>
          <TabsContent value="rules" className="pt-4"><RulesTab isAdmin={isAdmin} /></TabsContent>
          <TabsContent value="oncall" className="pt-4"><OnCallTab isAdmin={isAdmin} /></TabsContent>
          <TabsContent value="config" className="pt-4"><ConfigTab isAdmin={isAdmin} /></TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
