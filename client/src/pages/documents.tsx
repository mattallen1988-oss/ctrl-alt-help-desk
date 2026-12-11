import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { ArrowDown, ArrowUp, FileText, History, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageHeader, timeAgo } from "@/components/common";
import { VersionHistory, docText } from "@/components/version-history";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient } from "@/lib/queryClient";

const KINDS = [["text", "Short text"], ["longtext", "Long text"], ["date", "Date"], ["number", "Number"], ["choice", "Pick one"], ["yesno", "Yes or no"], ["link", "Web link"]] as const;
type Kind = (typeof KINDS)[number][0];
type Field = { id?: string; label: string; kind: Kind; options: string[]; required: boolean };
type DocType = { id: number; name: string; description: string; fields: (Field & { id: string })[]; documents: number };
type DocSummary = { id: number; typeId: number; typeName: string; title: string; serviceId: number | null; serviceName: string; updated: string; updatedBy: string; summary: string };
type Doc = Omit<DocSummary, "summary"> & { created: string; createdBy: string; data: Record<string, any>; fields: (Field & { id: string })[] };

const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const clean = (m: string) => m.replace(/^\d+:\s*/, "");
const show = (f: Field, v: unknown) => (f.kind === "yesno" ? (v ? "Yes" : "No") : v === undefined || v === "" || v === null ? "" : String(v));

