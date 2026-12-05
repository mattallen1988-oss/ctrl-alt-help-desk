import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

export function DiagnosticsPanel({ id, email }: { id: number; email?: string | null }) {
  const { toast } = useToast();
  const [link, setLink] = useState("");
  const info = useQuery<{ pending: number; reports: { host: string; collectedAt: string }[] }>({ queryKey: [`/api/tickets/${id}/diagnostics`], refetchInterval: 20000 });
  const make = useMutation({
    mutationFn: (send: boolean) => api<{ link: string; emailed: boolean }>("POST", `/api/tickets/${id}/diagnostics`, { send }),
    onSuccess: (r) => {
      setLink(r.link);
      queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}/diagnostics`] });
      queryClient.invalidateQueries({ queryKey: [`/api/tickets/${id}`] });
      toast({ title: r.emailed ? "Link emailed to the requester" : "Link created" });
    },
    onError: (e: Error) => toast({ title: "That did not work", description: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  const last = info.data?.reports[0];
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm" data-testid="diagnostics-panel">
      <div className="flex items-center gap-2 font-semibold"><Stethoscope className="size-4" /> Diagnostics</div>
      <p className="text-muted-foreground">Send a one-time link. The person runs a read-only check, reviews it, and chooses to send it. The report lands here as an internal note.</p>
      {last ? <p className="text-xs" data-testid="diag-last">Last report from {last.host} on {new Date(last.collectedAt).toLocaleString()}.</p> : null}
      {info.data?.pending ? <p className="text-xs text-muted-foreground">{info.data.pending} link{info.data.pending === 1 ? "" : "s"} waiting to be used.</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={make.isPending} onClick={() => make.mutate(false)} data-testid="button-diag-link">Create link</Button>
        {email ? <Button size="sm" variant="outline" disabled={make.isPending} onClick={() => make.mutate(true)} data-testid="button-diag-email">Email it to the requester</Button> : null}
      </div>
      {link ? (
        <div className="space-y-1">
          <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="h-8 w-full rounded-md border bg-muted/40 px-2 text-xs" data-testid="input-diag-link" />
          <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(link); toast({ title: "Copied" }); }}>Copy</Button>
        </div>
      ) : null}
    </div>
  );
}
