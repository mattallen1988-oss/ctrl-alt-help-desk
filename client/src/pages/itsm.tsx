import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, FolderKanban, Plus, Trash2 } from "lucide-react";
import type { PublicUser } from "@shared/schema";
import { PRIORITIES } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Gantt, type GRow } from "@/components/gantt";
import { Meter, LevelPill, type Level } from "@/components/budget-bits";
import { EmptyState, PageHeader, StatusPill, cap, fmtDate } from "@/components/common";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const label = (s: string) => cap(s.replace(/_/g, " "));
const useAgents = () => useQuery<PublicUser[]>({ queryKey: ["/api/users"] }).data ?? [];
function useSave(keys: string[], done?: () => void) {
  const { toast } = useToast();
  return {
    onSuccess: () => { keys.forEach((k) => queryClient.invalidateQueries({ queryKey: [k] })); done?.(); },
    onError: (e: Error) => toast({ title: "That did not work", description: clean(e.message), variant: "destructive" }),
  };
}
const Field = ({ id, label: l, children }: { id: string; label: string; children: React.ReactNode }) => <div className="space-y-1.5"><Label htmlFor={id}>{l}</Label>{children}</div>;
const Pill = ({ children, tone = "" }: { children: React.ReactNode; tone?: string }) => <span className={`rounded border px-2 py-0.5 text-xs ${tone}`}>{children}</span>;

// ------------------------------------------------------------------ projects
type Task = { id: number; title: string; assigneeId: number | null; assigneeName: string | null; due: string | null; done: boolean; start: string | null; pct: number; dependsOn: number | null };
type Project = { id: number; name: string; description: string; ownerId: number | null; ownerName: string | null; priority: string; targetDate: string | null; startDate: string | null; budgetCents: number | null; status: string; requesterName: string; sourceTicket: number | null; progress: number; taskCount?: number; tasks: Task[]; tickets?: { id: number; subject: string; status: string }[]; updates?: { id: number; author: string; body: string; public: boolean; created: string }[] };
type Baseline = { savedAt: string; savedBy: string; startDate: string | null; targetDate: string | null; tasks: { id: number; title: string; start: string; end: string; removed: boolean; slipDays: number | null }[]; summary: { slipped: number; maxSlipDays: number; added: number; removed: number; targetShiftDays: number } };
type ProjectBudget = { budgetCents: number | null; spent: number; committed: number; remaining: number; pct: number; level: Level };
const PSTATUS = ["planning", "active", "on_hold", "done", "cancelled"];

function TaskEditor({ t, tasks, agents, busy, onSave }: { t: Task; tasks: Task[]; agents: PublicUser[]; busy: boolean; onSave: (b: { start: string | null; due: string | null; pct: number; dependsOn: number | null; assigneeId: number | null }) => void }) {
  const [f, setF] = useState({ start: t.start ?? "", due: t.due ?? "", pct: String(t.pct), dep: t.dependsOn ? String(t.dependsOn) : "", who: t.assigneeId ? String(t.assigneeId) : "" });
  return (
    <form className="mt-2 grid gap-2 border-t pt-2 sm:grid-cols-5" onSubmit={(e) => { e.preventDefault(); onSave({ start: f.start || null, due: f.due || null, pct: Math.min(100, Math.max(0, Math.round(Number(f.pct) || 0))), dependsOn: f.dep ? Number(f.dep) : null, assigneeId: f.who ? Number(f.who) : null }); }}>
      <Field id={`ts-${t.id}`} label="Start"><Input id={`ts-${t.id}`} type="date" value={f.start} max={f.due || undefined} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
      <Field id={`te-${t.id}`} label="End"><Input id={`te-${t.id}`} type="date" value={f.due} min={f.start || undefined} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
      <Field id={`tp-${t.id}`} label="Percent done"><Input id={`tp-${t.id}`} type="number" min="0" max="100" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} /></Field>
      <Field id={`td-${t.id}`} label="Starts after"><select id={`td-${t.id}`} className={control} value={f.dep} onChange={(e) => setF({ ...f, dep: e.target.value })}><option value="">Nothing</option>{tasks.filter((x) => x.id !== t.id).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
      <Field id={`tw-${t.id}`} label="Assigned to"><select id={`tw-${t.id}`} className={control} value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })}><option value="">Nobody</option>{agents.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
      <div className="sm:col-span-5"><Button size="sm" disabled={busy} data-testid={`save-task-${t.id}`}>Save schedule</Button> <span className="text-xs text-muted-foreground">A task that starts after another is moved to begin when that one ends.</span></div>
    </form>
  );
}

function ProjectDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { user } = useAuth(); const { toast } = useToast();
  const q = useQuery<Project>({ queryKey: [`/api/projects/${id}`] });
  const agents = useAgents();
  const [task, setTask] = useState(""), [update, setUpdate] = useState(""), [pub, setPub] = useState(true), [tk, setTk] = useState("");
  const s = useSave([`/api/projects/${id}`, "/api/projects", `/api/projects/${id}/budget`, "/api/projects/timeline"]);
  const p = q.data;
  const put = useMutation({ mutationFn: (b: Partial<Project> & { budgetDollars?: number | null }) => api("PUT", `/api/projects/${id}`, { name: p!.name, description: p!.description, ownerId: p!.ownerId, priority: p!.priority, targetDate: p!.targetDate, status: p!.status, ...b }), ...s });
  const addTask = useMutation({ mutationFn: () => api("POST", `/api/projects/${id}/tasks`, { title: task, start: ts || null, due: te || null }), ...useSave([`/api/projects/${id}`, "/api/projects", "/api/projects/timeline"], () => { setTask(""); setTs(""); setTe(""); }) });
  const toggle = useMutation({ mutationFn: (t: Task) => api("PUT", `/api/projects/${id}/tasks/${t.id}`, { title: t.title, assigneeId: t.assigneeId, due: t.due, done: !t.done }), ...s });
  const sched = useMutation({ mutationFn: ({ t, ...b }: { t: Task; start?: string | null; due?: string | null; pct?: number; dependsOn?: number | null; assigneeId?: number | null }) => api("PUT", `/api/projects/${id}/tasks/${t.id}`, { title: t.title, assigneeId: t.assigneeId, due: t.due, done: t.done, ...b }), ...useSave([`/api/projects/${id}`, "/api/projects", `/api/projects/${id}/budget`, "/api/projects/timeline"]) });
  const budget = useQuery<ProjectBudget>({ queryKey: [`/api/projects/${id}/budget`] });
  const base = useQuery<Baseline | null>({ queryKey: [`/api/projects/${id}/baseline`] });
  const baseDone = () => { queryClient.invalidateQueries({ queryKey: [`/api/projects/${id}/baseline`] }); queryClient.invalidateQueries({ queryKey: [`/api/projects/${id}`] }); };
  const saveBase = useMutation({ mutationFn: () => api("PUT", `/api/projects/${id}/baseline`), onSuccess: baseDone, onError: (e: Error) => toast({ title: e.message, variant: "destructive" }) });
  const dropBase = useMutation({ mutationFn: () => api("DELETE", `/api/projects/${id}/baseline`), onSuccess: baseDone, onError: (e: Error) => toast({ title: e.message, variant: "destructive" }) });
  const [ts, setTs] = useState(""), [te, setTe] = useState(""), [edit, setEdit] = useState<number | null>(null), [zoom, setZoom] = useState<"day" | "week" | "month">("week"), [bud, setBud] = useState("");
  const delTask = useMutation({ mutationFn: (t: Task) => api("DELETE", `/api/projects/${id}/tasks/${t.id}`), ...s });
  const post = useMutation({ mutationFn: () => api("POST", `/api/projects/${id}/updates`, { body: update, public: pub }), ...useSave([`/api/projects/${id}`], () => setUpdate("")) });
  const link = useMutation({ mutationFn: () => api("POST", `/api/projects/${id}/tickets`, { ticketId: Number(tk) }), ...useSave([`/api/projects/${id}`], () => setTk("")) });
  const unlink = useMutation({ mutationFn: (t: number) => api("DELETE", `/api/projects/${id}/tickets/${t}`), ...s });
  const del = useMutation({ mutationFn: () => api("DELETE", `/api/projects/${id}`), ...useSave(["/api/projects"], onClose) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-auto">
        <DialogHeader><DialogTitle>{p?.name ?? "Project"}</DialogTitle><DialogDescription>{p ? `${p.progress}% done${p.sourceTicket ? " · from ticket #" + p.sourceTicket : ""}` : "Loading..."}</DialogDescription></DialogHeader>
        {p ? <div className="grid gap-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-5">
            <Field id="p-status" label="Status"><select id="p-status" className={control} value={p.status} onChange={(e) => put.mutate({ status: e.target.value })}>{PSTATUS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
            <Field id="p-pri" label="Priority"><select id="p-pri" className={control} value={p.priority} onChange={(e) => put.mutate({ priority: e.target.value })}>{PRIORITIES.map((x) => <option key={x} value={x}>{cap(x)}</option>)}</select></Field>
            <Field id="p-owner" label="Owner"><select id="p-owner" className={control} value={p.ownerId ?? ""} onChange={(e) => put.mutate({ ownerId: e.target.value ? Number(e.target.value) : null })}><option value="">Nobody</option>{agents.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
            <Field id="p-start" label="Start date"><Input id="p-start" type="date" value={p.startDate ?? ""} max={p.targetDate ?? undefined} onChange={(e) => put.mutate({ startDate: e.target.value || null })} /></Field>
            <Field id="p-due" label="Target date"><Input id="p-due" type="date" value={p.targetDate ?? ""} onChange={(e) => put.mutate({ targetDate: e.target.value || null })} /></Field>
          </div>
          {p.description ? <p className="whitespace-pre-line text-muted-foreground wrap-anywhere">{p.description}</p> : null}
          <section data-testid="project-budget"><h3 className="mb-2 flex flex-wrap items-center gap-2 font-semibold">Budget {budget.data ? <LevelPill level={budget.data.level} /> : null}</h3>
            {budget.data?.budgetCents ? <div className="space-y-1.5">
              <Meter planned={budget.data.budgetCents} spent={budget.data.spent} committed={budget.data.committed} level={budget.data.level} />
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><span>Budget {usd(budget.data.budgetCents)}</span><span>Spent {usd(budget.data.spent)}</span><span>Committed {usd(budget.data.committed)}</span><span className={budget.data.remaining < 0 ? "font-medium text-red-700 dark:text-red-300" : ""}>Remaining {usd(budget.data.remaining)}</span></div>
              <p className="text-xs text-muted-foreground">Spent is parts, services and labor logged on linked tickets. Committed is approved purchases on those tickets.</p>
            </div> : <p className="text-xs text-muted-foreground">No budget yet. Spent so far: {usd((budget.data?.spent ?? 0) + (budget.data?.committed ?? 0))}.</p>}
            <form className="mt-2 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); put.mutate({ budgetDollars: bud === "" ? null : Number(bud) }); setBud(""); }}>
              <Field id="p-budget" label={p.budgetCents ? "Change budget (dollars)" : "Set a budget (dollars)"}><Input id="p-budget" type="number" min="0" step="0.01" inputMode="decimal" className="w-40" value={bud} onChange={(e) => setBud(e.target.value)} placeholder={p.budgetCents ? String(p.budgetCents / 100) : "0.00"} data-testid="input-project-budget" /></Field>
              <Button size="sm" variant="outline" disabled={bud === "" && !p.budgetCents}>{bud === "" ? "Clear" : "Save"}</Button>
            </form></section>
          <section><h3 className="mb-2 font-semibold">Tasks</h3>
            <div className="mb-2 h-2 overflow-hidden rounded bg-muted"><div className="h-full bg-primary" style={{ width: `${p.progress}%` }} /></div>
            <Tabs defaultValue="list">
              <TabsList><TabsTrigger value="list" data-testid="tab-tasks">Tasks</TabsTrigger><TabsTrigger value="timeline" data-testid="tab-timeline">Timeline</TabsTrigger></TabsList>
              <TabsContent value="list">
                <ul className="space-y-1">{p.tasks.map((t) => {
                  const late = !t.done && t.due && t.due < new Date().toLocaleDateString("en-CA");
                  return <li key={t.id} className="rounded border px-2 py-1.5">
                    <div className="flex items-center gap-2"><input type="checkbox" checked={t.done} onChange={() => toggle.mutate(t)} aria-label={`Done: ${t.title}`} /><button type="button" className={`flex-1 text-left wrap-anywhere ${t.done ? "text-muted-foreground line-through" : ""}`} onClick={() => setEdit(edit === t.id ? null : t.id)} aria-expanded={edit === t.id} data-testid={`task-${t.id}`}>{t.title}{t.assigneeName ? ` · ${t.assigneeName}` : ""}<span className={`ml-2 text-xs ${late ? "text-red-700 dark:text-red-300" : "text-muted-foreground"}`}>{t.start || t.due ? `${t.start ?? "?"} to ${t.due ?? "?"}${late ? " (overdue)" : ""}` : "no dates"}{t.pct && !t.done ? ` · ${t.pct}%` : ""}</span></button><Button size="icon" variant="ghost" className="size-7" aria-label="Remove task" onClick={() => delTask.mutate(t)}><Trash2 className="size-4" /></Button></div>
                    {edit === t.id ? <TaskEditor t={t} tasks={p.tasks} agents={agents} busy={sched.isPending} onSave={(b) => sched.mutate({ t, ...b }, { onSuccess: () => setEdit(null) })} /> : null}
                  </li>;
                })}</ul>
                <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); addTask.mutate(); }}><Input value={task} onChange={(e) => setTask(e.target.value)} placeholder="Add a task" aria-label="New task" className="min-w-40 flex-1" /><Input type="date" value={ts} max={te || undefined} onChange={(e) => setTs(e.target.value)} aria-label="Task start" className="w-36" /><Input type="date" value={te} min={ts || undefined} onChange={(e) => setTe(e.target.value)} aria-label="Task end" className="w-36" /><Button size="sm" disabled={task.trim().length < 2}>Add</Button></form>
              </TabsContent>
              <TabsContent value="timeline">
                <Gantt editable zoom={zoom} onZoom={setZoom}
                  rows={p.tasks.map((t): GRow => { const bt = base.data?.tasks.find((x) => x.id === t.id); return { key: String(t.id), label: t.title, start: t.start ?? t.due, end: t.due ?? t.start, done: t.done, pct: t.pct, dependsOn: t.dependsOn ? String(t.dependsOn) : null, baseStart: bt?.start, baseEnd: bt?.end }; })}
                  markers={[...(p.startDate ? [{ date: p.startDate, label: "Start" }] : []), ...(p.targetDate ? [{ date: p.targetDate, label: "Target" }] : [])]}
                  onMove={(key, start, end) => { const t = p.tasks.find((x) => String(x.id) === key); if (t) sched.mutate({ t, start, due: end }); }} />
                <div className="mt-2 space-y-1 text-xs" data-testid="baseline-box">
                  {base.data ? <>
                    <p className="text-muted-foreground">Baseline saved {fmtDate(base.data.savedAt)} by {base.data.savedBy}. {base.data.summary.slipped ? `${base.data.summary.slipped} task${base.data.summary.slipped === 1 ? "" : "s"} behind plan, worst by ${base.data.summary.maxSlipDays} day${base.data.summary.maxSlipDays === 1 ? "" : "s"}.` : "No task is behind plan."}{base.data.summary.targetShiftDays ? ` Target date moved ${Math.abs(base.data.summary.targetShiftDays)} day${Math.abs(base.data.summary.targetShiftDays) === 1 ? "" : "s"} ${base.data.summary.targetShiftDays > 0 ? "later" : "earlier"}.` : ""}{base.data.summary.added ? ` ${base.data.summary.added} task${base.data.summary.added === 1 ? "" : "s"} added since.` : ""}{base.data.summary.removed ? ` ${base.data.summary.removed} removed since.` : ""}</p>
                    <div className="flex gap-2"><Button size="sm" variant="outline" disabled={saveBase.isPending} onClick={() => window.confirm("Replace the baseline with the current schedule? The old one is lost.") && saveBase.mutate()} data-testid="button-baseline-reset">Reset baseline to now</Button><Button size="sm" variant="outline" disabled={dropBase.isPending} onClick={() => window.confirm("Remove the baseline?") && dropBase.mutate()}>Remove baseline</Button></div>
                  </> : <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" disabled={saveBase.isPending} onClick={() => saveBase.mutate()} data-testid="button-baseline-save">Save baseline</Button><span className="text-muted-foreground">Saves today's schedule so you can see later where tasks slipped.</span></div>}
                </div>
                {p.tasks.some((t) => !t.start && !t.due) ? <p className="mt-2 text-xs text-muted-foreground">Tasks without dates are not drawn. Open one in the Tasks tab to add its dates.</p> : null}
              </TabsContent>
            </Tabs></section>
          <section><h3 className="mb-2 font-semibold">Updates</h3>
            <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); post.mutate(); }}><Textarea rows={2} value={update} onChange={(e) => setUpdate(e.target.value)} placeholder="Write a progress update" aria-label="Progress update" />
              <div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-1.5"><input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} /> Show the requester</label><Button size="sm" disabled={!update.trim() || post.isPending}>Post update</Button></div></form>
            <ul className="mt-2 space-y-2">{p.updates?.map((u) => <li key={u.id} className="rounded border p-2"><div className="text-xs text-muted-foreground">{u.author} · {fmtDate(u.created)} · {u.public ? "Shown to requester" : "Internal"}</div><div className="whitespace-pre-line wrap-anywhere">{u.body}</div></li>)}</ul></section>
          <section><h3 className="mb-2 font-semibold">Linked tickets</h3>
            <ul className="space-y-1">{p.tickets?.map((t) => <li key={t.id} className="flex items-center gap-2"><Link href={`/tickets/${t.id}`} className="text-primary hover:underline">#{t.id}</Link><span className="flex-1 truncate">{t.subject}</span><StatusPill status={t.status} /><Button size="icon" variant="ghost" className="size-7" aria-label="Unlink" onClick={() => unlink.mutate(t.id)}><Trash2 className="size-4" /></Button></li>)}</ul>
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); link.mutate(); }}><Input value={tk} onChange={(e) => setTk(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="Ticket number" aria-label="Ticket number to link" className="w-40" /><Button size="sm" variant="outline" disabled={!tk}>Link ticket</Button></form></section>
          {user?.role === "admin" ? <div><Button variant="outline" size="sm" onClick={() => confirm("Delete this project? Linked tickets stay.") && del.mutate()}><Trash2 /> Delete project</Button></div> : null}
        </div> : null}
      </DialogContent>
    </Dialog>
  );
}

