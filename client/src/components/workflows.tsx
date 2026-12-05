import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle, CircleDashed, CircleSlash, GitBranch, Plus, Trash2, ArrowUp, ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { PageHeader } from "@/components/common";

export type WorkflowStep = { stage: number; title: string; team: string; instructions: string; dueDays?: number | null };
export type WorkflowKind = "" | "onboarding" | "offboarding";
export type WorkflowTemplate = { id: number; name: string; description: string; active: boolean; portal: boolean; autoResolve: boolean; kind?: WorkflowKind; steps: WorkflowStep[]; updated?: string };
export type PersonDraft = { name: string; email: string; date: string; supervisor: string };
export const blankPerson: PersonDraft = { name: "", email: "", date: "", supervisor: "" };
/** What to send to the server, or null while the required fields are still empty. */
export const personPayload = (p: PersonDraft) => (p.name.trim().length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? { name: p.name.trim(), email: p.email.trim(), date: p.date, supervisor: p.supervisor.trim() } : null);
const dayWord = (d: string) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });

/** The few fields an onboarding or offboarding checklist needs. */
export function WorkflowPersonFields({ kind, value, onChange, idPrefix = "wf" }: { kind: WorkflowKind; value: PersonDraft; onChange: (v: PersonDraft) => void; idPrefix?: string }) {
  const off = kind === "offboarding";
  const set = (k: keyof PersonDraft) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-2" data-testid="workflow-person-fields">
      <label className="grid gap-1 text-sm font-medium" htmlFor={`${idPrefix}-name`}>Employee name
        <Input id={`${idPrefix}-name`} required maxLength={120} value={value.name} onChange={set("name")} data-testid="input-person-name" />
      </label>
      <label className="grid gap-1 text-sm font-medium" htmlFor={`${idPrefix}-date`}>{off ? "Last day" : "First day"}
        <Input id={`${idPrefix}-date`} type="date" required value={value.date} onChange={set("date")} data-testid="input-person-date" />
      </label>
      <label className="grid gap-1 text-sm font-medium" htmlFor={`${idPrefix}-sup`}>Supervisor (optional)
        <Input id={`${idPrefix}-sup`} maxLength={120} value={value.supervisor} onChange={set("supervisor")} data-testid="input-person-supervisor" />
      </label>
      {off ? (
        <label className="grid gap-1 text-sm font-medium" htmlFor={`${idPrefix}-email`}>Employee email (optional)
          <Input id={`${idPrefix}-email`} type="email" maxLength={200} value={value.email} onChange={set("email")} placeholder="Lists their equipment" data-testid="input-person-email" />
        </label>
      ) : null}
    </div>
  );
}
type Task = { due?: string | null; overdue?: boolean; id: number; stage: number; title: string; instructions: string; team: string; status: string; note: string; assigneeId: number | null; assigneeName: string | null; doneBy: string | null; doneAt: string | null; openedAt: string | null };
type Run = { person?: string; eventDate?: string | null; supervisor?: string; id: number; name: string; status: string; startedBy: string; created: string; completed: string | null; autoResolve: boolean; tasks: Task[] };
type Settings = { supportTeams: { name: string; members: number[] }[] };

const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : "");
const STATUS: Record<string, { label: string; icon: JSX.Element; cls: string }> = {
  open: { label: "Ready", icon: <Circle className="size-4" />, cls: "text-primary" },
  waiting: { label: "Waiting", icon: <CircleDashed className="size-4" />, cls: "text-muted-foreground" },
  done: { label: "Done", icon: <CheckCircle2 className="size-4" />, cls: "text-emerald-700 dark:text-emerald-400" },
  skipped: { label: "Skipped", icon: <CircleSlash className="size-4" />, cls: "text-muted-foreground" },
  cancelled: { label: "Cancelled", icon: <CircleSlash className="size-4" />, cls: "text-muted-foreground" },
};

function invalidateAll(ticket?: number) {
  if (ticket) {
    queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticket}/workflows`] });
    queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticket}`] });
  }
  queryClient.invalidateQueries({ queryKey: ["/api/workflow-tasks"] });
  queryClient.invalidateQueries({ queryKey: ["/api/workflow-upcoming"] });
  queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
  queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
}

