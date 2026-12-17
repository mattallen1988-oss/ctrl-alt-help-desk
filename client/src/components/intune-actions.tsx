import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api, queryClient } from "@/lib/queryClient";
import { timeAgo } from "@/components/common";

type Info = { enabled: boolean; actions: { key: string; label: string; disruptive: boolean; scope: string }[]; history: { action: string; deviceName: string; userName: string; ok: number; detail: string; created: string }[] };

/** Action buttons under one device on a ticket */
export function DeviceActions({ ticketId, deviceId, deviceName }: { ticketId: number; deviceId: string; deviceName: string }) {
  const key = [`/api/tickets/${ticketId}/intune/actions`];
  const { data } = useQuery<Info>({ queryKey: key });
  const [msg, setMsg] = useState("");
  const run = useMutation({
    mutationFn: (a: { key: string; disruptive: boolean }) => api("POST", `/api/tickets/${ticketId}/intune/${deviceId}/${a.key}`, a.disruptive ? { confirm: true } : {}) as Promise<{ message: string }>,
    onSuccess: (r) => { setMsg(r.message); queryClient.invalidateQueries({ queryKey: key }); queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId] }); },
    onError: (e: Error) => setMsg(e.message),
  });
  if (!data?.enabled || !data.actions.length) return null;
  const mine = data.history.filter((h) => h.deviceName === deviceName).slice(0, 3);
  return (
    <div className="mt-2 space-y-2" data-testid={`intune-actions-${deviceId}`}>
      <div className="flex flex-wrap gap-2">
        {data.actions.map((a) => (
          <Button key={a.key} size="sm" variant="outline" disabled={run.isPending} data-testid={`button-intune-${a.key}`}
            onClick={() => { if (!a.disruptive || confirm(`${a.label} on ${deviceName}? This will ${a.scope}.`)) run.mutate(a); }}>
            {a.label}
          </Button>
        ))}
      </div>
      {msg ? <p className="text-xs" role="status">{msg}</p> : null}
      {mine.map((h, i) => <p key={i} className="text-xs text-muted-foreground">{h.ok ? "Sent" : "Failed"}: {h.action} by {h.userName}, {timeAgo(h.created)}</p>)}
    </div>
  );
}

type Cfg = { enabled: boolean; allowed: string[]; connected: boolean; actions: { key: string; label: string; disruptive: boolean; scope: string }[] };

/** Settings, Identity and devices: turn actions on and pick which ones */
export function IntuneActionsSettings() {
  const k = ["/api/settings/intune-actions"];
  const { data } = useQuery<Cfg>({ queryKey: k });
  const [msg, setMsg] = useState("");
  const save = useMutation({
    mutationFn: (b: { enabled: boolean; allowed: string[] }) => api("PUT", k[0], b),
    onSuccess: () => { setMsg("Saved"); queryClient.invalidateQueries({ queryKey: k }); },
    onError: (e: Error) => setMsg(e.message),
  });
  if (!data) return null;
  const toggle = (key: string, on: boolean) => save.mutate({ enabled: data.enabled, allowed: on ? [...data.allowed, key] : data.allowed.filter((x) => x !== key) });
  return (
    <section className="space-y-3 rounded-md border p-4 text-sm" data-testid="panel-intune-actions">
      <div>
        <h3 className="font-semibold">Intune device actions</h3>
        <p className="text-xs text-muted-foreground">Lets agents act on the requester's managed device from a ticket. Each action is checked against the requester, logged in the audit log and noted on the ticket. Wipe, retire and delete are never offered. The Intune app needs the DeviceManagementManagedDevices.PrivilegedOperations.All permission with admin consent.{data.connected ? "" : " Intune is not connected yet."}</p>
      </div>
      <label className="flex items-center gap-2"><Checkbox checked={data.enabled} onCheckedChange={(v) => save.mutate({ enabled: v === true, allowed: data.allowed })} data-testid="check-intune-actions-enabled" /> Allow device actions from tickets</label>
      <div className="space-y-1.5 pl-6">
        {data.actions.map((a) => (
          <label key={a.key} className="flex items-center gap-2"><Checkbox checked={data.allowed.includes(a.key)} disabled={!data.enabled} onCheckedChange={(v) => toggle(a.key, v === true)} data-testid={`check-intune-action-${a.key}`} />
            {a.label}{a.disruptive ? <span className="text-xs text-muted-foreground"> (asks for confirmation)</span> : null}</label>
        ))}
      </div>
      {msg ? <p className="text-xs text-muted-foreground" role="status">{msg}</p> : null}
    </section>
  );
}
