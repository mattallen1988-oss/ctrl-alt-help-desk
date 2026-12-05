import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";

type Related = { id: number; subject: string; status: string; requesterName: string; createdAt: string; reasons: string[]; score: number };
type Result = { related: Related[]; surge: number };

function Surge({ n }: { n: number }) {
  if (!n) return null;
  return (
    <p className="rounded-md border border-amber-400 bg-amber-50 p-2 text-xs text-amber-950" role="status" data-testid="surge-hint">
      {n} similar tickets from different people in the last 2 hours. This may be an outage. <Link href="/outages" className="font-medium underline">Post a notice on the service status page</Link>.
    </p>
  );
}

/** Shown while an agent types a new ticket: likely duplicates and repeat reports. */
export function DuplicateWarning({ subject, email }: { subject: string; email: string }) {
  const [q, setQ] = useState({ subject: "", email: "" });
  useEffect(() => { const t = setTimeout(() => setQ({ subject: subject.trim(), email: email.trim() }), 500); return () => clearTimeout(t); }, [subject, email]);
  const r = useQuery<Result>({ queryKey: ["/api/related", q], enabled: q.subject.length >= 4 });
  if (q.subject !== subject.trim() || !r.data || (!r.data.related.length && !r.data.surge)) return null;
  return (
    <section className="space-y-2 rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm" data-testid="duplicate-warning">
      <h3 className="font-semibold">This may already be reported</h3>
      <Surge n={r.data.surge} />
      <ul className="space-y-1">
        {r.data.related.map((x) => (
          <li key={x.id}><a href={`#/tickets/${x.id}`} target="_blank" rel="noreferrer" className="text-primary underline">#{x.id} {x.subject}</a> <span className="text-xs text-muted-foreground">{x.status} · {x.reasons.join(", ")}</span></li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">If it is the same problem, add a reply to that ticket instead, or create this one and merge it later.</p>
    </section>
  );
}

/** On a ticket: other tickets that look like it, with a merge shortcut. The older ticket is kept. */
export function RelatedPanel({ id }: { id: number }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const r = useQuery<Result>({ queryKey: [`/api/related/${id}`] });
  const merge = useMutation({
    mutationFn: (other: number) => api("POST", `/api/tickets/${Math.min(id, other)}/merge`, { sourceIds: [Math.max(id, other)] }),
    onSuccess: () => { queryClient.invalidateQueries(); toast({ title: "Merged", description: "The newer ticket was folded into the older one." }); },
    onError: (e: Error) => toast({ title: "Could not merge", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  if (!r.data || (!r.data.related.length && !r.data.surge)) return null;
  const canMerge = user?.role !== "viewer";
  return (
    <section className="space-y-2 rounded-md border p-3 text-sm" data-testid="related-panel">
      <h3 className="font-semibold">Related tickets</h3>
      <Surge n={r.data.surge} />
      <ul className="space-y-2">
        {r.data.related.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2" data-testid={`related-${x.id}`}>
            <Link href={`/tickets/${x.id}`} className="text-primary underline">#{x.id} {x.subject}</Link>
            <span className="text-xs text-muted-foreground">{x.requesterName} · {x.status} · {x.reasons.join(", ")}</span>
            {canMerge ? (
              <Button size="sm" variant="outline" className="ml-auto h-7" disabled={merge.isPending} onClick={() => confirm(`Merge #${Math.max(id, x.id)} into #${Math.min(id, x.id)}? The newer ticket is closed and its conversation moves to the older one.`) && merge.mutate(x.id)} data-testid={`button-merge-${x.id}`}>
                Merge into #{Math.min(id, x.id)}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
