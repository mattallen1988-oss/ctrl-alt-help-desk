import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicUser } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { Eye, EyeOff, Mail, X } from "lucide-react";

type W = { id: number; userId: number | null; email: string; name: string; addedBy: string; kind: "agent" | "email" };
type Data = { watchers: W[]; watching: boolean };

export function WatchersCard({ ticketId }: { ticketId: number }) {
  const { user } = useAuth();
  const key = [`/api/tickets/${ticketId}/watchers`];
  const { data } = useQuery<Data>({ queryKey: key });
  const { data: users } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [pick, setPick] = useState("");
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const done = (d: Data) => { queryClient.setQueryData(key, d); queryClient.invalidateQueries({ queryKey: ["/api/stats"] }); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); setMsg(""); };
  const add = useMutation({
    mutationFn: (b: { userId?: number; email?: string }) => api("POST", `/api/tickets/${ticketId}/watchers`, b) as Promise<Data>,
    onSuccess: (d) => { done(d); setPick(""); setEmail(""); },
    onError: (e: Error) => setMsg(e.message),
  });
  const del = useMutation({
    mutationFn: (id: number) => api("DELETE", `/api/tickets/${ticketId}/watchers/${id}`) as Promise<Data>,
    onSuccess: done,
    onError: (e: Error) => setMsg(e.message),
  });
  const mine = data?.watchers.find((w) => w.userId === user?.id);
  const taken = new Set((data?.watchers ?? []).map((w) => w.userId));
  const staff = (users ?? []).filter((u) => u.active && !taken.has(u.id));

  return (
    <div className="space-y-2 rounded-lg border bg-card p-3 text-sm" data-testid="card-watchers">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Watchers and CC</h3>
        {mine ? (
          <Button size="sm" variant="outline" className="h-7" onClick={() => del.mutate(mine.id)} data-testid="button-unwatch"><EyeOff /> Stop watching</Button>
        ) : (
          <Button size="sm" variant="outline" className="h-7" onClick={() => user && add.mutate({ userId: user.id })} data-testid="button-watch"><Eye /> Watch</Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Staff get a browser alert on replies, notes and status changes. People copied by email get technician replies and the resolution notice, and can reply by email.</p>
      {msg && <p role="alert" className="text-xs text-destructive" data-testid="watchers-error">{msg}</p>}
      {!!data?.watchers.length && (
        <ul className="space-y-1">
          {data.watchers.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-2" data-testid={`watcher-${w.id}`}>
              <span className="flex min-w-0 items-center gap-1.5">{w.kind === "email" ? <Mail className="size-3.5 shrink-0" /> : <Eye className="size-3.5 shrink-0" />}<span className="truncate">{w.name}{w.kind === "email" && w.name !== w.email ? <span className="text-muted-foreground"> {w.email}</span> : null}</span></span>
              <Button size="icon" variant="ghost" className="size-6" aria-label={`Remove ${w.name}`} onClick={() => del.mutate(w.id)}><X className="size-3.5" /></Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-1.5">
        <select className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs" aria-label="Add a staff watcher" value={pick} onChange={(e) => { setPick(e.target.value); if (e.target.value) add.mutate({ userId: Number(e.target.value) }); }} data-testid="select-watcher">
          <option value="">Add staff watcher</option>
          {staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (email) add.mutate({ email }); }}>
        <Input className="h-8 text-xs" type="email" placeholder="CC an email address" aria-label="CC an email address" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-cc-email" />
        <Button size="sm" className="h-8" type="submit" disabled={!email || add.isPending} data-testid="button-add-cc">Add</Button>
      </form>
    </div>
  );
}
