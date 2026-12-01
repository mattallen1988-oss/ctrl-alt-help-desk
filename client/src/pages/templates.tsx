import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ClipboardList, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageHeader, cap } from "@/components/common";
import type { TplField } from "@/components/template-fields";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const KINDS: [TplField["kind"], string][] = [["text", "Short answer"], ["longtext", "Long answer"], ["choice", "Pick one"], ["yesno", "Yes or no"], ["date", "Date"]];

type Tpl = { id?: number; name: string; description: string; icon: string; active: boolean; type: string; priority: string; category: string; team: string; subjectField: string; fields: TplField[] };

const blank = (category = ""): Tpl => ({ name: "", description: "", icon: "help", active: true, type: "request", priority: "normal", category, team: "", subjectField: "", fields: [] });
const slug = (label: string, taken: string[]) => {
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9]+/, "") || "q").slice(0, 24);
  let id = base, n = 2;
  while (taken.includes(id)) id = `${base}_${n++}`;
  return id;
};

export function TemplatesPage() {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<(Tpl & { id: number })[]>({ queryKey: ["/api/templates"] });
  const { data: settings } = useQuery<{ categories: string[]; supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"] });
  const [edit, setEdit] = useState<Tpl | null>(null);
  const inv = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
    queryClient.invalidateQueries({ queryKey: ["/api/portal/templates"] });
  };
  const save = useMutation({
    mutationFn: (t: Tpl) => (t.id ? api("PUT", `/api/templates/${t.id}`, t) : api("POST", "/api/templates", t)),
    onSuccess: () => {
      inv();
      setEdit(null);
      toast({ title: "Template saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const toggle = useMutation({ mutationFn: (t: Tpl) => api("PUT", `/api/templates/${t.id}`, { ...t, active: !t.active }), onSuccess: inv });
  const remove = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/templates/${id}`), onSuccess: inv });
  const reorder = useMutation({ mutationFn: (ids: number[]) => api("PUT", "/api/templates/order", { ids }), onSuccess: inv });
  const move = (i: number, d: number) => {
    const ids = data!.map((t) => t.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorder.mutate(ids);
  };
  const set = (patch: Partial<Tpl>) => setEdit((e) => (e ? { ...e, ...patch } : e));
  const setField = (i: number, patch: Partial<TplField>) => setEdit((e) => (e ? { ...e, fields: e.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) } : e));

  return (
    <div>
      <PageHeader
        title="Ticket templates"
        description="Request types on the portal. Each asks only the questions it needs and sets the type, priority, category and team."
        actions={<Button size="sm" onClick={() => setEdit(blank(settings?.categories[0] ?? ""))} data-testid="button-add-template"><Plus /> New template</Button>}
      />
      <div className="space-y-2 p-4 md:p-6">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : !data?.length ? (
          <EmptyState icon={<ClipboardList className="size-6" />} title="No templates" body="Without templates the portal shows the open request form." />
        ) : (
          data.map((t, i) => (
            <div key={t.id} className={`flex flex-wrap items-center gap-3 rounded-md border p-3 ${t.active ? "" : "opacity-60"}`} data-testid={`row-template-${t.id}`}>
              <div className="flex flex-col">
                <Button size="icon" variant="ghost" className="size-6" aria-label="Move up" disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button size="icon" variant="ghost" className="size-6" aria-label="Move down" disabled={i === data.length - 1 || reorder.isPending} onClick={() => move(i, 1)}><ArrowDown /></Button>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-medium wrap-anywhere">{t.name}</div>
                <div className="text-xs text-muted-foreground">
                  {t.fields.length} question{t.fields.length === 1 ? "" : "s"} · {cap(t.type)} · {cap(t.priority)} · {t.category}
                  {t.team ? ` · ${t.team}` : ""}
                </div>
              </div>
              <Switch checked={t.active} onCheckedChange={() => toggle.mutate(t)} aria-label={`Show ${t.name} on the portal`} data-testid={`switch-template-${t.id}`} />
              <Button size="icon" variant="ghost" className="size-8" aria-label="Edit" onClick={() => setEdit(structuredClone(t))} data-testid={`button-edit-template-${t.id}`}><Pencil /></Button>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Delete" onClick={() => confirm(`Delete the template "${t.name}"? Tickets already created stay.`) && remove.mutate(t.id)}><Trash2 /></Button>
            </div>
          ))
        )}
      </div>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{edit?.id ? "Edit template" : "New template"}</DialogTitle>
            <DialogDescription>Keep it short. Staff finish forms with fewer questions.</DialogDescription>
          </DialogHeader>
          {edit ? (
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
              <div className="space-y-1.5"><Label htmlFor="t-name">Name</Label><Input id="t-name" required minLength={2} maxLength={80} value={edit.name} onChange={(e) => set({ name: e.target.value })} data-testid="input-template-name" /></div>
              <div className="space-y-1.5"><Label htmlFor="t-desc">Short description (optional)</Label><Input id="t-desc" maxLength={200} value={edit.description} onChange={(e) => set({ description: e.target.value })} /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="t-type">Type</Label><select id="t-type" className={control} value={edit.type} onChange={(e) => set({ type: e.target.value })}><option value="incident">Incident (broken)</option><option value="request">Request (needs something)</option></select></div>
                <div className="space-y-1.5"><Label htmlFor="t-pri">Priority</Label><select id="t-pri" className={control} value={edit.priority} onChange={(e) => set({ priority: e.target.value })}>{["low", "normal", "high", "urgent"].map((p) => <option key={p} value={p}>{cap(p)}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="t-cat">Category</Label><select id="t-cat" className={control} required value={edit.category} onChange={(e) => set({ category: e.target.value })}>{(settings?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="t-team">Team</Label><select id="t-team" className={control} value={edit.team} onChange={(e) => set({ team: e.target.value })}><option value="">Route by category</option>{(settings?.supportTeams ?? []).map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</select></div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Questions ({edit.fields.length} of 12)</Label>
                  <Button type="button" size="sm" variant="outline" disabled={edit.fields.length >= 12} onClick={() => set({ fields: [...edit.fields, { id: slug("question", edit.fields.map((f) => f.id)), label: "", kind: "text", required: false, options: [], help: "" }] })} data-testid="button-add-question"><Plus /> Add question</Button>
                </div>
                {edit.fields.map((f, i) => (
                  <div key={f.id} className="space-y-2 rounded-md border p-3" data-testid={`question-${i}`}>
                    <div className="flex gap-2">
                      <Input aria-label="Question" required maxLength={80} placeholder="Question" value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
                      <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0" aria-label="Remove question" onClick={() => set({ fields: edit.fields.filter((_, j) => j !== i), subjectField: edit.subjectField === f.id ? "" : edit.subjectField })}><X /></Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <select aria-label="Answer type" className={control + " max-w-[10rem]"} value={f.kind} onChange={(e) => setField(i, { kind: e.target.value as TplField["kind"] })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                      <label className="flex items-center gap-2 text-sm"><Switch checked={f.required} onCheckedChange={(v) => setField(i, { required: v })} /> Required</label>
                    </div>
                    {f.kind === "choice" ? <Textarea aria-label="Choices, one per line" rows={3} placeholder="One choice per line" value={f.options.join("\n")} onChange={(e) => setField(i, { options: e.target.value.split("\n").map((o) => o.trim()).filter(Boolean) })} /> : null}
                    <Input aria-label="Help text" maxLength={200} placeholder="Help text (optional)" value={f.help} onChange={(e) => setField(i, { help: e.target.value })} />
                  </div>
                ))}
              </div>
              {edit.fields.some((f) => f.kind !== "longtext") ? (
                <div className="space-y-1.5">
                  <Label htmlFor="t-subj">Add this answer to the ticket subject</Label>
                  <select id="t-subj" className={control} value={edit.subjectField} onChange={(e) => set({ subjectField: e.target.value })}>
                    <option value="">None, use the template name only</option>
                    {edit.fields.filter((f) => f.kind !== "longtext").map((f) => <option key={f.id} value={f.id}>{f.label || "(untitled)"}</option>)}
                  </select>
                </div>
              ) : null}
              <label className="flex items-center gap-2 text-sm"><Switch checked={edit.active} onCheckedChange={(v) => set({ active: v })} /> Show on the portal</label>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
                <Button type="submit" disabled={save.isPending} data-testid="button-save-template">{save.isPending ? "Saving..." : "Save template"}</Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