type TL = { id: number; name: string; ownerId: number | null; ownerName: string | null; department: string; status: string; startDate: string | null; targetDate: string | null; progress: number; tasks: { id: number; title: string; start: string | null; end: string | null; done: boolean; pct: number; dependsOn: number | null }[] };
function PortfolioTimeline({ onOpen }: { onOpen: (id: number) => void }) {
  const [owner, setOwner] = useState(""), [dept, setDept] = useState(""), [tasks, setTasks] = useState(true), [zoom, setZoom] = useState<"day" | "week" | "month">("month");
  const q = useQuery<TL[]>({ queryKey: [`/api/projects/timeline?${new URLSearchParams({ ...(owner ? { owner } : {}), ...(dept ? { department: dept } : {}) })}`] });
  const all = useQuery<TL[]>({ queryKey: ["/api/projects/timeline"] }).data ?? [];
  const owners = Array.from(new Map(all.filter((p) => p.ownerId).map((p) => [p.ownerId!, p.ownerName ?? ""])).entries());
  const depts = Array.from(new Set(all.map((p) => p.department).filter(Boolean))).sort();
  const rows: GRow[] = (q.data ?? []).flatMap((p) => {
    const dates = p.tasks.flatMap((t) => [t.start, t.end]).filter(Boolean) as string[];
    const start = p.startDate ?? dates.sort()[0] ?? p.targetDate, end = p.targetDate ?? dates.sort().at(-1) ?? p.startDate;
    return [{ key: `p${p.id}`, label: p.name, start, end, pct: p.progress, group: true } as GRow, ...(tasks ? p.tasks.map((t): GRow => ({ key: `t${p.id}-${t.id}`, label: t.title, start: t.start, end: t.end, done: t.done, pct: t.pct, dependsOn: t.dependsOn ? `t${p.id}-${t.dependsOn}` : null })) : [])];
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <Field id="tl-owner" label="Owner"><select id="tl-owner" className={control} value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Everyone</option>{owners.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Field>
        {depts.length ? <Field id="tl-dept" label="Department"><select id="tl-dept" className={control} value={dept} onChange={(e) => setDept(e.target.value)}><option value="">All departments</option>{depts.map((d) => <option key={d}>{d}</option>)}</select></Field> : null}
        <label className="flex items-center gap-1.5 pb-2"><input type="checkbox" checked={tasks} onChange={(e) => setTasks(e.target.checked)} /> Show tasks</label>
      </div>
      <Gantt rows={rows} zoom={zoom} onZoom={setZoom} onLabel={(k) => k.startsWith("p") && onOpen(Number(k.slice(1)))} empty="No open projects have dates yet. Give a project a start and target date, or add dates to its tasks." />
    </div>
  );
}

export function ProjectsPage() {
  const q = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const agents = useAgents();
  const [open, setOpen] = useState<number | null>(null), [add, setAdd] = useState(false);
  const [f, setF] = useState({ name: "", description: "", ownerId: "", targetDate: "", priority: "normal" });
  const create = useMutation({
    mutationFn: () => api<{ id: number }>("POST", "/api/projects", { name: f.name, description: f.description, ownerId: f.ownerId ? Number(f.ownerId) : null, targetDate: f.targetDate || null, priority: f.priority, status: "planning" }),
    ...useSave(["/api/projects"], () => { setAdd(false); setF({ name: "", description: "", ownerId: "", targetDate: "", priority: "normal" }); }),
  });
  return (
    <div>
      <PageHeader title="Projects" description="Bigger jobs that need tasks, updates and several tickets. Convert a ticket from its page." actions={<Button size="sm" onClick={() => setAdd(true)} data-testid="button-add-project"><Plus /> New project</Button>} />
      <div className="p-4 md:p-6"><Tabs defaultValue="list"><TabsList><TabsTrigger value="list">List</TabsTrigger><TabsTrigger value="timeline" data-testid="tab-portfolio">Timeline</TabsTrigger></TabsList>
      <TabsContent value="timeline"><PortfolioTimeline onOpen={setOpen} /></TabsContent>
      <TabsContent value="list" className="space-y-2">
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !q.data?.length ? <EmptyState icon={<FolderKanban className="size-6" />} title="No projects yet" body="Start one here, or open a ticket and choose Convert to project." /> :
          q.data.map((p) => (
            <button key={p.id} onClick={() => setOpen(p.id)} className="block w-full rounded-md border p-3 text-left hover:bg-muted" data-testid={`row-project-${p.id}`}>
              <div className="flex flex-wrap items-center gap-2"><span className="font-medium wrap-anywhere">{p.name}</span><Pill>{label(p.status)}</Pill><Pill>{cap(p.priority)}</Pill></div>
              <div className="mt-1 text-xs text-muted-foreground">{p.ownerName ?? "No owner"} · {p.targetDate ? `due ${p.targetDate}` : "no target date"} · {p.taskCount ?? 0} tasks</div>
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-muted"><div className="h-full bg-primary" style={{ width: `${p.progress}%` }} /></div>
            </button>
          ))}
      </TabsContent></Tabs></div>
      {open ? <ProjectDetail id={open} onClose={() => setOpen(null)} /> : null}
      <Dialog open={add} onOpenChange={setAdd}><DialogContent>
        <DialogHeader><DialogTitle>New project</DialogTitle><DialogDescription>Add tasks and link tickets after you create it.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field id="np-name" label="Name"><Input id="np-name" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-testid="input-project-name" /></Field>
          <Field id="np-desc" label="Details (optional)"><Textarea id="np-desc" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id="np-owner" label="Owner"><select id="np-owner" className={control} value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}><option value="">Nobody</option>{agents.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
            <Field id="np-pri" label="Priority"><select id="np-pri" className={control} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{PRIORITIES.map((x) => <option key={x} value={x}>{cap(x)}</option>)}</select></Field>
            <Field id="np-due" label="Target date"><Input id="np-due" type="date" value={f.targetDate} onChange={(e) => setF({ ...f, targetDate: e.target.value })} /></Field>
          </div>
          <div><Button disabled={create.isPending}>Create project</Button></div>
        </form>
      </DialogContent></Dialog>
    </div>
  );
}

// ------------------------------------------------------------------ changes
type Change = { id: number; title: string; description: string; risk: string; rollback: string; status: string; requesterName: string | null; approverName: string | null; decisionNote: string; starts: string; ends: string; ticketId: number | null; kind: string; outcome: string; reviewNote: string; maintenanceId: number | null; conflicts: { id: number; title: string }[] };
type Cab = { awaiting: Change[]; upcoming: Change[]; review: Change[]; text: string };
const OUTCOME: Record<string, string> = { successful: "Successful", issues: "Done with issues", backed_out: "Backed out", failed: "Failed" };

function MonthCalendar({ rows }: { rows: Change[] }) {
  const [m, setM] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const first = m.getDay(), days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((first + days) / 7) * 7 }, (_, i) => { const n = i - first + 1; return n >= 1 && n <= days ? n : 0; });
  const on = (n: number) => rows.filter((c) => { const a = new Date(m.getFullYear(), m.getMonth(), n), b = new Date(a.getTime() + 86400000); return Date.parse(c.starts) < b.getTime() && Date.parse(c.ends) > a.getTime() && !["draft", "rejected", "cancelled"].includes(c.status); });
  return (
    <div data-testid="change-calendar">
      <div className="mb-2 flex items-center gap-2"><Button size="sm" variant="outline" onClick={() => setM(new Date(m.getFullYear(), m.getMonth() - 1, 1))}>Previous</Button><strong className="min-w-32 text-center text-sm">{m.toLocaleString([], { month: "long", year: "numeric" })}</strong><Button size="sm" variant="outline" onClick={() => setM(new Date(m.getFullYear(), m.getMonth() + 1, 1))}>Next</Button></div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-md border bg-border text-xs">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="bg-muted p-1 text-center font-medium">{d}</div>)}
        {cells.map((n, i) => <div key={i} className="min-h-16 bg-background p-1">{n ? <><div className="text-muted-foreground">{n}</div>{on(n).map((c) => <div key={c.id} title={`${c.title} (${label(c.status)})`} className={`mt-0.5 truncate rounded px-1 ${c.kind === "emergency" ? "bg-red-600 text-white" : c.conflicts.length ? "bg-amber-200 text-black" : "bg-primary/15"}`}>{c.title}</div>)}</> : null}</div>)}
      </div>
    </div>
  );
}