// ---------- Ticket panel ----------
export function TicketWorkflows({ ticket, assigneeId }: { ticket: number; assigneeId: number | null }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const path = `/api/tickets/${ticket}/workflows`;
  const runs = useQuery<Run[]>({ queryKey: [path], refetchInterval: 20000 });
  const templates = useQuery<WorkflowTemplate[]>({ queryKey: ["/api/workflows"] });
  const settings = useQuery<Settings>({ queryKey: ["/api/settings"] });
  const [choice, setChoice] = useState("");
  const [person, setPerson] = useState<PersonDraft>(blankPerson);
  const [noteFor, setNoteFor] = useState<{ id: number; action: "complete" | "skip" | "reopen" } | null>(null);
  const [text, setText] = useState("");
  const chosen = (templates.data ?? []).find((t) => String(t.id) === choice);
  const onError = (e: Error) => toast({ title: "Workflow not updated", description: e.message, variant: "destructive" });
  const start = useMutation({
    mutationFn: () => api("POST", path, { templateId: Number(choice), ...(chosen?.kind ? { person: personPayload(person) } : {}) }),
    onSuccess: () => { setChoice(""); setPerson(blankPerson); invalidateAll(ticket); toast({ title: "Workflow started" }); },
    onError,
  });
  const act = useMutation({
    mutationFn: (v: { id: number; action: string; note?: string; assigneeId?: number | null }) => api("POST", `/api/workflow-tasks/${v.id}`, v),
    onSuccess: () => { setNoteFor(null); setText(""); invalidateAll(ticket); },
    onError,
  });
  const cancel = useMutation({
    mutationFn: (run: number) => api("POST", `${path}/${run}/cancel`, {}),
    onSuccess: () => invalidateAll(ticket),
    onError,
  });

  const running = runs.data?.find((r) => r.status === "Running");
  const past = runs.data?.filter((r) => r.status !== "Running") ?? [];
  const mine = new Set((settings.data?.supportTeams ?? []).filter((t) => t.members.includes(user?.id ?? -1)).map((t) => t.name));
  const isAdmin = user?.role === "admin";
  const canAct = (t: Task) => isAdmin || mine.has(t.team) || t.assigneeId === user?.id;
  const available = (templates.data ?? []).filter((t) => t.active);

  const runView = (r: Run) => {
    const finished = r.tasks.filter((t) => t.status === "done" || t.status === "skipped").length;
    const stages = Array.from(new Set(r.tasks.map((t) => t.stage)));
    return (
      <div key={r.id} className="space-y-3" data-testid={`workflow-run-${r.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-medium">{r.name}</div>
            <p className="text-xs text-muted-foreground">
              {r.status === "Running" ? `${finished} of ${r.tasks.length} steps finished` : `${r.status} ${when(r.completed)}`} · started by {r.startedBy} {when(r.created)}
            </p>
            {r.person ? <p className="text-xs" data-testid="workflow-person">{r.person}{r.eventDate ? ` · ${dayWord(r.eventDate)}` : ""}{r.supervisor ? ` · supervisor ${r.supervisor}` : ""}</p> : null}
          </div>
          {r.status === "Running" && (isAdmin || assigneeId === user?.id) ? (
            <Button size="sm" variant="ghost" onClick={() => { if (confirm("Cancel this workflow? Open and waiting steps will be cancelled.")) cancel.mutate(r.id); }} data-testid="button-cancel-workflow">
              Cancel workflow
            </Button>
          ) : null}
        </div>
        {r.status === "Running" ? (
          <div className="h-1.5 overflow-hidden rounded bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={r.tasks.length} aria-valuenow={finished} aria-label="Workflow progress">
            <div className="h-full bg-primary transition-all" style={{ width: `${(finished / Math.max(1, r.tasks.length)) * 100}%` }} />
          </div>
        ) : null}
        {stages.map((stage, i) => (
          <div key={stage} className="space-y-1.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stage {i + 1}</h4>
            {r.tasks.filter((t) => t.stage === stage).map((t) => {
              const st = STATUS[t.status] ?? STATUS.waiting;
              return (
                <div key={t.id} className="rounded-md border p-2.5 text-sm" data-testid={`workflow-task-${t.id}`}>
                  <div className="flex items-start gap-2">
                    <span className={`mt-0.5 ${st.cls}`} aria-label={st.label}>{st.icon}</span>
                    <div className="min-w-0 flex-1">
                      <div className="break-words font-medium">{t.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {t.team} · {st.label}
                        {t.assigneeName ? ` · ${t.assigneeName}` : ""}
                        {t.doneBy ? ` · ${t.doneBy} ${when(t.doneAt)}` : ""}
                        {t.due && (t.status === "open" || t.status === "waiting") ? <span className={t.overdue ? " font-semibold text-destructive" : ""}> · {t.overdue ? "Overdue, was due" : "Due"} {dayWord(t.due)}</span> : null}
                      </div>
                      {t.instructions ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{t.instructions}</p> : null}
                      {t.note ? <p className="mt-1 whitespace-pre-wrap text-xs">Note: {t.note}</p> : null}
                    </div>
                  </div>
                  {r.status === "Running" && canAct(t) ? (
                    noteFor?.id === t.id ? (
                      <form
                        className="mt-2 space-y-2"
                        onSubmit={(e) => { e.preventDefault(); act.mutate({ id: t.id, action: noteFor.action, note: text }); }}
                      >
                        <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} required={noteFor.action === "skip"}
                          placeholder={noteFor.action === "skip" ? "Why is this step not needed?" : "Optional note, e.g. username or asset tag"} data-testid="input-task-note" />
                        <div className="flex gap-2">
                          <Button size="sm" type="submit" disabled={act.isPending} data-testid="button-task-confirm">
                            {noteFor.action === "complete" ? "Mark done" : noteFor.action === "skip" ? "Skip step" : "Reopen step"}
                          </Button>
                          <Button size="sm" type="button" variant="ghost" onClick={() => setNoteFor(null)}>Cancel</Button>
                        </div>
                      </form>
                    ) : (
                      <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
                        {t.status === "open" ? (
                          <>
                            <Button size="sm" onClick={() => { setText(""); setNoteFor({ id: t.id, action: "complete" }); }} data-testid={`button-task-done-${t.id}`}>Mark done</Button>
                            <Button size="sm" variant="outline" onClick={() => { setText(""); setNoteFor({ id: t.id, action: "skip" }); }} data-testid={`button-task-skip-${t.id}`}>Skip</Button>
                            {t.assigneeId !== user?.id ? (
                              <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: t.id, action: "assign", assigneeId: user!.id })} data-testid={`button-task-take-${t.id}`}>Take it</Button>
                            ) : null}
                          </>
                        ) : null}
                        {t.status === "done" || t.status === "skipped" ? (
                          <Button size="sm" variant="ghost" onClick={() => { setText(""); setNoteFor({ id: t.id, action: "reopen" }); }} data-testid={`button-task-reopen-${t.id}`}>Reopen</Button>
                        ) : null}
                      </div>
                    )
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  return (
    <section className="space-y-3 rounded-md border p-4" aria-label="Workflow" data-testid="section-workflow">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><GitBranch className="size-4" /> Workflow</h2>
      {runs.error ? <p role="alert" className="text-sm text-destructive">{runs.error.message}</p> : null}
      {running ? runView(running) : (
        <div className="flex flex-wrap gap-2">
          <select className={`${control} max-w-xs`} value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Workflow to start" data-testid="select-start-workflow">
            <option value="">Choose a workflow</option>
            {available.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {chosen?.kind ? <div className="w-full"><WorkflowPersonFields kind={chosen.kind} value={person} onChange={setPerson} idPrefix="tw" /></div> : null}
          <Button size="sm" variant="outline" disabled={!choice || start.isPending || (!!chosen?.kind && !personPayload(person))} onClick={() => start.mutate()} data-testid="button-start-workflow">Start workflow</Button>
          {!available.length && templates.isSuccess ? <p className="w-full text-xs text-muted-foreground">No workflows yet. An admin can add them under Workspace, Workflows.</p> : null}
        </div>
      )}
      {past.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Previous workflows ({past.length})</summary>
          <div className="mt-3 space-y-4">{past.map(runView)}</div>
        </details>
      ) : null}
    </section>
  );
}

// ---------- Team tasks page ----------
type OpenTask = { due?: string | null; overdue?: boolean; person?: string; id: number; ticket: number; title: string; team: string; stage: number; workflow: string; subject: string; priority: string; assignee: number | null; assigneeName: string | null; openedAt: string };
type Coming = { run: number; ticket: number; workflow: string; person: string; supervisor: string; eventDate: string; kind: string; total: number; finished: number; late: number };
/** Onboarding and offboarding checklists in progress, soonest date first. */
function Upcoming() {
  const q = useQuery<Coming[]>({ queryKey: ["/api/workflow-upcoming"], refetchInterval: 60000 });
  if (!q.data?.length) return null;
  return (
    <section className="space-y-1 rounded-md border p-3" data-testid="workflow-upcoming">
      <h2 className="text-sm font-semibold">Coming up</h2>
      <ul className="divide-y text-sm">
        {q.data.map((c) => (
          <li key={c.run}>
            <Link href={`/tickets/${c.ticket}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 hover:bg-muted">
              <span className="w-16 text-xs font-medium">{dayWord(c.eventDate)}</span>
              <span className="font-medium">{c.person}</span>
              <span className="text-xs text-muted-foreground">{c.kind === "offboarding" ? "Last day" : c.kind === "onboarding" ? "First day" : c.workflow} · {c.finished} of {c.total} steps{c.supervisor ? ` · ${c.supervisor}` : ""}</span>
              {c.late ? <span className="text-xs font-semibold text-destructive">{c.late} overdue</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TeamTasksPage() {
  const { user } = useAuth();
  const q = useQuery<{ teams: string[]; tasks: OpenTask[] }>({ queryKey: ["/api/workflow-tasks"], refetchInterval: 20000 });
  const [team, setTeam] = useState("all");
  const tasks = (q.data?.tasks ?? []).filter((t) => team === "all" || (team === "me" ? t.assignee === user?.id : t.team === team));
  return (
    <div>
      <PageHeader title="Team tasks" description="Workflow steps that are ready for your teams. Open the ticket to mark a step done or skip it." />
      <div className="space-y-3 p-4 md:p-6">
        <div className="flex flex-wrap gap-1.5">
          {["all", "me", ...(q.data?.teams ?? [])].map((t) => (
            <Button key={t} size="sm" variant={team === t ? "default" : "outline"} onClick={() => setTeam(t)} data-testid={`button-taskfilter-${t}`}>
              {t === "all" ? "All my teams" : t === "me" ? "Assigned to me" : t}
            </Button>
          ))}
        </div>
        <Upcoming />
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading tasks...</p> : null}
        {q.error ? <p role="alert" className="text-sm text-destructive">{q.error.message}</p> : null}
        {q.data && !q.data.teams.length ? <p className="rounded-md border p-4 text-sm">You are not on a support team yet. An admin can add you under Settings, Support teams.</p> : null}
        {q.data && q.data.teams.length > 0 && !tasks.length ? <p className="rounded-md border p-4 text-sm">No workflow steps are waiting on you.</p> : null}
        <div className="divide-y rounded-md border">
          {tasks.map((t) => (
            <Link key={t.id} href={`/tickets/${t.ticket}`} className="block p-3 hover:bg-muted" data-testid={`link-task-${t.id}`}>
              <div className="font-medium">{t.title}</div>
              <div className="text-xs text-muted-foreground">
                #{t.ticket} {t.subject} · {t.workflow}{t.person ? ` for ${t.person}` : ""} · {t.team}{t.assigneeName ? ` · ${t.assigneeName}` : " · Unclaimed"} · ready {when(t.openedAt)}
                {t.due ? <span className={t.overdue ? " font-semibold text-destructive" : ""}> · {t.overdue ? "Overdue, was due" : "Due"} {dayWord(t.due)}</span> : null}
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------- Template editor ----------
const blank: WorkflowTemplate = { id: 0, name: "", description: "", active: true, portal: false, autoResolve: true, kind: "", steps: [{ stage: 1, title: "", team: "", instructions: "", dueDays: null }] };

export function WorkflowsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isAdmin = user?.role === "admin";
  const list = useQuery<WorkflowTemplate[]>({ queryKey: ["/api/workflows"] });
  const settings = useQuery<Settings>({ queryKey: ["/api/settings"] });
  const teams = (settings.data?.supportTeams ?? []).map((t) => t.name);
  const [edit, setEdit] = useState<WorkflowTemplate | null>(null);
  useEffect(() => { if (edit && !edit.steps.length) setEdit({ ...edit, steps: [{ ...blank.steps[0] }] }); }, [edit]);

  const save = useMutation({
    mutationFn: (t: WorkflowTemplate) => {
      const { id, updated: _u, ...body } = t;
      return api(id ? "PUT" : "POST", id ? `/api/workflows/${id}` : "/api/workflows", body);
    },
    onSuccess: () => { setEdit(null); queryClient.invalidateQueries({ queryKey: ["/api/workflows"] }); toast({ title: "Workflow saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => api("DELETE", `/api/workflows/${id}`),
    onSuccess: () => { setEdit(null); queryClient.invalidateQueries({ queryKey: ["/api/workflows"] }); toast({ title: "Workflow deleted" }); },
    onError: (e: Error) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }),
  });

  if (edit) {
    const setStep = (i: number, patch: Partial<WorkflowStep>) => setEdit({ ...edit, steps: edit.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
    const move = (i: number, d: number) => {
      const steps = [...edit.steps];
      const j = i + d;
      if (j < 0 || j >= steps.length) return;
      [steps[i], steps[j]] = [steps[j], steps[i]];
      setEdit({ ...edit, steps });
    };
    const maxStage = Math.max(1, ...edit.steps.map((s) => s.stage));
    return (
      <div>
        <PageHeader title={edit.id ? `Edit ${edit.name}` : "New workflow"} description="Steps in the same stage run at the same time. The next stage opens when every step in the current one is done or skipped." />
        <form className="max-w-4xl space-y-5 p-4 md:p-6" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
          <label className="grid gap-1.5 text-sm font-medium">Name
            <Input required maxLength={120} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Employee onboarding" data-testid="input-workflow-name" />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">Description
            <Textarea rows={2} maxLength={500} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} placeholder="What the requester should include, for example name, title and start date" data-testid="input-workflow-description" />
          </label>
          <label className="grid max-w-sm gap-1.5 text-sm font-medium">Type
            <select className={control} value={edit.kind ?? ""} onChange={(e) => setEdit({ ...edit, kind: e.target.value as WorkflowKind })} data-testid="select-workflow-kind">
              <option value="">General checklist</option>
              <option value="onboarding">Onboarding (asks for name and first day)</option>
              <option value="offboarding">Offboarding (asks for name and last day, lists equipment and access)</option>
            </select>
          </label>
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <label className="flex items-center gap-2"><Switch checked={edit.active} onCheckedChange={(v) => setEdit({ ...edit, active: v })} data-testid="switch-workflow-active" /> Available to start</label>
            <label className="flex items-center gap-2"><Switch checked={edit.portal} onCheckedChange={(v) => setEdit({ ...edit, portal: v })} data-testid="switch-workflow-portal" /> Offer on the request portal</label>
            <label className="flex items-center gap-2"><Switch checked={edit.autoResolve} onCheckedChange={(v) => setEdit({ ...edit, autoResolve: v })} data-testid="switch-workflow-resolve" /> Resolve ticket when finished</label>
          </div>
          <div className="space-y-2">
            <h2 className="text-sm font-semibold">Steps</h2>
            {edit.steps.map((s, i) => (
              <div key={i} className="space-y-2 rounded-md border p-3" data-testid={`row-step-${i}`}>
                <div className="grid gap-2 sm:grid-cols-[7rem_1fr_14rem]">
                  <label className="grid gap-1 text-xs font-medium">Stage
                    <select className={control} value={s.stage} onChange={(e) => setStep(i, { stage: Number(e.target.value) })} data-testid={`select-step-stage-${i}`}>
                      {Array.from({ length: Math.min(20, maxStage + 1) }, (_, n) => n + 1).map((n) => <option key={n} value={n}>Stage {n}</option>)}
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs font-medium">Step
                    <Input required maxLength={200} value={s.title} onChange={(e) => setStep(i, { title: e.target.value })} placeholder="Create the user account" data-testid={`input-step-title-${i}`} />
                  </label>
                  <label className="grid gap-1 text-xs font-medium">Team
                    <select required className={control} value={s.team} onChange={(e) => setStep(i, { team: e.target.value })} data-testid={`select-step-team-${i}`}>
                      <option value="" disabled>Choose a team</option>
                      {Array.from(new Set([...teams, ...(s.team ? [s.team] : [])])).map((t) => <option key={t} value={t}>{t}{teams.includes(t) ? "" : " (removed)"}</option>)}
                    </select>
                  </label>
                </div>
                {edit.kind ? (
                  <label className="grid max-w-xs gap-1 text-xs font-medium">Due, days from the {edit.kind === "offboarding" ? "last" : "first"} day (negative is before)
                    <Input type="number" min={-60} max={60} value={s.dueDays ?? ""} onChange={(e) => setStep(i, { dueDays: e.target.value === "" ? null : Number(e.target.value) })} placeholder="No due date" data-testid={`input-step-due-${i}`} />
                  </label>
                ) : null}
                <Textarea rows={2} maxLength={2000} value={s.instructions} onChange={(e) => setStep(i, { instructions: e.target.value })} placeholder="Instructions for the team (optional)" data-testid={`input-step-instructions-${i}`} />
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move step up"><ArrowUp className="size-4" /></Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => move(i, 1)} disabled={i === edit.steps.length - 1} aria-label="Move step down"><ArrowDown className="size-4" /></Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEdit({ ...edit, steps: edit.steps.filter((_, j) => j !== i) })} disabled={edit.steps.length === 1} aria-label="Remove step"><Trash2 className="size-4" /></Button>
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setEdit({ ...edit, steps: [...edit.steps, { stage: edit.steps[edit.steps.length - 1]?.stage ?? 1, title: "", team: "", instructions: "", dueDays: null }] })} data-testid="button-add-step">
              <Plus className="size-4" /> Add step
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending} data-testid="button-save-workflow">{save.isPending ? "Saving..." : "Save workflow"}</Button>
            <Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
            {edit.id ? (
              <Button type="button" variant="ghost" className="text-destructive" onClick={() => { if (confirm(`Delete ${edit.name}? Tickets already using it are not affected.`)) del.mutate(edit.id); }} data-testid="button-delete-workflow">Delete</Button>
            ) : null}
          </div>
        </form>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Workflows"
        description="Reusable checklists for requests that several teams handle, like onboarding and offboarding"
        actions={isAdmin ? <Button size="sm" onClick={() => setEdit(structuredClone(blank))} data-testid="button-new-workflow"><Plus className="size-4" /> New workflow</Button> : undefined}
      />
      <div className="max-w-4xl space-y-3 p-4 md:p-6">
        {list.isLoading ? <p className="text-sm text-muted-foreground">Loading workflows...</p> : null}
        {list.data && !list.data.length ? <p className="rounded-md border p-4 text-sm">No workflows yet.</p> : null}
        {list.data?.map((w) => {
          const stages = Array.from(new Set(w.steps.map((s) => s.stage))).sort((a, b) => a - b);
          return (
            <div key={w.id} className="space-y-2 rounded-md border p-4" data-testid={`card-workflow-${w.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{w.name}</h2>
                  {w.description ? <p className="text-sm text-muted-foreground">{w.description}</p> : null}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {w.steps.length} steps · {stages.length} stages · {w.active ? "Available" : "Turned off"}{w.portal ? " · On portal" : ""}{w.autoResolve ? " · Resolves ticket when finished" : ""}{w.kind ? ` · ${w.kind === "onboarding" ? "Onboarding" : "Offboarding"}` : ""}
                  </p>
                </div>
                {isAdmin ? <Button size="sm" variant="outline" onClick={() => setEdit(structuredClone(w))} data-testid={`button-edit-workflow-${w.id}`}>Edit</Button> : null}
              </div>
              <ol className="space-y-1 text-sm">
                {stages.map((st, i) => (
                  <li key={st}>
                    <span className="font-medium">Stage {i + 1}:</span>{" "}
                    {w.steps.filter((s) => s.stage === st).map((s) => `${s.title} (${s.team})`).join("; ")}
                  </li>
                ))}
              </ol>
            </div>
          );
        })}
      </div>
    </div>
  );
}
