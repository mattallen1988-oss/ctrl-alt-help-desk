import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

type Triage = { category: string | null; priority: string | null; why: string };

/** Suggestion buttons for the ticket page. Shows nothing unless an administrator turned the helpers on. */
export function AiHelpers({ ticketId, onDraft }: { ticketId: number; onDraft: (text: string) => void }) {
  const { toast } = useToast();
  const on = useQuery<{ enabled: boolean }>({ queryKey: ["/api/ai/status"] });
  const [summary, setSummary] = useState(""), [triage, setTriage] = useState<Triage | null>(null);
  const fail = (e: Error) => toast({ title: "AI helper", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" });
  const sum = useMutation({ mutationFn: () => api<{ text: string }>("POST", `/api/tickets/${ticketId}/ai/summary`, {}), onSuccess: (r) => setSummary(r.text), onError: fail });
  const reply = useMutation({ mutationFn: () => api<{ text: string }>("POST", `/api/tickets/${ticketId}/ai/reply`, {}), onSuccess: (r) => { onDraft(r.text); toast({ title: "Draft added to the reply box", description: "Read and edit it before you send." }); }, onError: fail });
  const tri = useMutation({ mutationFn: () => api<Triage>("POST", `/api/tickets/${ticketId}/ai/triage`, {}), onSuccess: setTriage, onError: fail });
  const apply = useMutation({
    mutationFn: () => api("PATCH", `/api/tickets/${ticketId}`, { ...(triage?.category ? { category: triage.category } : {}), ...(triage?.priority ? { priority: triage.priority } : {}) }),
    onSuccess: () => { setTriage(null); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); queryClient.invalidateQueries({ queryKey: ["/api/tickets"] }); },
    onError: fail,
  });
  if (!on.data?.enabled) return null;
  return (
    <div className="space-y-2 rounded-md border border-dashed p-3 text-sm" data-testid="ai-helpers">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground"><Sparkles className="size-3.5" /> AI helpers (suggestions only)</span>
        <Button size="sm" variant="outline" disabled={sum.isPending} onClick={() => sum.mutate()} data-testid="button-ai-summary">{sum.isPending ? "Working..." : "Summarize"}</Button>
        <Button size="sm" variant="outline" disabled={reply.isPending} onClick={() => reply.mutate()} data-testid="button-ai-reply">{reply.isPending ? "Working..." : "Draft a reply"}</Button>
        <Button size="sm" variant="outline" disabled={tri.isPending} onClick={() => tri.mutate()} data-testid="button-ai-triage">{tri.isPending ? "Working..." : "Suggest category and priority"}</Button>
      </div>
      {summary ? <div className="rounded-md bg-muted p-2" data-testid="ai-summary"><p className="whitespace-pre-line wrap-anywhere">{summary}</p><Button size="sm" variant="ghost" onClick={() => setSummary("")}>Dismiss</Button></div> : null}
      {triage ? <div className="rounded-md bg-muted p-2" data-testid="ai-triage"><p>Suggested: {triage.category ? `category ${triage.category}` : ""}{triage.category && triage.priority ? ", " : ""}{triage.priority ? `priority ${triage.priority}` : ""}. {triage.why}</p><div className="mt-1 flex gap-2"><Button size="sm" disabled={apply.isPending} onClick={() => apply.mutate()} data-testid="button-ai-apply">Apply</Button><Button size="sm" variant="ghost" onClick={() => setTriage(null)}>Dismiss</Button></div></div> : null}
      <p className="text-xs text-muted-foreground">Ran on your own model server. Names, emails and phone numbers are removed first. Never used on CJIS tickets. Check the answer before you use it.</p>
    </div>
  );
}