function CabAgenda() {
  const { toast } = useToast();
  const q = useQuery<Cab>({ queryKey: ["/api/changes/cab"] });
  if (!q.data) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const part = (h: string, rows: Change[]) => <section><h3 className="mb-1 text-sm font-semibold">{h} ({rows.length})</h3>{rows.length ? <ul className="space-y-1 text-sm">{rows.map((c) => <li key={c.id} className="rounded-md border p-2">#{c.id} {c.kind === "emergency" ? <strong className="text-red-600">EMERGENCY </strong> : null}{c.title} <span className="text-xs text-muted-foreground">({c.risk} risk, {new Date(c.starts).toLocaleString()}{c.conflicts.length ? `, overlaps ${c.conflicts.map((x) => "#" + x.id).join(", ")}` : ""})</span></li>)}</ul> : <p className="text-xs text-muted-foreground">None.</p>}</section>;
  return (
    <div className="space-y-4" data-testid="cab-agenda">
      <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(q.data!.text).then(() => toast({ title: "Agenda copied" }))} data-testid="button-copy-agenda">Copy agenda as text</Button>
      {part("Awaiting a decision", q.data.awaiting)}{part("Approved, next 14 days", q.data.upcoming)}{part("Past their window, close with an outcome", q.data.review)}
    </div>
  );
}
const RISK_TONE: Record<string, string> = { low: "", medium: "border-amber-500 text-amber-700 dark:text-amber-300", high: "border-red-500 text-red-700 dark:text-red-300" };

export function ChangesPage() {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  const q = useQuery<Change[]>({ queryKey: ["/api/changes"] });
  const s = useSave(["/api/changes", "/api/changes/cab"]);
  const [add, setAdd] = useState(false), [decide, setDecide] = useState<Change | null>(null), [note, setNote] = useState("");
  const [close, setClose] = useState<{ c: Change; status: "completed" | "failed" } | null>(null), [outcome, setOutcome] = useState("successful"), [rnote, setRnote] = useState("");
  const st = new Date(); st.setHours(st.getHours() + 24, 0, 0, 0);
  const blank = () => ({ title: "", description: "", risk: "low", rollback: "", starts: localInput(st), ends: localInput(new Date(st.getTime() + 2 * 3600000)), ticketId: "", kind: "normal" });
  const [f, setF] = useState(blank());
  const create = useMutation({
    mutationFn: () => api("POST", "/api/changes", { title: f.title, description: f.description, risk: f.risk, kind: f.kind, rollback: f.rollback, starts: new Date(f.starts).toISOString(), ends: new Date(f.ends).toISOString(), ticketId: f.ticketId ? Number(f.ticketId) : null }),
    ...useSave(["/api/changes"], () => { setAdd(false); setF(blank()); }),
  });
  const submit = useMutation({ mutationFn: (id: number) => api("POST", `/api/changes/${id}/submit`), ...s });
  const status = useMutation({ mutationFn: ({ id, status }: { id: number; status: string }) => api("POST", `/api/changes/${id}/status`, { status }), ...s });
  const closeIt = useMutation({ mutationFn: () => api("POST", `/api/changes/${close!.c.id}/status`, { status: close!.status, outcome, reviewNote: rnote }), ...useSave(["/api/changes", "/api/changes/cab"], () => { setClose(null); setRnote(""); }) });
  const publish = useMutation({ mutationFn: (id: number) => api("POST", `/api/changes/${id}/maintenance`), ...s });
  const decision = useMutation({ mutationFn: ({ id, approve }: { id: number; approve: boolean }) => api("POST", `/api/changes/${id}/decision`, { approve, note }), ...useSave(["/api/changes"], () => { setDecide(null); setNote(""); }) });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/changes/${id}`), ...s });
  const rows = q.data ?? [];
  const upcoming = rows.filter((c) => ["submitted", "approved", "scheduled"].includes(c.status) && Date.parse(c.ends) > Date.now()).sort((a, b) => Date.parse(a.starts) - Date.parse(b.starts));
  const row = (c: Change) => (
    <div key={c.id} className="rounded-md border p-3" data-testid={`row-change-${c.id}`}>
      <div className="flex flex-wrap items-center gap-2"><span className="font-medium wrap-anywhere">{c.title}</span><Pill>{label(c.status)}</Pill><Pill tone={RISK_TONE[c.risk]}>{cap(c.risk)} risk</Pill>{c.kind === "emergency" ? <Pill tone="border-red-500 text-red-700 dark:text-red-300">Emergency</Pill> : c.kind === "standard" ? <Pill>Standard</Pill> : null}{c.outcome ? <Pill>{OUTCOME[c.outcome] ?? c.outcome}</Pill> : null}{c.conflicts.length ? <Pill tone="border-red-500 text-red-700 dark:text-red-300"><AlertTriangle className="mr-1 inline size-3" />Overlaps {c.conflicts.length}</Pill> : null}</div>
      <div className="mt-1 text-xs text-muted-foreground">{new Date(c.starts).toLocaleString()} to {new Date(c.ends).toLocaleString()} · {c.requesterName ?? "Unknown"}{c.approverName ? ` · decided by ${c.approverName}` : ""}{c.ticketId ? <> · <Link href={`/tickets/${c.ticketId}`} className="text-primary hover:underline">ticket #{c.ticketId}</Link></> : null}</div>
      {c.conflicts.length ? <div className="mt-1 text-xs">Conflicts with: {c.conflicts.map((x) => `#${x.id} ${x.title}`).join(", ")}</div> : null}
      {c.rollback ? <div className="mt-1 text-xs"><strong>Rollback:</strong> {c.rollback}</div> : null}
      {c.decisionNote ? <div className="mt-1 text-xs"><strong>Decision note:</strong> {c.decisionNote}</div> : null}
      {c.reviewNote ? <div className="mt-1 text-xs"><strong>Review:</strong> {c.reviewNote}</div> : null}
      {c.maintenanceId ? <div className="mt-1 text-xs">Published as a maintenance window.</div> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {c.status === "draft" ? <Button size="sm" onClick={() => submit.mutate(c.id)}>Submit for approval</Button> : null}
        {c.status === "submitted" && isAdmin ? <Button size="sm" onClick={() => { setDecide(c); setNote(""); }}>Review</Button> : null}
        {c.status === "approved" ? <Button size="sm" variant="outline" onClick={() => status.mutate({ id: c.id, status: "scheduled" })}>Mark scheduled</Button> : null}
        {["approved", "scheduled"].includes(c.status) ? <><Button size="sm" variant="outline" onClick={() => { setClose({ c, status: "completed" }); setOutcome("successful"); }} data-testid={`button-complete-${c.id}`}>Completed</Button><Button size="sm" variant="outline" onClick={() => { setClose({ c, status: "failed" }); setOutcome("failed"); }}>Failed</Button>{isAdmin && !c.maintenanceId ? <Button size="sm" variant="outline" onClick={() => publish.mutate(c.id)} data-testid={`button-publish-${c.id}`}>Publish maintenance window</Button> : null}</> : null}
        {["draft", "submitted", "approved", "scheduled"].includes(c.status) ? <Button size="sm" variant="ghost" onClick={() => status.mutate({ id: c.id, status: "cancelled" })}>Cancel</Button> : null}
        {isAdmin ? <Button size="icon" variant="ghost" className="size-8" aria-label="Delete change" onClick={() => confirm("Delete this change record?") && del.mutate(c.id)}><Trash2 className="size-4" /></Button> : null}
      </div>
    </div>
  );
  return (
    <div>
      <PageHeader title="Changes" description="Plan work that could disrupt people, get it approved, and avoid scheduling two changes on top of each other." actions={<Button size="sm" onClick={() => setAdd(true)} data-testid="button-add-change"><Plus /> New change</Button>} />
      <div className="p-4 md:p-6">
        <Tabs defaultValue="calendar">
          <TabsList><TabsTrigger value="calendar">Upcoming</TabsTrigger><TabsTrigger value="month" data-testid="tab-change-calendar">Calendar</TabsTrigger><TabsTrigger value="cab" data-testid="tab-cab">CAB agenda</TabsTrigger><TabsTrigger value="all">All changes</TabsTrigger></TabsList>
          <TabsContent value="month" className="pt-4"><MonthCalendar rows={rows} /></TabsContent>
          <TabsContent value="cab" className="pt-4"><CabAgenda /></TabsContent>
          <TabsContent value="calendar" className="space-y-2 pt-4">{!upcoming.length ? <EmptyState icon={<CalendarClock className="size-6" />} title="Nothing scheduled" body="Submitted and approved changes show here in date order." /> : upcoming.map(row)}</TabsContent>
          <TabsContent value="all" className="space-y-2 pt-4">{q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : rows.length ? rows.map(row) : <p className="text-sm text-muted-foreground">No changes yet.</p>}</TabsContent>
        </Tabs>
      </div>
      <Dialog open={add} onOpenChange={setAdd}><DialogContent className="max-h-[90vh] overflow-auto">
        <DialogHeader><DialogTitle>New change</DialogTitle><DialogDescription>Medium and high risk changes need a rollback plan, and cannot be approved by the person who requested them.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field id="c-title" label="What is changing"><Input id="c-title" required minLength={2} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} data-testid="input-change-title" /></Field>
          <Field id="c-desc" label={f.kind === "emergency" ? "Why is this an emergency" : "Details (optional)"}><Textarea id="c-desc" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2"><Field id="c-start" label="Starts"><Input id="c-start" type="datetime-local" required value={f.starts} onChange={(e) => setF({ ...f, starts: e.target.value })} /></Field><Field id="c-end" label="Ends"><Input id="c-end" type="datetime-local" required value={f.ends} onChange={(e) => setF({ ...f, ends: e.target.value })} /></Field></div>
          <div className="grid gap-3 sm:grid-cols-2"><Field id="c-kind" label="Type"><select id="c-kind" className={control} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} data-testid="select-change-kind"><option value="normal">Normal</option><option value="standard">Standard (routine, pre-approved style)</option><option value="emergency">Emergency (fix now, review after)</option></select></Field><Field id="c-risk" label="Risk"><select id="c-risk" className={control} value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field><Field id="c-ticket" label="Ticket number (optional)"><Input id="c-ticket" inputMode="numeric" value={f.ticketId} onChange={(e) => setF({ ...f, ticketId: e.target.value.replace(/\D/g, "") })} /></Field></div>
          {f.risk !== "low" ? <Field id="c-roll" label="Rollback plan"><Textarea id="c-roll" rows={2} required minLength={5} value={f.rollback} onChange={(e) => setF({ ...f, rollback: e.target.value })} /></Field> : null}
          <div><Button disabled={create.isPending}>Save draft</Button></div>
        </form>
      </DialogContent></Dialog>
      <Dialog open={!!close} onOpenChange={(o) => !o && setClose(null)}><DialogContent>
        <DialogHeader><DialogTitle>How did it go: {close?.c.title}</DialogTitle><DialogDescription>Record the result so the review is on file.</DialogDescription></DialogHeader>
        <select className={control} aria-label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} data-testid="select-outcome">{(close?.status === "failed" ? ["failed", "backed_out"] : ["successful", "issues", "backed_out"]).map((o) => <option key={o} value={o}>{OUTCOME[o]}</option>)}</select>
        <Textarea rows={3} value={rnote} onChange={(e) => setRnote(e.target.value)} placeholder={outcome === "successful" ? "Review note (optional)" : "What went wrong"} aria-label="Review note" data-testid="input-review-note" />
        <div><Button disabled={closeIt.isPending} onClick={() => closeIt.mutate()} data-testid="button-save-outcome">Save and close change</Button></div>
      </DialogContent></Dialog>
      <Dialog open={!!decide} onOpenChange={(o) => !o && setDecide(null)}><DialogContent>
        <DialogHeader><DialogTitle>Review: {decide?.title}</DialogTitle><DialogDescription>{decide ? `${cap(decide.risk)} risk, ${new Date(decide.starts).toLocaleString()}` : ""}</DialogDescription></DialogHeader>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={decide?.kind === "emergency" ? "Note (required for an emergency)" : "Note (optional)"} aria-label="Decision note" />
        <div className="flex gap-2"><Button disabled={decision.isPending} onClick={() => decision.mutate({ id: decide!.id, approve: true })}>Approve</Button><Button variant="outline" disabled={decision.isPending} onClick={() => decision.mutate({ id: decide!.id, approve: false })}>Deny</Button></div>
      </DialogContent></Dialog>
    </div>
  );
}

