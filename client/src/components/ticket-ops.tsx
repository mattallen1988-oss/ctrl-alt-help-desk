import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BookOpen, FolderKanban, Gavel, HardDrive, Receipt, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { DiagnosticsPanel } from "@/components/diagnostics-panel";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
type Ticket = { id: number; subject: string; requesterEmail?: string | null; assetId?: number | null; assetTag?: string | null; mergedInto?: number | null };

export function TicketOps({ ticket, snipeit }: { ticket: Ticket; snipeit: boolean }) {
  const { user } = useAuth(); const isAdmin = user?.role === "admin";
  const { toast } = useToast();
  const id = ticket.id;
  const fail = (e: Error) => toast({ title: "That did not work", description: clean(e.message), variant: "destructive" });
  const project = useQuery<{ id: number; name: string; status: string } | null>({ queryKey: [`/api/tickets/${id}/project`] });
  const problems = useQuery<{ id: number; title: string; status: string; workaround: string }[]>({ queryKey: [`/api/tickets/${id}/problems`] });
  const makeProblem = useMutation({
    mutationFn: () => api("POST", "/api/problems", { title: ticket.subject.slice(0, 150), ticketIds: [id] }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/problems`] }); queryClient.invalidateQueries({ queryKey: ["/api/problems"] }); toast({ title: "Problem record created", description: "Add the root cause and workaround on the Problems page." }); },
    onError: fail,
  });
  const costs = useQuery<{ id: number; cents: number; note: string; byName: string; category?: string }[]>({ queryKey: [`/api/tickets/${id}/costs`] });
  const hold = useQuery<{ reason: string; heldBy: string } | null>({ queryKey: [`/api/tickets/${id}/hold`] });
  const labels = useQuery<{ id: number; name: string; type: string }[]>({ queryKey: ["/api/snipeit/status-labels"], enabled: snipeit && !!ticket.assetId });
  const [conv, setConv] = useState(false), [name, setName] = useState(ticket.subject), [due, setDue] = useState("");
  const [workflow, setWorkflow] = useState("");
  const workflows = useQuery<{ id: number; name: string; active: boolean }[]>({ queryKey: ["/api/workflows"], enabled: conv, retry: false });
  const [dollars, setDollars] = useState(""), [note, setNote] = useState(""), [cat, setCat] = useState("other");
  const [reason, setReason] = useState(""), [holding, setHolding] = useState(false);
  const [asset, setAsset] = useState<"" | "checkout" | "checkin" | "repair" | "retire">(""), [status, setStatus] = useState(""), [anote, setAnote] = useState("");

  const convert = useMutation({
    mutationFn: () => api<{ id: number }>("POST", `/api/tickets/${id}/convert-to-project`, { name, targetDate: due || null, workflowId: workflow ? Number(workflow) : null }),
    onSuccess: () => { setConv(false); for (const k of [`/api/tickets/${id}/project`, `/api/tickets/${id}`, "/api/tickets", "/api/projects"]) queryClient.invalidateQueries({ queryKey: [k] }); toast({ title: "Converted to a project", description: "The requester was told and this ticket is closed." }); },
    onError: fail,
  });
  const addCost = useMutation({ mutationFn: () => api("POST", `/api/tickets/${id}/costs`, { dollars: Number(dollars), note, category: cat }), onSuccess: () => { setDollars(""); setNote(""); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/costs`] }); }, onError: fail });
  const delCost = useMutation({ mutationFn: (c: number) => api("DELETE", `/api/costs/${c}`), onSuccess: () => queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/costs`] }), onError: fail });
  const setHold = useMutation({ mutationFn: () => api("POST", `/api/tickets/${id}/hold`, { reason }), onSuccess: () => { setHolding(false); setReason(""); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/hold`] }); }, onError: fail });
  const clearHold = useMutation({ mutationFn: () => api("DELETE", `/api/tickets/${id}/hold`), onSuccess: () => queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/hold`] }), onError: fail });
  const draft = useQuery<{ id: number; title: string; audience: string } | null>({ queryKey: [`/api/tickets/${id}/kb-article`] });
  const kb = useMutation({
    mutationFn: () => api<{ id: number; existing?: boolean }>("POST", `/api/tickets/${id}/kb-article`),
    onSuccess: (r) => { queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/kb-article`] }); queryClient.invalidateQueries({ queryKey: ["/api/kb"] }); queryClient.invalidateQueries({ queryKey: ["/api/kb/stats"] }); toast({ title: r.existing ? "A draft already exists for this ticket" : "Draft article created", description: "Open the Knowledge base to review it. An admin publishes it when it reads well." }); },
    onError: fail,
  });
  const act = useMutation({
    mutationFn: () => api<{ message: string }>("POST", `/api/tickets/${id}/asset-action`, { action: asset, statusId: status ? Number(status) : undefined, note: anote }),
    onSuccess: (r) => { toast({ title: r.message }); setAsset(""); setStatus(""); setAnote(""); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}`] }); },
    onError: fail,
  });
  const total = (costs.data ?? []).reduce((s, c) => s + c.cents, 0);
  const box = "space-y-2 rounded-md border p-3 text-sm";
  const merged = !!ticket.mergedInto;
  return (
    <div className="space-y-3" data-testid="ticket-ops">
      {hold.data ? <div className={box + " border-amber-500"}><div className="flex items-center gap-2 font-semibold"><Gavel className="size-4" /> Legal hold</div><p className="wrap-anywhere">{hold.data.reason} (set by {hold.data.heldBy}). This ticket is kept even when old tickets are purged.</p>{isAdmin ? <Button size="sm" variant="outline" onClick={() => clearHold.mutate()}>Release hold</Button> : null}</div> : null}

      <div className={box}>
        <div className="flex items-center gap-2 font-semibold"><FolderKanban className="size-4" /> Project</div>
        {project.data ? <p>In project <Link href="/projects" className="text-primary hover:underline">{project.data.name}</Link> ({project.data.status.replace(/_/g, " ")}).</p> : <>
          <p className="text-muted-foreground">Turn a bigger request into a project with tasks. The requester sees progress, and this ticket closes.</p>
          <Button size="sm" variant="outline" disabled={merged} onClick={() => { setName(ticket.subject); setConv(true); }} data-testid="button-convert-project">Convert to project</Button></>}
        {problems.data?.filter((p) => p.status === "known_error").map((p) => <div key={p.id} className="rounded-md border border-amber-500 p-2 text-xs" data-testid={`known-error-${p.id}`}><strong>Known error: {p.title}.</strong> Workaround: <span className="whitespace-pre-line wrap-anywhere">{p.workaround}</span></div>)}
        {!problems.data?.length ? <Button size="sm" variant="outline" disabled={merged || makeProblem.isPending} onClick={() => makeProblem.mutate()} data-testid="button-make-problem">Create a problem from this ticket</Button> : null}
        {problems.data?.length ? <p className="text-xs">Linked problem: {problems.data.map((p) => <Link key={p.id} href="/problems" className="text-primary hover:underline">{p.title}</Link>)}</p> : null}
      </div>

      <div className={box}>
        <div className="flex items-center gap-2 font-semibold"><Receipt className="size-4" /> Costs {total ? <span className="font-normal text-muted-foreground">({usd(total)})</span> : null}</div>
        <ul className="space-y-1">{costs.data?.map((c) => <li key={c.id} className="flex items-center gap-2"><span className="flex-1 wrap-anywhere">{usd(c.cents)} {c.note}{c.category && c.category !== "other" ? <span className="ml-1 text-xs text-muted-foreground">({c.category})</span> : null}</span>{isAdmin ? <Button size="icon" variant="ghost" className="size-7" aria-label="Remove cost" onClick={() => delCost.mutate(c.id)}><Trash2 className="size-4" /></Button> : null}</li>)}</ul>
        <form className="grid grid-cols-[5.5rem_1fr_auto] gap-2" onSubmit={(e) => { e.preventDefault(); addCost.mutate(); }}>
          <Input inputMode="decimal" placeholder="$" aria-label="Amount in dollars" value={dollars} onChange={(e) => setDollars(e.target.value.replace(/[^0-9.]/g, ""))} />
          <Input placeholder="What for" aria-label="Cost note" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!Number(dollars) || note.trim().length < 2 || addCost.isPending}>Add</Button>
          <select aria-label="Cost category" className="col-span-3 h-9 rounded-md border border-input bg-background px-3 text-sm" value={cat} onChange={(e) => setCat(e.target.value)}><option value="other">Category: other</option><option value="hardware">Category: hardware</option><option value="software">Category: software</option><option value="services">Category: services</option></select>
        </form>
        <p className="text-xs text-muted-foreground">Labor comes from logged minutes and the hourly rate in Settings.</p>
      </div>

      {snipeit && ticket.assetId ? <div className={box}>
        <div className="flex items-center gap-2 font-semibold"><HardDrive className="size-4" /> Asset {ticket.assetTag}</div>
        <div className="flex flex-wrap gap-2">{(["checkout", "checkin", "repair", "retire"] as const).map((a) => <Button key={a} size="sm" variant="outline" disabled={merged} onClick={() => setAsset(a)} data-testid={`button-asset-${a}`}>{{ checkout: "Check out to requester", checkin: "Check in", repair: "Send for repair", retire: "Retire" }[a]}</Button>)}</div>
        <Dialog open={!!asset} onOpenChange={(o) => !o && setAsset("")}><DialogContent>
          <DialogHeader><DialogTitle>{{ checkout: "Check out to the requester", checkin: "Check in", repair: "Send for repair", retire: "Retire", "": "" }[asset]} {ticket.assetTag}</DialogTitle><DialogDescription>This changes the asset in Snipe-IT and adds a note with this ticket number.</DialogDescription></DialogHeader>
          <div className="grid gap-3">
            {asset !== "checkout" ? <div className="space-y-1.5"><Label htmlFor="as-status">Status label {asset === "checkin" ? "(optional)" : "(automatic if blank)"}</Label><select id="as-status" className={control} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{asset === "checkin" ? "Keep as is" : "Pick the matching label"}</option>{labels.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div> : null}
            <div className="space-y-1.5"><Label htmlFor="as-note">Note (optional)</Label><Input id="as-note" value={anote} onChange={(e) => setAnote(e.target.value)} /></div>
            <div><Button disabled={act.isPending} onClick={() => act.mutate()} data-testid="button-confirm-asset">Confirm</Button></div>
          </div>
        </DialogContent></Dialog>
      </div> : null}

      <div className={box}>
        <div className="flex items-center gap-2 font-semibold"><BookOpen className="size-4" /> Knowledge</div>
        {draft.data
          ? <p className="text-sm" data-testid="kb-draft-exists">Article drafted from this ticket: <Link href="/knowledge" className="text-primary hover:underline">{draft.data.title}</Link> ({draft.data.audience === "draft" ? "draft" : "published"}).</p>
          : <Button size="sm" variant="outline" disabled={kb.isPending} onClick={() => kb.mutate()} data-testid="button-kb-from-ticket">Create article from ticket</Button>}
        {isAdmin && !hold.data ? <>{holding ? <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setHold.mutate(); }}><Input autoFocus placeholder="Reason for the hold" aria-label="Reason for the hold" value={reason} onChange={(e) => setReason(e.target.value)} /><Button size="sm" disabled={reason.trim().length < 3}>Hold</Button></form> : <Button size="sm" variant="ghost" onClick={() => setHolding(true)} data-testid="button-legal-hold"><Gavel /> Place legal hold</Button>}</> : null}
      </div>

      <DiagnosticsPanel id={id} email={ticket.requesterEmail} />

      <Dialog open={conv} onOpenChange={setConv}><DialogContent>
        <DialogHeader><DialogTitle>Convert to project</DialogTitle><DialogDescription>Copies the details, closes this ticket with a note to the requester, and lets them follow progress from their status link.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); convert.mutate(); }}>
          <div className="space-y-1.5"><Label htmlFor="cv-name">Project name</Label><Input id="cv-name" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="cv-due">Target date (optional)</Label><Input id="cv-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          {workflows.data?.length ? <div className="space-y-1.5"><Label htmlFor="cv-wf">Start with the steps from a workflow (optional)</Label><select id="cv-wf" className={control} value={workflow} onChange={(e) => setWorkflow(e.target.value)}><option value="">No, start empty</option>{workflows.data.filter((w) => w.active).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div> : null}
          <div><Button disabled={convert.isPending} data-testid="button-confirm-convert">Convert</Button></div>
        </form>
      </DialogContent></Dialog>
    </div>
  );
}
