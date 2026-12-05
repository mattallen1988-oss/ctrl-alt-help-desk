import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";

type Snap = {
  urgent: { id: number; subject: string; priority: string; status: string; assignee: string | null; major: boolean }[];
  openCount: number; unassigned: number; waitingPages: number;
  activeWindows: { title: string; endsAt: string }[]; upcomingWindows: { title: string; startsAt: string }[];
};
type Note = { id: number; team: string; authorId: number; authorName: string; body: string; createdAt: string; snapshot: Snap; acks: { userId: number; name: string; at: string }[] };
const when = (s: string) => new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const select = "flex h-9 rounded-md border border-input bg-background px-3 text-sm";

export function HandoffPanel() {
  const cfg = useQuery<{ supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"] });
  const teams = cfg.data?.supportTeams.map((t) => t.name) ?? [];
  const { user } = useAuth();
  const { toast } = useToast();
  const q = useQuery<Note[]>({ queryKey: ["/api/oncall/handoffs"], retry: false, refetchInterval: 60000 });
  const [team, setTeam] = useState("");
  const [body, setBody] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/oncall/handoffs"] });
  const fail = (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, ""), variant: "destructive" });
  const post = useMutation({ mutationFn: () => api("POST", "/api/oncall/handoffs", { team, body }), onSuccess: () => { setBody(""); refresh(); toast({ title: "Handoff note posted", description: "Whoever is on call next was notified." }); }, onError: fail });
  const ack = useMutation({ mutationFn: (id: number) => api("POST", `/api/oncall/handoffs/${id}/ack`), onSuccess: refresh, onError: fail });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/oncall/handoffs/${id}`), onSuccess: refresh, onError: fail });
  if (q.isError) return null; // this role has no access to public safety tools
  const recent = Date.now() - 3 * 86400000;
  return (
    <section className="space-y-3" data-testid="handoff-panel">
      <h2 className="text-sm font-semibold">Handoff notes</h2>
      <form className="space-y-2 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); post.mutate(); }}>
        <Textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What should the next person on call know? Anything half done, who to call, what to watch." data-testid="input-handoff" />
        <div className="flex flex-wrap items-center gap-2">
          <select className={select} value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team" data-testid="select-handoff-team"><option value="">Everyone</option>{teams.map((t) => <option key={t}>{t}</option>)}</select>
          <Button size="sm" disabled={post.isPending || body.trim().length < 3} data-testid="button-post-handoff">Post handoff</Button>
          <span className="text-xs text-muted-foreground">Urgent tickets, maintenance windows and unanswered pages are added automatically.</span>
        </div>
      </form>
      {!q.data?.length ? <p className="text-sm text-muted-foreground">No handoff notes yet.</p> : q.data.map((n) => {
        const mine = n.acks.some((a) => a.userId === user?.id);
        const needs = !mine && n.authorId !== user?.id && Date.parse(n.createdAt) > recent;
        const s = n.snapshot;
        return (
          <div key={n.id} className={`space-y-2 rounded-md border p-3 text-sm ${needs ? "border-amber-500" : ""}`} data-testid={`handoff-${n.id}`}>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{n.authorName}</span><span>{when(n.createdAt)}</span><span>{n.team || "Everyone"}</span></div>
            <p className="whitespace-pre-wrap wrap-anywhere">{n.body}</p>
            <button type="button" className="text-xs text-primary" onClick={() => setOpen(open === n.id ? null : n.id)} data-testid={`toggle-snapshot-${n.id}`}>
              {open === n.id ? "Hide" : "Show"} work at handoff ({s.urgent.length} urgent, {s.openCount} open, {s.unassigned} unassigned)
            </button>
            {open === n.id ? (
              <div className="space-y-1 rounded bg-muted/40 p-2 text-xs">
                {s.urgent.length ? s.urgent.map((t) => <div key={t.id}><Link href={`/tickets/${t.id}`} className="text-primary hover:underline">#{t.id}</Link> {t.major ? "(major) " : ""}{t.subject} · {t.priority} · {t.status} · {t.assignee ?? "unassigned"}</div>) : <div>No urgent tickets.</div>}
                {s.waitingPages ? <div>{s.waitingPages} page{s.waitingPages === 1 ? "" : "s"} waiting for a response.</div> : null}
                {s.activeWindows.map((w) => <div key={w.title}>Maintenance in progress: {w.title} until {when(w.endsAt)}</div>)}
                {s.upcomingWindows.map((w) => <div key={w.title + w.startsAt}>Upcoming maintenance: {w.title} at {when(w.startsAt)}</div>)}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {n.authorId !== user?.id && !mine ? <Button size="sm" variant="outline" disabled={ack.isPending} onClick={() => ack.mutate(n.id)} data-testid={`button-ack-${n.id}`}>Got it</Button> : null}
              {n.acks.length ? <span className="text-xs text-muted-foreground" data-testid={`acks-${n.id}`}>Read by {n.acks.map((a) => `${a.name} (${when(a.at)})`).join(", ")}</span> : null}
              {n.authorId === user?.id || user?.role === "admin" ? <Button size="sm" variant="ghost" onClick={() => del.mutate(n.id)} data-testid={`button-delete-handoff-${n.id}`}>Delete</Button> : null}
            </div>
          </div>
        );
      })}
    </section>
  );
}
