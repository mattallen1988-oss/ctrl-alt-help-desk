import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useClients } from "@/lib/client-link";
import { fmtDate } from "@/components/common";

type Person = { id: number; email: string; name: string; client: string; status: "pending" | "active" | "blocked"; created: string };
const LABEL = { pending: "Waiting for approval", active: "Approved", blocked: "Blocked" };

export default function PeoplePage() {
  const { toast } = useToast();
  const clients = useClients();
  const [q, setQ] = useState("");
  const { data, isLoading } = useQuery<Person[]>({ queryKey: ["/api/requesters"] });
  const { data: settings } = useQuery<{ requireRegistration?: boolean }>({ queryKey: ["/api/settings"] });
  const done = () => queryClient.invalidateQueries({ queryKey: ["/api/requesters"] });
  const fail = (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" });
  const save = useMutation({ mutationFn: ({ id, ...body }: { id: number; status?: string; client?: string }) => api("PATCH", `/api/requesters/${id}`, body), onSuccess: done, onError: fail });
  const remove = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/requesters/${id}`), onSuccess: done, onError: fail });
  const busy = save.isPending || remove.isPending;
  const shown = (data ?? []).filter((p) => `${p.name} ${p.email} ${p.client}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      <div>
        <h1 className="text-lg font-semibold">Registered people</h1>
        <p className="text-sm text-muted-foreground">Everyone who registered and confirmed their email address.</p>
      </div>
      {settings && !settings.requireRegistration ? <p className="rounded-md border bg-muted/40 p-3 text-sm">Registration is off, so anyone can send a request and blocking has no effect. Turn on <b>Require registration</b> in <Link href="/settings" className="text-primary">Settings</Link>, under General.</p> : null}
      <Input className="max-w-xs" placeholder="Search people" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
      {isLoading ? null : shown.length === 0 ? <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">{data?.length ? "Nobody matches." : "Nobody has registered yet."}</p> : (
        <ul className="divide-y rounded-lg border bg-background" data-testid="people-list">
          {shown.map((p) => (
            <li key={p.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid={`person-${p.id}`}>
              <div className="min-w-0">
                <div className="font-medium">{p.name}</div>
                <div className="break-all text-sm text-muted-foreground">{p.email}</div>
                <div className="text-xs text-muted-foreground"><span className={p.status === "pending" ? "font-medium text-amber-700 dark:text-amber-300" : p.status === "blocked" ? "font-medium text-destructive" : ""} data-testid={`status-${p.id}`}>{LABEL[p.status]}</span> · Registered {fmtDate(p.created)}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {clients.length ? (
                  <select className="h-9 rounded-md border border-input bg-background px-3 text-sm" aria-label={`Client for ${p.name}`} disabled={busy} value={clients.includes(p.client) ? p.client : ""} onChange={(e) => confirm(`Move ${p.name} to ${e.target.value}? They will send requests as ${e.target.value}.`) && save.mutate({ id: p.id, client: e.target.value })}>
                    <option value="" disabled>Choose a client</option>
                    {clients.map((c) => <option key={c}>{c}</option>)}
                  </select>
                ) : null}
                {p.status !== "active" ? <Button size="sm" disabled={busy} onClick={() => save.mutate({ id: p.id, status: "active" })} data-testid={`approve-${p.id}`}>{p.status === "pending" ? "Approve" : "Unblock"}</Button> : null}
                {p.status !== "blocked" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => confirm(`Block ${p.name}? They are signed out and cannot sign in or send new requests.`) && save.mutate({ id: p.id, status: "blocked" })} data-testid={`block-${p.id}`}>Block</Button> : null}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm(`Remove ${p.name}? Their tickets stay, and they can register again.`) && remove.mutate(p.id)}>Remove</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
