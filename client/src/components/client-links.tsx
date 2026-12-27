import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

/** One private request link for each client, to copy and send. */
export function ClientLinks({ base }: { base: string }) {
  const { toast } = useToast();
  const { data } = useQuery<{ name: string; key: string }[]>({ queryKey: ["/api/settings/clients"] });
  const renew = useMutation({
    mutationFn: (name: string) => api("POST", "/api/settings/clients/new-link", { name }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/settings/clients"] }); toast({ title: "New link made", description: "The old link no longer works." }); },
    onError: (e: Error) => toast({ title: "Could not make a new link", description: e.message, variant: "destructive" }),
  });
  return (
    <ul className="space-y-2" data-testid="client-links">
      {(data ?? []).map((c) => {
        const url = `${base}/#/for/${c.key}`;
        return (
          <li key={c.key} className="rounded-md border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{c.name}</span>
              <span className="flex gap-1">
                <Button type="button" size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => toast({ title: `Link for ${c.name} copied` }), () => toast({ title: "Copy it by hand", description: url }))} data-testid={`button-copy-client-${c.key}`}><Copy /> Copy link</Button>
                <Button type="button" size="sm" variant="ghost" disabled={renew.isPending} onClick={() => confirm(`Make a new link for ${c.name}? Their current link stops working.`) && renew.mutate(c.name)}>New link</Button>
              </span>
            </div>
            <code className="mt-1 block break-all text-xs text-muted-foreground" data-testid="text-client-link">{url}</code>
          </li>
        );
      })}
    </ul>
  );
}

/** "Who sees this" picker for notices and articles. Shows nothing unless clients are kept separate. */
export function ClientPicker({ clients, value, onChange, testid }: { clients: string[]; value: string | null; onChange: (v: string) => void; testid: string }) {
  if (!clients.length) return null;
  return (
    <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm sm:w-auto" value={value === null ? "?" : value} onChange={(e) => onChange(e.target.value)} aria-label="Which client sees this" data-testid={testid}>
      <option value="?" disabled>Which client sees this?</option>
      {clients.map((c) => <option key={c} value={c}>{c} only</option>)}
      <option value="">All clients</option>
    </select>
  );
}
