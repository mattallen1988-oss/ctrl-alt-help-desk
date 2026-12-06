import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Comment, PublicUser, TicketWithAssignee } from "@shared/schema";
import { PRIORITIES, STATUSES } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { PageHeader, PriorityLabel, StatusPill, cap, timeAgo } from "@/components/common";
import { Check, ChevronLeft, ChevronRight, ClipboardCheck, ExternalLink, RefreshCw, AlarmClock, StickyNote } from "lucide-react";

type Item = {
  id: number; subject: string; status: string; priority: string; team: string; category: string; requester: string; assignee: string | null;
  ageDays: number; idleDays: number; flags: string[]; open: boolean; state: "todo" | "reviewed" | "snoozed";
  review: { at: string; by: string; note: string; snoozeUntil: string | null } | null;
};
type Queue = { items: Item[]; teams: string[]; counts: { total: number; reviewed: number; snoozed: number; remaining: number } };
type Summary = {
  generatedAt: string; opened: number; resolved: number; openNow: number; pastDeadline: number; unassigned: number; stale: number; reviewed: number; snoozed: number;
  oldest: { id: number; subject: string; ageDays: number }[]; notes: { id: number; subject: string; note: string; by: string }[];
};
type Detail = { ticket: TicketWithAssignee; comments: Comment[] };

function summaryText(s: Summary) {
  const lines = [
    `Weekly ticket review, ${new Date(s.generatedAt).toLocaleDateString()}`,
    `Opened this week: ${s.opened}. Resolved this week: ${s.resolved}. Open now: ${s.openNow}.`,
    `Past deadline: ${s.pastDeadline}. Unassigned: ${s.unassigned}. No update in 5 or more days: ${s.stale}.`,
    `Reviewed: ${s.reviewed}. Snoozed: ${s.snoozed}.`,
  ];
  if (s.oldest.length) lines.push("Oldest open: " + s.oldest.map((o) => `#${o.id} ${o.subject} (${o.ageDays} days)`).join("; "));
  if (s.notes.length) { lines.push("Notes:"); s.notes.forEach((n) => lines.push(`- #${n.id} ${n.subject}: ${n.note} (${n.by})`)); }
  return lines.join("\n");
}

