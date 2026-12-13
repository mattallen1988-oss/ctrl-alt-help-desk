import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, queryClient } from "@/lib/queryClient";
import { Trash2 } from "lucide-react";
import type { FieldDef } from "@/components/ticket-structure";

const TYPES = [["text", "Text"], ["number", "Number"], ["date", "Date"], ["dropdown", "Dropdown"], ["checkbox", "Checkbox"]] as const;

export function FieldsPanel() {
  const key = ["/api/custom-fields"];
  const { data } = useQuery<{ fields: FieldDef[]; max: number }>({ queryKey: key });
  const { data: fam } = useQuery<{ blockClose: boolean }>({ queryKey: ["/api/settings/family"] });
  const { data: tags } = useQuery<{ tag: string; count: number }[]>({ queryKey: ["/api/tags"] });
  const [label, setLabel] = useState("");
  const [type, setType] = useState<string>("text");
  const [options, setOptions] = useState("");
  const [onForm, setOnForm] = useState(false);
  const [msg, setMsg] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => api("POST", "/api/settings/custom-fields", { label, type, onForm, options: options.split(",").map((o) => o.trim()).filter(Boolean) }),
    onSuccess: () => { setLabel(""); setOptions(""); setOnForm(false); setMsg(""); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const patch = useMutation({ mutationFn: (v: { id: number; body: object }) => api("PUT", `/api/settings/custom-fields/${v.id}`, v.body), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/settings/custom-fields/${id}`), onSuccess: refresh });
  const guard = useMutation({ mutationFn: (blockClose: boolean) => api("PUT", "/api/settings/family", { blockClose }), onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/settings/family"] }) });
  const dropTag = useMutation({ mutationFn: (t: string) => api("DELETE", `/api/tags/${encodeURIComponent(t)}`), onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/tags"] }); queryClient.invalidateQueries({ queryKey: ["/api/tickets"] }); } });

  return (
    <div className="space-y-8 py-4" data-testid="panel-fields">
      <section className="space-y-3">
        <h3 className="font-semibold">Custom fields</h3>
        <p className="text-sm text-muted-foreground">Extra details that staff can fill in on a ticket, such as a start date or a badge type. Fields are always optional. A field appears on the technician new ticket form only if you switch that on, so the form stays short. Up to {data?.max ?? 20} fields.</p>
        <div className="space-y-2">
          {(data?.fields ?? []).map((f) => (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-sm" data-testid={`field-def-${f.key}`}>
              <div><span className="font-medium">{f.label}</span> <span className="text-xs text-muted-foreground">{f.type}{f.type === "dropdown" ? `: ${f.options.join(", ")}` : ""} · key {f.key}</span></div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={f.onForm} onChange={(e) => patch.mutate({ id: f.id, body: { onForm: e.target.checked } })} /> Show on new ticket form</label>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Delete ${f.label}`} onClick={() => { if (confirm(`Delete ${f.label}? Values saved on tickets are removed too.`)) del.mutate(f.id); }}><Trash2 /></Button>
              </div>
            </div>
          ))}
          {!data?.fields.length && <p className="text-sm text-muted-foreground">No custom fields yet.</p>}
        </div>
        <div className="space-y-3 rounded-lg border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="cf-label">Field name</Label><Input id="cf-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Badge type" data-testid="input-field-label" /></div>
            <div className="space-y-1.5"><Label htmlFor="cf-type">Type</Label>
              <select id="cf-type" className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={type} onChange={(e) => setType(e.target.value)} data-testid="select-field-type">
                {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          {type === "dropdown" && <div className="space-y-1.5"><Label htmlFor="cf-opts">Choices, separated by commas</Label><Input id="cf-opts" value={options} onChange={(e) => setOptions(e.target.value)} placeholder="Staff, Contractor, Volunteer" data-testid="input-field-options" /></div>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onForm} onChange={(e) => setOnForm(e.target.checked)} /> Show on the new ticket form</label>
          {msg && <p role="alert" className="text-sm text-destructive">{msg}</p>}
          <Button onClick={() => add.mutate()} disabled={!label.trim() || add.isPending} data-testid="button-add-field">Add field</Button>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold">Parent and child tickets</h3>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={!!fam?.blockClose} onChange={(e) => guard.mutate(e.target.checked)} data-testid="toggle-block-close" />
          <span>Do not allow a parent ticket to be resolved while its child tickets are still open. This is off by default. When on, it also applies to workflows and bulk changes.</span>
        </label>
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold">Tags in use</h3>
        <p className="text-sm text-muted-foreground">Anyone on the help desk can add tags on a ticket. Remove a tag here to take it off every ticket.</p>
        <div className="flex flex-wrap gap-1.5">
          {(tags ?? []).map((t) => (
            <span key={t.tag} className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs">{t.tag} ({t.count})
              <button type="button" aria-label={`Remove tag ${t.tag} from all tickets`} className="text-muted-foreground hover:text-foreground" onClick={() => { if (confirm(`Remove ${t.tag} from ${t.count} ticket(s)?`)) dropTag.mutate(t.tag); }}>x</button>
            </span>
          ))}
          {!tags?.length && <p className="text-sm text-muted-foreground">No tags yet.</p>}
        </div>
      </section>
    </div>
  );
}