export default function DocumentsPage() {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  const { toast } = useToast();
  const params = useParams<{ id?: string }>();
  const [q, setQ] = useState(""), [typeId, setTypeId] = useState(0);
  const [openId, setOpenId] = useState<number | null>(params.id ? Number(params.id) : null);
  const [edit, setEdit] = useState<{ id?: number; typeId: number; title: string; serviceId: number | null; data: Record<string, any> } | null>(null);
  const [managing, setManaging] = useState(false);
  const types = useQuery<DocType[]>({ queryKey: ["/api/doc-types"] });
  const qs = useMemo(() => ({ q: q.trim(), type: typeId || undefined }), [q, typeId]);
  const list = useQuery<DocSummary[]>({ queryKey: ["/api/documents", qs] });
  const services = useQuery<{ id: number; name: string; retired: boolean }[]>({ queryKey: ["/api/tech-services"], retry: false });
  const inv = () => { queryClient.invalidateQueries({ queryKey: ["/api/documents"] }); queryClient.invalidateQueries({ queryKey: ["/api/doc-types"] }); };
  const save = useMutation({
    mutationFn: (f: NonNullable<typeof edit>) => (f.id ? api("PUT", `/api/documents/${f.id}`, f) : api("POST", "/api/documents", f)) as Promise<Doc>,
    onSuccess: (d) => { inv(); queryClient.invalidateQueries({ queryKey: [`/api/documents/${d.id}`] }); queryClient.invalidateQueries({ queryKey: [`/api/documents/${d.id}/versions`] }); setEdit(null); setOpenId(d.id); toast({ title: "Document saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/documents/${id}`), onSuccess: () => { inv(); setOpenId(null); } });
  const t = (id: number) => types.data?.find((x) => x.id === id);

  return (
    <div>
      <PageHeader
        title="Documents"
        description="Records with fields you define, such as network configurations, vendors and servers. Every change keeps the earlier version."
        actions={<div className="flex gap-2">
          {admin ? <Button size="sm" variant="outline" onClick={() => setManaging(true)} data-testid="button-doc-types"><Settings2 /> Document types</Button> : null}
          {types.data?.length ? <select aria-label="New document of type" className="h-8 rounded-md border border-input bg-primary px-2 text-sm text-primary-foreground" value="" onChange={(e) => e.target.value && setEdit({ typeId: Number(e.target.value), title: "", serviceId: null, data: {} })} data-testid="select-new-document"><option value="">New document...</option>{types.data.map((x) => <option key={x.id} value={x.id} className="text-foreground">{x.name}</option>)}</select> : null}
        </div>}
      />
      <div className="space-y-3 p-4 md:p-6">
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Search documents" className="max-w-sm" placeholder="Search documents" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-doc-search" />
          <select aria-label="Filter by type" className={`${control} w-auto`} value={typeId} onChange={(e) => setTypeId(Number(e.target.value))}><option value={0}>All types</option>{(types.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        </div>
        {list.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : !list.data?.length ? (
          <EmptyState icon={<FileText className="size-6" />} title="No documents found" body={q || typeId ? "Try a different search." : "Choose New document and pick a type to write the first one."} />
        ) : list.data.map((d) => (
          <div key={d.id} className="rounded-md border" data-testid={`row-doc-${d.id}`}>
            <button type="button" className="flex w-full flex-wrap items-center gap-2 p-3 text-left" onClick={() => setOpenId(openId === d.id ? null : d.id)} aria-expanded={openId === d.id} data-testid={`button-doc-${d.id}`}>
              <span className="min-w-0 flex-1"><span className="font-medium wrap-anywhere">{d.title}</span><span className="block text-xs text-muted-foreground wrap-anywhere">{d.summary}</span></span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{d.typeName}</span>
              {d.serviceName ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{d.serviceName}</span> : null}
              <span className="text-xs text-muted-foreground">{timeAgo(d.updated)} by {d.updatedBy}</span>
            </button>
            {openId === d.id ? <DocView id={d.id} admin={admin} onEdit={(x) => setEdit({ id: x.id, typeId: x.typeId, title: x.title, serviceId: x.serviceId, data: { ...x.data } })} onDelete={() => confirm(`Delete "${d.title}" and its history?`) && del.mutate(d.id)} /> : null}
          </div>
        ))}
      </div>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
          {edit ? (() => {
            const ty = t(edit.typeId);
            return <>
              <DialogHeader><DialogTitle>{edit.id ? "Edit document" : `New ${ty?.name.toLowerCase() ?? "document"}`}</DialogTitle><DialogDescription>Do not store passwords or secrets here. {ty?.description}</DialogDescription></DialogHeader>
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
                <div className="space-y-1.5"><Label htmlFor="d-title">Title</Label><Input id="d-title" required minLength={2} maxLength={120} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} data-testid="input-doc-title" /></div>
                {ty?.fields.map((f) => <FieldInput key={f.id} f={f} value={edit.data[f.id]} onChange={(v) => setEdit({ ...edit, data: { ...edit.data, [f.id]: v } })} />)}
                {services.data?.length ? <div className="space-y-1.5"><Label htmlFor="d-svc">Technical service (optional)</Label><select id="d-svc" className={control} value={edit.serviceId ?? ""} onChange={(e) => setEdit({ ...edit, serviceId: e.target.value ? Number(e.target.value) : null })}><option value="">None</option>{services.data.filter((s) => !s.retired || s.id === edit.serviceId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div> : null}
                <DialogFooter><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button type="submit" disabled={save.isPending} data-testid="button-save-doc">Save</Button></DialogFooter>
              </form>
            </>;
          })() : null}
        </DialogContent>
      </Dialog>
      {admin ? <TypeManager open={managing} onClose={() => setManaging(false)} types={types.data ?? []} /> : null}
    </div>
  );
}

function FieldInput({ f, value, onChange }: { f: Field & { id: string }; value: any; onChange: (v: any) => void }) {
  const id = `fld-${f.id}`, label = <Label htmlFor={id}>{f.label}{f.required ? "" : " (optional)"}</Label>;
  if (f.kind === "yesno") return <label className="flex items-center gap-2 text-sm"><Switch checked={!!value} onCheckedChange={onChange} /> {f.label}</label>;
  return (
    <div className="space-y-1.5">{label}
      {f.kind === "longtext" ? <Textarea id={id} rows={4} maxLength={6000} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
        : f.kind === "choice" ? <select id={id} required={f.required} className={control} value={value ?? ""} onChange={(e) => onChange(e.target.value)}><option value="">Choose...</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
        : <Input id={id} required={f.required} type={f.kind === "date" ? "date" : f.kind === "number" ? "number" : f.kind === "link" ? "url" : "text"} step="any" maxLength={f.kind === "link" ? 500 : 300} placeholder={f.kind === "link" ? "https://" : undefined} value={value ?? ""} onChange={(e) => onChange(f.kind === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value)} />}
    </div>
  );
}

function DocView({ id, admin, onEdit, onDelete }: { id: number; admin: boolean; onEdit: (d: Doc) => void; onDelete: () => void }) {
  const { data } = useQuery<Doc>({ queryKey: [`/api/documents/${id}`] });
  const [history, setHistory] = useState(false);
  if (!data) return <p className="border-t p-3 text-sm text-muted-foreground">Loading...</p>;
  return (
    <div className="space-y-3 border-t p-3 text-sm" data-testid={`detail-doc-${id}`}>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {data.fields.map((f) => {
          const v = show(f, data.data[f.id]);
          if (!v) return null;
          return <div key={f.id} className={f.kind === "longtext" ? "sm:col-span-2" : ""}><dt className="text-xs text-muted-foreground">{f.label}</dt><dd className="whitespace-pre-wrap wrap-anywhere">{f.kind === "link" ? <a className="text-primary underline" href={v} target="_blank" rel="noreferrer noopener">{v}</a> : v}</dd></div>;
        })}
      </dl>
      <p className="text-xs text-muted-foreground">Created by {data.createdBy}. Last changed {timeAgo(data.updated)} by {data.updatedBy}.{data.serviceName ? <> Service: <Link href="/tech-services" className="underline">{data.serviceName}</Link>.</> : null}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => onEdit(data)} data-testid={`button-edit-doc-${id}`}><Pencil /> Edit</Button>
        <Button size="sm" variant="outline" onClick={() => setHistory(!history)} data-testid={`button-history-doc-${id}`}><History /> History</Button>
        {admin ? <Button size="sm" variant="ghost" onClick={onDelete}><Trash2 /> Delete</Button> : null}
      </div>
      {history ? <VersionHistory base={`/api/documents/${id}`} current={docText({ title: data.title, data: data.data }, data.fields)} toText={(d) => docText(d.snapshot, data.fields)} canRestore /> : null}
    </div>
  );
}

type TypeForm = { id?: number; name: string; description: string; fields: Field[] };
const blankField = (): Field => ({ label: "", kind: "text", options: [], required: false });

function TypeManager({ open, onClose, types }: { open: boolean; onClose: () => void; types: DocType[] }) {
  const { toast } = useToast();
  const [edit, setEdit] = useState<TypeForm | null>(null);
  const inv = () => queryClient.invalidateQueries({ queryKey: ["/api/doc-types"] });
  const save = useMutation({
    mutationFn: (f: TypeForm) => (f.id ? api("PUT", `/api/doc-types/${f.id}`, f) : api("POST", "/api/doc-types", f)),
    onSuccess: () => { inv(); setEdit(null); toast({ title: "Document type saved" }); },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `/api/doc-types/${id}`), onSuccess: inv, onError: (e: Error) => toast({ title: "Could not delete", description: clean(e.message), variant: "destructive" }) });
  const setField = (i: number, p: Partial<Field>) => setEdit((e) => e && { ...e, fields: e.fields.map((f, j) => (j === i ? { ...f, ...p } : f)) });
  const move = (i: number, d: number) => setEdit((e) => { if (!e) return e; const a = [...e.fields]; [a[i], a[i + d]] = [a[i + d], a[i]]; return { ...e, fields: a }; });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && (setEdit(null), onClose())}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{edit ? (edit.id ? "Edit document type" : "New document type") : "Document types"}</DialogTitle><DialogDescription>A type is a list of fields. Staff fill in documents of that type. Renaming a field keeps what was already entered.</DialogDescription></DialogHeader>
        {!edit ? (
          <div className="space-y-2">
            {types.map((x) => (
              <div key={x.id} className="flex items-center gap-2 rounded-md border p-2 text-sm" data-testid={`row-type-${x.id}`}>
                <span className="min-w-0 flex-1"><span className="font-medium">{x.name}</span><span className="block text-xs text-muted-foreground">{x.fields.length} fields · {x.documents} document{x.documents === 1 ? "" : "s"}</span></span>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Edit ${x.name}`} onClick={() => setEdit({ id: x.id, name: x.name, description: x.description, fields: x.fields.map((f) => ({ ...f })) })}><Pencil /></Button>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Delete ${x.name}`} onClick={() => confirm(`Delete the type "${x.name}"?`) && del.mutate(x.id)}><Trash2 /></Button>
              </div>
            ))}
            <Button size="sm" onClick={() => setEdit({ name: "", description: "", fields: [{ ...blankField(), label: "Notes", kind: "longtext" }] })} data-testid="button-add-type"><Plus /> New type</Button>
          </div>
        ) : (
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
            <div className="space-y-1.5"><Label htmlFor="t-name">Name</Label><Input id="t-name" required minLength={2} maxLength={60} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-testid="input-type-name" /></div>
            <div className="space-y-1.5"><Label htmlFor="t-desc">What it is for (optional)</Label><Input id="t-desc" maxLength={300} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></div>
            <fieldset className="space-y-2"><legend className="text-sm font-medium">Fields</legend>
              {edit.fields.map((f, i) => (
                <div key={i} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_9rem_auto]" data-testid={`type-field-${i}`}>
                  <Input aria-label="Field label" placeholder="Label" required maxLength={60} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
                  <select aria-label="Field type" className={control} value={f.kind} onChange={(e) => setField(i, { kind: e.target.value as Kind })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                  <div className="flex items-center gap-1">
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move down" disabled={i === edit.fields.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Remove field" onClick={() => setEdit({ ...edit, fields: edit.fields.filter((_, j) => j !== i) })}><Trash2 /></Button>
                  </div>
                  {f.kind === "choice" ? <Textarea className="sm:col-span-3" rows={3} aria-label="Choices, one per line" placeholder={"One choice per line"} value={f.options.join("\n")} onChange={(e) => setField(i, { options: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} /> : null}
                  {f.kind !== "yesno" ? <label className="flex items-center gap-2 text-sm sm:col-span-3"><Switch checked={f.required} onCheckedChange={(v) => setField(i, { required: v })} /> Required</label> : null}
                </div>
              ))}
              {edit.fields.length < 30 ? <Button type="button" size="sm" variant="outline" onClick={() => setEdit({ ...edit, fields: [...edit.fields, blankField()] })} data-testid="button-add-field"><Plus /> Add field</Button> : null}
            </fieldset>
            <DialogFooter><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Back</Button><Button type="submit" disabled={save.isPending} data-testid="button-save-type">Save type</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