// ------------------------------------------------------------------ problems
type Problem = { kbArticleId?: number | null; id: number; title: string; description: string; status: string; rootCause: string; workaround: string; ownerName: string | null; ownerId: number | null; tickets: { id: number; subject: string; status: string }[] };
export function ProblemsPage() {
  const q = useQuery<Problem[]>({ queryKey: ["/api/problems"] });
  const agents = useAgents();
  const [add, setAdd] = useState(false), [tk, setTk] = useState<Record<number, string>>({});
  const [f, setF] = useState({ title: "", description: "", ownerId: "", ticketIds: "" });
  const s = useSave(["/api/problems"]);
  const create = useMutation({
    mutationFn: () => api("POST", "/api/problems", { title: f.title, description: f.description, ownerId: f.ownerId ? Number(f.ownerId) : null, ticketIds: f.ticketIds.split(/[\s,#]+/).filter(Boolean).map(Number).filter((n) => n > 0) }),
    ...useSave(["/api/problems"], () => { setAdd(false); setF({ title: "", description: "", ownerId: "", ticketIds: "" }); }),
  });
  const put = useMutation({ mutationFn: ({ p, b }: { p: Problem; b: Partial<Problem> }) => api("PUT", `/api/problems/${p.id}`, { title: p.title, description: p.description, status: p.status, rootCause: p.rootCause, workaround: p.workaround, ownerId: p.ownerId, ...b }), ...s });
  const link = useMutation({ mutationFn: (id: number) => api("POST", `/api/problems/${id}/tickets`, { ticketId: Number(tk[id]) }), ...s });
  const unlink = useMutation({ mutationFn: ({ id, t }: { id: number; t: number }) => api("DELETE", `/api/problems/${id}/tickets/${t}`), ...s });
  const publishKb = useMutation({ mutationFn: (id: number) => api("POST", `/api/problems/${id}/publish-kb`), ...s });
  const [onlyKnown, setOnlyKnown] = useState(false);
  const resolveAll = useMutation({ mutationFn: (id: number) => api("POST", `/api/problems/${id}/resolve-tickets`, {}), ...useSave(["/api/problems", "/api/tickets"]) });
  return (
    <div>
      <PageHeader title="Problems" description="Find the root cause behind repeat tickets. Resolve the problem once, then close every linked ticket." actions={<Button size="sm" onClick={() => setAdd(true)} data-testid="button-add-problem"><Plus /> New problem</Button>} />
      <div className="space-y-2 p-4 md:p-6">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyKnown} onChange={(e) => setOnlyKnown(e.target.checked)} data-testid="filter-known-errors" />Show known errors only</label>
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !q.data?.length ? <EmptyState icon={<AlertTriangle className="size-6" />} title="No problems recorded" body="Open one when the same issue keeps coming back." /> : q.data.filter((p) => !onlyKnown || p.status === "known_error").map((p) => (
          <details key={p.id} className="rounded-md border p-3" data-testid={`row-problem-${p.id}`}>
            <summary className="flex cursor-pointer flex-wrap items-center gap-2"><span className="font-medium wrap-anywhere">{p.title}</span><Pill>{label(p.status)}</Pill><span className="text-xs text-muted-foreground">{p.tickets.length} tickets{p.ownerName ? ` · ${p.ownerName}` : ""}</span></summary>
            <div className="mt-3 grid gap-3 text-sm">
              {p.description ? <p className="whitespace-pre-line wrap-anywhere">{p.description}</p> : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id={`pr-rc-${p.id}`} label="Root cause"><Textarea id={`pr-rc-${p.id}`} rows={2} defaultValue={p.rootCause} onBlur={(e) => e.target.value !== p.rootCause && put.mutate({ p, b: { rootCause: e.target.value } })} /></Field>
                <Field id={`pr-wa-${p.id}`} label="Workaround"><Textarea id={`pr-wa-${p.id}`} rows={2} defaultValue={p.workaround} onBlur={(e) => e.target.value !== p.workaround && put.mutate({ p, b: { workaround: e.target.value } })} /></Field>
              </div>
              <div className="flex flex-wrap items-center gap-2"><Label htmlFor={`pr-st-${p.id}`}>Status</Label><select id={`pr-st-${p.id}`} className={control + " w-auto"} value={p.status} onChange={(e) => put.mutate({ p, b: { status: e.target.value } })}><option value="investigating">Investigating</option><option value="known_error">Known error</option><option value="resolved">Resolved</option></select>
                <Button size="sm" variant="outline" disabled={!p.workaround || !!p.kbArticleId} title={!p.workaround ? "Write a workaround first" : undefined} onClick={() => publishKb.mutate(p.id)} data-testid={`button-kb-${p.id}`}>{p.kbArticleId ? "KB draft saved" : "Save workaround to knowledge base"}</Button>
                <Button size="sm" variant="outline" disabled={p.status !== "resolved"} title={p.status !== "resolved" ? "Set the status to Resolved first" : undefined} onClick={() => confirm(`Resolve and close the ${p.tickets.length} open linked tickets? Requesters get a reply.`) && resolveAll.mutate(p.id)}>Resolve linked tickets</Button></div>
              <ul className="space-y-1">{p.tickets.map((t) => <li key={t.id} className="flex items-center gap-2"><Link href={`/tickets/${t.id}`} className="text-primary hover:underline">#{t.id}</Link><span className="flex-1 truncate">{t.subject}</span><StatusPill status={t.status} /><Button size="icon" variant="ghost" className="size-7" aria-label="Unlink" onClick={() => unlink.mutate({ id: p.id, t: t.id })}><Trash2 className="size-4" /></Button></li>)}</ul>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); link.mutate(p.id); }}><Input className="w-40" inputMode="numeric" placeholder="Ticket number" aria-label="Ticket number to link" value={tk[p.id] ?? ""} onChange={(e) => setTk({ ...tk, [p.id]: e.target.value.replace(/\D/g, "") })} /><Button size="sm" variant="outline" disabled={!tk[p.id]}>Link ticket</Button></form>
            </div>
          </details>
        ))}
      </div>
      <Dialog open={add} onOpenChange={setAdd}><DialogContent>
        <DialogHeader><DialogTitle>New problem</DialogTitle><DialogDescription>Link the tickets it explains. You can add more later.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field id="pb-title" label="What keeps happening"><Input id="pb-title" required minLength={2} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} data-testid="input-problem-title" /></Field>
          <Field id="pb-desc" label="Details (optional)"><Textarea id="pb-desc" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2"><Field id="pb-owner" label="Owner"><select id="pb-owner" className={control} value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}><option value="">Nobody</option>{agents.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field><Field id="pb-t" label="Ticket numbers"><Input id="pb-t" placeholder="12, 15, 18" value={f.ticketIds} onChange={(e) => setF({ ...f, ticketIds: e.target.value })} /></Field></div>
          <div><Button disabled={create.isPending}>Create problem</Button></div>
        </form>
      </DialogContent></Dialog>
    </div>
  );
}

// ------------------------------------------------------------------ contracts
type Contract = { id: number; vendor: string; name: string; kind: string; renews: string; costCents: number; noticeDays: number; ownerName: string | null; notes: string; assetTag: string; daysLeft: number };
export function ContractsPage() {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  const q = useQuery<Contract[]>({ queryKey: ["/api/contracts"] });
  const [edit, setEdit] = useState<(Omit<Contract, "id" | "ownerName" | "daysLeft" | "costCents"> & { id?: number; dollars: string }) | null>(null);
  const blank = () => ({ vendor: "", name: "", kind: "contract", renews: "", dollars: "", noticeDays: 60, notes: "", assetTag: "" });
  const save = useMutation({
    mutationFn: () => { const b = { vendor: edit!.vendor, name: edit!.name, kind: edit!.kind, renews: edit!.renews, costCents: Math.round(Number(edit!.dollars || 0) * 100), noticeDays: edit!.noticeDays, notes: edit!.notes, assetTag: edit!.assetTag }; return edit!.id ? api("PUT", `/api/contracts/${edit!.id}`, b) : api("POST", "/api/contracts", b); },
    ...useSave(["/api/contracts"], () => setEdit(null)),
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/contracts/${id}`), ...useSave(["/api/contracts"]) });
  const set = (p: Partial<NonNullable<typeof edit>>) => setEdit((e) => (e ? { ...e, ...p } : e));
  const tone = (c: Contract) => (c.daysLeft < 0 ? "border-red-500 text-red-700 dark:text-red-300" : c.daysLeft <= c.noticeDays ? "border-amber-500 text-amber-700 dark:text-amber-300" : "");
  return (
    <div>
      <PageHeader title="Contracts and renewals" description="Warranties, licenses and support agreements. Teams is alerted when a renewal notice date arrives." actions={isAdmin ? <Button size="sm" onClick={() => setEdit(blank())} data-testid="button-add-contract"><Plus /> Add</Button> : undefined} />
      <div className="space-y-2 p-4 md:p-6">
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !q.data?.length ? <EmptyState icon={<CalendarClock className="size-6" />} title="No contracts yet" body="Add the agreements you renew each year so nothing lapses." /> : q.data.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3" data-testid={`row-contract-${c.id}`}>
            <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="font-medium wrap-anywhere">{c.vendor}: {c.name}</span><Pill>{cap(c.kind)}</Pill><Pill tone={tone(c)}>{c.daysLeft < 0 ? `Expired ${-c.daysLeft} days ago` : `Renews in ${c.daysLeft} days`}</Pill></div>
              <div className="text-xs text-muted-foreground">{c.renews} · {usd(c.costCents)} · notice {c.noticeDays} days{c.ownerName ? ` · ${c.ownerName}` : ""}{c.assetTag ? ` · asset ${c.assetTag}` : ""}</div>{c.notes ? <div className="mt-1 text-xs wrap-anywhere">{c.notes}</div> : null}</div>
            {isAdmin ? <><Button size="sm" variant="outline" onClick={() => setEdit({ id: c.id, vendor: c.vendor, name: c.name, kind: c.kind, renews: c.renews, dollars: String(c.costCents / 100), noticeDays: c.noticeDays, notes: c.notes, assetTag: c.assetTag })}>Edit</Button><Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Delete ${c.name}?`) && del.mutate(c.id)}><Trash2 className="size-4" /></Button></> : null}
          </div>))}
      </div>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}><DialogContent className="max-h-[90vh] overflow-auto">
        <DialogHeader><DialogTitle>{edit?.id ? "Edit contract" : "Add contract"}</DialogTitle><DialogDescription>Enter the renewal date and how many days of notice you need.</DialogDescription></DialogHeader>
        {edit ? <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2"><Field id="k-vendor" label="Vendor"><Input id="k-vendor" required value={edit.vendor} onChange={(e) => set({ vendor: e.target.value })} data-testid="input-contract-vendor" /></Field><Field id="k-name" label="Name"><Input id="k-name" required value={edit.name} onChange={(e) => set({ name: e.target.value })} /></Field></div>
          <div className="grid gap-3 sm:grid-cols-2"><Field id="k-kind" label="Type"><select id="k-kind" className={control} value={edit.kind} onChange={(e) => set({ kind: e.target.value })}><option value="contract">Contract</option><option value="warranty">Warranty</option><option value="license">License</option><option value="support">Support</option></select></Field><Field id="k-renews" label="Renews on"><Input id="k-renews" type="date" required value={edit.renews} onChange={(e) => set({ renews: e.target.value })} /></Field></div>
          <div className="grid gap-3 sm:grid-cols-3"><Field id="k-cost" label="Yearly cost ($)"><Input id="k-cost" inputMode="decimal" value={edit.dollars} onChange={(e) => set({ dollars: e.target.value })} /></Field><Field id="k-notice" label="Notice days"><Input id="k-notice" type="number" min={0} max={365} value={edit.noticeDays} onChange={(e) => set({ noticeDays: Number(e.target.value) })} /></Field><Field id="k-tag" label="Asset tag (optional)"><Input id="k-tag" value={edit.assetTag} onChange={(e) => set({ assetTag: e.target.value })} /></Field></div>
          <Field id="k-notes" label="Notes (optional)"><Textarea id="k-notes" rows={2} value={edit.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
          <div><Button disabled={save.isPending}>Save</Button></div>
        </form> : null}
      </DialogContent></Dialog>
    </div>
  );
}