export default function ReviewPage() {
  const { toast } = useToast();
  const [all, setAll] = useState(false);
  const [team, setTeam] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [handled, setHandled] = useState<Record<number, "reviewed" | "snoozed">>({});
  const [note, setNote] = useState("");
  const [finish, setFinish] = useState(false);

  const qkey = ["/api/review", { all: all ? "1" : "", team, showDone: showDone ? "1" : "" }];
  const { data, isLoading, refetch, isFetching } = useQuery<Queue>({ queryKey: qkey, staleTime: Infinity, refetchOnWindowFocus: false });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });

  // The list stays put while you work. Items you handle drop out locally, and Refresh pulls a fresh queue.
  const items = useMemo(() => (data?.items ?? []).filter((i) => showDone || !handled[i.id]), [data, handled, showDone]);
  useEffect(() => { setHandled({}); }, [all, team, showDone]);
  useEffect(() => { if (!items.some((i) => i.id === selected)) setSelected(items[0]?.id ?? null); }, [items, selected]);
  const index = items.findIndex((i) => i.id === selected);
  const current = index >= 0 ? items[index] : null;

  const dkey = ["/api/tickets", selected];
  const { data: detail } = useQuery<Detail>({ queryKey: dkey, enabled: selected !== null });
  useEffect(() => { setNote(""); }, [selected]);

  const go = (d: number) => { if (!items.length) return; setSelected(items[Math.min(items.length - 1, Math.max(0, (index < 0 ? 0 : index) + d))].id); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); go(1); }
      if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const fail = (e: any) => toast({ title: "That did not work", description: e?.message ?? "Try again", variant: "destructive" });
  const mark = useMutation({
    mutationFn: (v: { id: number; snooze?: boolean }) => api("POST", `/api/review/${v.id}/${v.snooze ? "snooze" : "done"}`, v.snooze ? { note, days: 7 } : { note }),
    onSuccess: (_r, v) => {
      const at = items.findIndex((i) => i.id === v.id);
      setHandled((h) => ({ ...h, [v.id]: v.snooze ? "snoozed" : "reviewed" }));
      setNote("");
      const next = items.filter((i) => i.id !== v.id)[Math.min(at, items.length - 2)];
      if (!showDone) setSelected(next?.id ?? null);
      queryClient.invalidateQueries({ queryKey: ["/api/review/summary"] });
    },
    onError: fail,
  });
  const patch = useMutation({
    mutationFn: (b: Record<string, unknown>) => api("PATCH", `/api/tickets/${selected}`, b),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: dkey }); toast({ title: "Ticket updated" }); },
    onError: fail,
  });
  const addNote = useMutation({
    mutationFn: () => api("POST", `/api/tickets/${selected}/comments`, { body: note, kind: "note" }),
    onSuccess: () => { setNote(""); queryClient.invalidateQueries({ queryKey: dkey }); toast({ title: "Private note added" }); },
    onError: fail,
  });

  const total = data?.counts.total ?? 0;
  const doneCount = (data?.counts.reviewed ?? 0) + (data?.counts.snoozed ?? 0) + Object.keys(handled).length;
  const t = detail?.ticket;

  return (
    <div>
      <PageHeader
        title="Weekly review"
        description="Step through the tickets that need a look, one at a time, without opening tabs"
        actions={
          <div className="flex flex-wrap items-center gap-3 print:hidden">
            <div className="flex items-center gap-2"><Switch id="rv-all" checked={all} onCheckedChange={setAll} data-testid="switch-review-all" /><Label htmlFor="rv-all" className="text-sm">All open tickets</Label></div>
            <Select value={team || "all"} onValueChange={(v) => setTeam(v === "all" ? "" : v)}>
              <SelectTrigger className="w-[150px]" aria-label="Team" data-testid="select-review-team"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All teams</SelectItem>{(data?.teams ?? []).map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
            </Select>
            <div className="flex items-center gap-2"><Switch id="rv-done" checked={showDone} onCheckedChange={setShowDone} data-testid="switch-review-done" /><Label htmlFor="rv-done" className="text-sm">Show reviewed</Label></div>
            <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => { setHandled({}); refetch(); }} disabled={isFetching} data-testid="button-review-refresh"><RefreshCw className="h-4 w-4" /></Button>
            <Button onClick={() => setFinish(true)} data-testid="button-review-finish"><ClipboardCheck className="mr-2 h-4 w-4" />Finish review</Button>
          </div>
        }
      />
      <div className="px-4 pt-3 md:px-6" data-testid="review-progress">
        <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>{doneCount} of {total} done</span><span>{items.filter((i) => !handled[i.id] && i.state === "todo").length} left in this list</span></div>
        <div className="h-2 overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${total ? Math.min(100, Math.round((doneCount / total) * 100)) : 0}%` }} /></div>
      </div>

      {isLoading ? <div className="space-y-2 p-4 md:p-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div> : !items.length ? (
        <div className="p-8 text-center" data-testid="review-empty">
          <p className="text-sm font-medium">{total ? "Everything in this list is done." : all ? "No open tickets." : "No tickets need review right now."}</p>
          <p className="mt-1 text-xs text-muted-foreground">{total ? "Press Finish review to save the summary." : "Turn on All open tickets to see the whole backlog."}</p>
        </div>
      ) : (
        <div className="grid gap-4 p-4 md:p-6 lg:grid-cols-[minmax(280px,380px)_1fr]">
          <ul className="max-h-[70vh] divide-y overflow-y-auto rounded-md border" data-testid="review-list">
            {items.map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => setSelected(i.id)} className={`block w-full px-3 py-2 text-left hover-elevate ${i.id === selected ? "bg-accent" : ""}`} data-testid={`review-item-${i.id}`}>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span>#{i.id} · {i.team || "No team"}</span><span>{handled[i.id] ?? (i.state === "todo" ? "" : i.state)}</span></div>
                  <div className="truncate text-sm font-medium">{i.subject}</div>
                  <div className="mt-1 flex flex-wrap gap-1">{i.flags.map((f) => <span key={f} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{f}</span>)}</div>
                </button>
              </li>
            ))}
          </ul>

          {current && (
            <div className="space-y-4 rounded-md border p-4" data-testid="review-detail">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">#{current.id} · {current.requester || "No requester"} · opened {current.ageDays} days ago · last update {current.idleDays} days ago</div>
                  <h2 className="text-base font-semibold">{current.subject}</h2>
                  <div className="mt-1 flex items-center gap-2"><StatusPill status={current.status} /><PriorityLabel priority={current.priority} />{current.assignee ? <span className="text-xs">{current.assignee}</span> : <span className="text-xs text-muted-foreground">Unassigned</span>}</div>
                </div>
                <div className="flex gap-1">
                  <Button variant="outline" size="icon" aria-label="Previous ticket" onClick={() => go(-1)} disabled={index <= 0} data-testid="button-review-prev"><ChevronLeft className="h-4 w-4" /></Button>
                  <Button variant="outline" size="icon" aria-label="Next ticket" onClick={() => go(1)} disabled={index >= items.length - 1} data-testid="button-review-next"><ChevronRight className="h-4 w-4" /></Button>
                  <Button variant="outline" asChild><Link href={`/tickets/${current.id}`} data-testid="link-review-open"><ExternalLink className="mr-2 h-4 w-4" />Open ticket</Link></Button>
                </div>
              </div>
              {current.review && <p className="rounded bg-muted p-2 text-xs">Marked {current.review.snoozeUntil ? "snoozed" : "reviewed"} by {current.review.by} {timeAgo(current.review.at)}{current.review.note ? `: ${current.review.note}` : ""}</p>}

              {t && (
                <>
                  <p className="max-h-32 overflow-y-auto whitespace-pre-wrap text-sm text-muted-foreground">{t.description || "No description."}</p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Select value={t.status} onValueChange={(v) => patch.mutate({ status: v })}><SelectTrigger aria-label="Status" data-testid="select-review-status"><SelectValue /></SelectTrigger><SelectContent>{STATUSES.map((s) => <SelectItem key={s} value={s}>{cap(s)}</SelectItem>)}</SelectContent></Select>
                    <Select value={t.priority} onValueChange={(v) => patch.mutate({ priority: v })}><SelectTrigger aria-label="Priority" data-testid="select-review-priority"><SelectValue /></SelectTrigger><SelectContent>{PRIORITIES.map((s) => <SelectItem key={s} value={s}>{cap(s)}</SelectItem>)}</SelectContent></Select>
                    <Select value={t.assigneeId ? String(t.assigneeId) : "none"} onValueChange={(v) => patch.mutate({ assigneeId: v === "none" ? null : Number(v) })}><SelectTrigger aria-label="Assignee" data-testid="select-review-assignee"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">Unassigned</SelectItem>{(agents ?? []).filter((a) => a.active !== false).map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>)}</SelectContent></Select>
                  </div>
                  <div>
                    <h3 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Latest activity</h3>
                    {!detail!.comments.length ? <p className="text-xs text-muted-foreground">No replies or notes yet.</p> : (
                      <ul className="space-y-2">{detail!.comments.slice(-3).map((c) => (
                        <li key={c.id} className="rounded border p-2 text-sm"><div className="text-xs text-muted-foreground">{c.authorName} · {c.kind === "note" ? "private note" : "reply"} · {timeAgo(c.createdAt)}</div><div className="line-clamp-4 whitespace-pre-wrap">{c.body}</div></li>
                      ))}</ul>
                    )}
                  </div>
                </>
              )}

              <div className="space-y-2 border-t pt-3">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" rows={2} maxLength={500} aria-label="Note" data-testid="input-review-note" />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => mark.mutate({ id: current.id })} disabled={mark.isPending} data-testid="button-review-done"><Check className="mr-2 h-4 w-4" />Mark reviewed</Button>
                  <Button variant="outline" onClick={() => mark.mutate({ id: current.id, snooze: true })} disabled={mark.isPending} data-testid="button-review-snooze"><AlarmClock className="mr-2 h-4 w-4" />Snooze 7 days</Button>
                  <Button variant="outline" onClick={() => addNote.mutate()} disabled={!note.trim() || addNote.isPending} data-testid="button-review-addnote"><StickyNote className="mr-2 h-4 w-4" />Add as ticket note</Button>
                  {current.review && <Button variant="ghost" onClick={() => api("DELETE", `/api/review/${current.id}`).then(() => { setHandled((h) => { const n = { ...h }; delete n[current.id]; return n; }); refetch(); }).catch(fail)} data-testid="button-review-undo">Undo</Button>}
                </div>
                <p className="text-xs text-muted-foreground">Arrow keys or J and K move between tickets. A reviewed ticket returns to the list if it changes later.</p>
              </div>
            </div>
          )}
        </div>
      )}
      <FinishDialog open={finish} onClose={() => setFinish(false)} />
    </div>
  );
}

function FinishDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const { data } = useQuery<{ summary: Summary; runs: { id: number; createdAt: string; createdBy: string; summary: Summary }[] }>({ queryKey: ["/api/review/summary"], enabled: open, staleTime: 0 });
  const save = useMutation({
    mutationFn: (teams: boolean) => api<{ teamsError: string }>("POST", "/api/review/runs", { teams }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/review/summary"] });
      toast(r.teamsError ? { title: "Saved, but Teams did not post", description: r.teamsError, variant: "destructive" } : { title: "Review saved" });
    },
    onError: (e: any) => toast({ title: "That did not work", description: e?.message, variant: "destructive" }),
  });
  const s = data?.summary;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl" data-testid="review-summary">
        <DialogHeader><DialogTitle>Weekly review summary</DialogTitle></DialogHeader>
        {!s ? <Skeleton className="h-32" /> : (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[["Opened", s.opened], ["Resolved", s.resolved], ["Open now", s.openNow], ["Past deadline", s.pastDeadline], ["Unassigned", s.unassigned], ["No update 5+ days", s.stale], ["Reviewed", s.reviewed], ["Snoozed", s.snoozed]].map(([k, v]) => (
                <div key={k as string} className="rounded border p-2"><div className="text-lg font-semibold">{v}</div><div className="text-xs text-muted-foreground">{k}</div></div>
              ))}
            </div>
            {s.notes.length > 0 && <ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-5 text-xs">{s.notes.map((n) => <li key={n.id}>#{n.id} {n.subject}: {n.note} ({n.by})</li>)}</ul>}
            {data!.runs.length > 0 && <p className="text-xs text-muted-foreground">Last saved {timeAgo(data!.runs[0].createdAt)} by {data!.runs[0].createdBy}. {data!.runs.length} saved review{data!.runs.length === 1 ? "" : "s"} kept.</p>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={!s} onClick={() => s && navigator.clipboard.writeText(summaryText(s)).then(() => toast({ title: "Copied" }))} data-testid="button-summary-copy">Copy text</Button>
          <Button variant="outline" onClick={() => save.mutate(true)} disabled={save.isPending} data-testid="button-summary-teams">Save and post to Teams</Button>
          <Button onClick={() => save.mutate(false)} disabled={save.isPending} data-testid="button-summary-save">Save review</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
