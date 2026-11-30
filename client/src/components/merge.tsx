import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Search } from "lucide-react";
import type { TicketWithAssignee } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusPill, timeAgo } from "@/components/common";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

const same = (a?: string | null, b?: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
const canBeMain = (t: TicketWithAssignee) => !t.mergedInto && t.status !== "closed";

function useMerge(onDone: (target: number) => void) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (v: { target: number; sourceIds: number[]; note: string }) =>
      api<{ target: number; merged: number[] }>("POST", `/api/tickets/${v.target}/merge`, { sourceIds: v.sourceIds, note: v.note }),
    onSuccess: (r: { target: number; merged: number[] }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      toast({ title: `Merged ${r.merged.map((m) => `#${m}`).join(", ")} into #${r.target}` });
      onDone(r.target);
    },
    onError: (e: Error) => toast({ title: "Could not merge", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
}

function Row({ t, checked, onPick, name }: { t: TicketWithAssignee; checked: boolean; onPick: () => void; name: string }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-md border p-2 text-sm ${checked ? "border-primary bg-primary/5" : ""}`} data-testid={`option-merge-${t.id}`}>
      <input type="radio" name={name} className="mt-1" checked={checked} onChange={onPick} />
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere">
          <span className="font-mono text-muted-foreground">#{t.id}</span> {t.subject}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusPill status={t.status} />
          <span>{t.requesterName || t.requesterEmail || "Unknown requester"}</span>
          <span>{timeAgo(t.createdAt)}</span>
        </span>
      </span>
    </label>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200" data-testid="text-merge-warning">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

const PRIVACY =
  "Different requesters are involved. Each keeps their own status link and sees technician replies posted after the merge, but not each other's messages.";

/** Merge the ticket being viewed into another ticket. */
export function MergeDialog({ ticket, related, open, onOpenChange }: { ticket: TicketWithAssignee; related: TicketWithAssignee[]; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [, navigate] = useLocation();
  const [q, setQ] = useState("");
  const [target, setTarget] = useState<TicketWithAssignee | null>(null);
  const [note, setNote] = useState("");
  const term = q.trim().replace(/^#/, "");
  const { data: found, isFetching } = useQuery<TicketWithAssignee[]>({
    queryKey: ["/api/tickets", { view: "all", q: term }],
    enabled: open && term.length > 0,
  });
  const merge = useMerge((id) => {
    onOpenChange(false);
    navigate(`/tickets/${id}`);
  });
  const pool = term ? found ?? [] : related;
  const options = pool.filter((t) => t.id !== ticket.id && canBeMain(t)).slice(0, 8);
  const reset = (o: boolean) => {
    if (!o) {
      setQ("");
      setTarget(null);
      setNote("");
    }
    onOpenChange(o);
  };

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Merge #{ticket.id} into another ticket</DialogTitle>
          <DialogDescription>Pick the main ticket. This one will be closed and its conversation, time and approvals move there.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Ticket #, subject or requester" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-merge-search" />
          </div>
          <div className="text-xs font-semibold">{term ? "Matching tickets" : "Other tickets from this person"}</div>
          <div className="space-y-2" data-testid="list-merge-options">
            {options.length ? (
              options.map((t) => <Row key={t.id} t={t} name="merge-target" checked={target?.id === t.id} onPick={() => setTarget(t)} />)
            ) : (
              <p className="text-sm text-muted-foreground">{term ? (isFetching ? "Searching…" : "No open tickets match.") : "Search for the ticket to keep."}</p>
            )}
          </div>
          {target ? (
            <>
              <p className="text-sm" data-testid="text-merge-summary">
                #{ticket.id} will be closed and merged into #{target.id}. This can't be undone.
              </p>
              {!same(target.requesterEmail, ticket.requesterEmail) ? <Warning>{PRIVACY}</Warning> : null}
              <div className="space-y-1">
                <Label htmlFor="merge-note">Note (optional)</Label>
                <Textarea id="merge-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Same copier jam reported twice" data-testid="input-merge-note" />
              </div>
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => reset(false)}>
            Cancel
          </Button>
          <Button disabled={!target || merge.isPending} onClick={() => target && merge.mutate({ target: target.id, sourceIds: [ticket.id], note })} data-testid="button-confirm-merge">
            {target ? `Merge into #${target.id}` : "Merge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Merge several selected tickets from the queue into one of them. */
export function BulkMergeDialog({ tickets, open, onOpenChange, onDone }: { tickets: TicketWithAssignee[]; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [, navigate] = useLocation();
  const [main, setMain] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const usable = tickets.filter((t) => !t.mergedInto);
  const chosen = usable.find((t) => t.id === main) ?? usable.filter(canBeMain).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const others = usable.filter((t) => t.id !== chosen?.id);
  const mixed = chosen && others.some((t) => !same(t.requesterEmail, chosen.requesterEmail));
  const merge = useMerge((id) => {
    onOpenChange(false);
    onDone();
    navigate(`/tickets/${id}`);
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setMain(null); setNote(""); } onOpenChange(o); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Merge {usable.length} tickets</DialogTitle>
          <DialogDescription>Choose the main ticket to keep. The oldest open one is picked for you.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2" data-testid="list-bulk-merge">
            {usable.map((t) => (
              <div key={t.id} className={canBeMain(t) ? "" : "opacity-60"}>
                {canBeMain(t) ? (
                  <Row t={t} name="merge-main" checked={chosen?.id === t.id} onPick={() => setMain(t.id)} />
                ) : (
                  <div className="rounded-md border p-2 text-sm">
                    <span className="font-mono text-muted-foreground">#{t.id}</span> {t.subject}
                    <div className="text-xs text-muted-foreground">Closed tickets can be merged in but can't be the main ticket</div>
                  </div>
                )}
              </div>
            ))}
          </div>
          {tickets.length !== usable.length ? <p className="text-xs text-muted-foreground">Already merged tickets were left out.</p> : null}
          {chosen && others.length ? (
            <>
              <p className="text-sm" data-testid="text-bulk-merge-summary">
                {others.map((t) => `#${t.id}`).join(", ")} will be closed and merged into #{chosen.id}. This can't be undone.
              </p>
              {mixed ? <Warning>{PRIVACY}</Warning> : null}
              <div className="space-y-1">
                <Label htmlFor="bulk-merge-note">Note (optional)</Label>
                <Textarea id="bulk-merge-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="input-bulk-merge-note" />
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Select at least two tickets that are not merged, with one still open.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!chosen || !others.length || merge.isPending}
            onClick={() => chosen && merge.mutate({ target: chosen.id, sourceIds: others.map((t) => t.id), note })}
            data-testid="button-confirm-bulk-merge"
          >
            {chosen ? `Merge into #${chosen.id}` : "Merge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
