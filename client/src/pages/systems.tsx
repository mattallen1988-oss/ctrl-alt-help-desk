import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageHeader, timeAgo } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import type { Check, Uptime } from "@/components/systems-banner";

const dot: Record<string, string> = { up: "bg-emerald-500", down: "bg-red-600", unknown: "bg-slate-400", paused: "bg-slate-400", maintenance: "bg-amber-500" };
const label: Record<string, string> = { up: "Up", down: "Down", unknown: "Checking", paused: "Paused", maintenance: "Maintenance" };
const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/uptime"] });

function History({ id }: { id: number }) {
  const q = useQuery<{ state: string; detail: string; at: string }[]>({ queryKey: [`/api/uptime/${id}/events`] });
  if (!q.data?.length) return <p className="text-xs text-muted-foreground">No outages in the last 30 days.</p>;
  return <ul className="space-y-0.5 text-xs">{q.data.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString()}: {e.state === "down" ? `Went down${e.detail ? ` (${e.detail})` : ""}` : "Came back up"}</li>)}</ul>;
}

export default function SystemsPage() {
  const { toast } = useToast();
  const isAdmin = useAuth().user?.role === "admin";
  const q = useQuery<Uptime>({ queryKey: ["/api/uptime"], refetchInterval: 15000 });
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [more, setMore] = useState(false);
  const [interval, setIntervalS] = useState(60);
  const [failAfter, setFailAfter] = useState(2);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const msg = (e: Error) => e.message.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, "");
  const add = useMutation({
    mutationFn: () => api("POST", "/api/uptime", { name, target, intervalSeconds: interval, failAfter }),
    onSuccess: () => { refresh(); setName(""); setTarget(""); setErr(""); toast({ title: "System added" }); },
    onError: (e: Error) => setErr(msg(e)),
  });
  const act = useMutation({
    mutationFn: ({ method, url, body }: { method: string; url: string; body?: unknown }) => api(method, url, body),
    onSuccess: refresh,
    onError: (e: Error) => toast({ title: msg(e), variant: "destructive" }),
  });
  const checks = q.data?.checks ?? [];
  const down = checks.filter((c) => c.state === "down").length;
  return (
    <div className="flex flex-col">
      <PageHeader title="Systems" description="Watches the systems you list and shows a red bar on every screen and on the wallboards when one stops answering." />
      <div className="space-y-4 px-4 pb-8 md:px-6">
        <p className={`rounded-md border p-3 text-sm font-semibold ${down ? "border-red-600 bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100" : "border-emerald-600 bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"}`} role="status" data-testid="systems-summary">
          {!checks.length ? "No systems are being watched yet." : down ? `${down} of ${checks.length} systems down` : `All ${checks.length} systems are answering`}{q.data?.maintenance ? ". Maintenance is in progress, so alerts are paused." : ""}
        </p>
        {isAdmin && (
          <div className="space-y-3 rounded-md border p-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-sm">Name<Input value={name} onChange={(e) => setName(e.target.value)} placeholder="CAD server" data-testid="input-system-name" /></label>
              <label className="text-sm">Web address, or host and port<Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="https://cad.example.org or 10.0.0.5:443" data-testid="input-system-target" /></label>
            </div>
            <button type="button" className="text-sm underline" onClick={() => setMore(!more)}>{more ? "Hide options" : "Options"}</button>
            {more && (
              <div className="grid gap-3 md:grid-cols-2">
                <label className="text-sm">Check every (seconds, 30 or more)<Input type="number" min={30} value={interval} onChange={(e) => setIntervalS(Number(e.target.value))} /></label>
                <label className="text-sm">Down after this many failed checks<Input type="number" min={1} max={10} value={failAfter} onChange={(e) => setFailAfter(Number(e.target.value))} /></label>
              </div>
            )}
            {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
            <Button onClick={() => add.mutate()} disabled={add.isPending} data-testid="button-system-add">{add.isPending ? "Checking…" : "Add system"}</Button>
          </div>
        )}
        <div className="divide-y rounded-md border">
          {checks.map((c: Check) => (
            <div key={c.id} className="space-y-1 p-3 text-sm" data-testid={`system-${c.id}`}>
              <div className="flex flex-wrap items-center gap-3">
                <span className={`h-3 w-3 shrink-0 rounded-full ${dot[c.state]}`} aria-hidden />
                <strong>{c.name}</strong>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{label[c.state]}</span>
                <span className="text-muted-foreground">{c.target}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {c.lastChecked ? `Checked ${timeAgo(c.lastChecked)}` : "Not checked yet"}{c.latencyMs != null ? ` · ${c.latencyMs} ms` : ""}{c.state === "down" && c.since ? ` · down since ${new Date(c.since).toLocaleString()}` : ""}
                </span>
              </div>
              {c.state === "down" && c.lastError && <p className="text-xs text-red-700 dark:text-red-300">Last error: {c.lastError}</p>}
              <div className="flex gap-3 text-xs">
                <button type="button" className="underline" onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Hide history" : "History"}</button>
                {isAdmin && <>
                  <button type="button" className="underline" onClick={() => act.mutate({ method: "POST", url: `/api/uptime/${c.id}/check` })}>Check now</button>
                  <button type="button" className="underline" onClick={() => act.mutate({ method: "PUT", url: `/api/uptime/${c.id}`, body: { name: c.name, target: c.target, intervalSeconds: c.intervalSeconds, timeoutSeconds: c.timeoutSeconds, failAfter: c.failAfter, enabled: !c.enabled } })}>{c.enabled ? "Pause" : "Resume"}</button>
                  <button type="button" className="underline" onClick={() => window.confirm(`Stop watching "${c.name}"?`) && act.mutate({ method: "DELETE", url: `/api/uptime/${c.id}` })}>Remove</button>
                </>}
              </div>
              {open === c.id && <History id={c.id} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
