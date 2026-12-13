import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, queryClient } from "@/lib/queryClient";
import { Plus, X, Link2, Unlink } from "lucide-react";
import { StatusPill } from "@/components/common";

const card = "space-y-2 rounded-lg border bg-card p-3 text-sm";

/** Tags: small chips with a single add box. */
export function TagsCard({ ticketId }: { ticketId: number }) {
  const key = [`/api/tickets/${ticketId}/tags`];
  const { data } = useQuery<{ tags: string[]; max: number }>({ queryKey: key });
  const { data: all } = useQuery<{ tag: string; count: number }[]>({ queryKey: ["/api/tags"] });
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const save = useMutation({
    mutationFn: (tags: string[]) => api("PUT", `/api/tickets/${ticketId}/tags`, { tags }) as Promise<{ tags: string[]; max: number }>,
    onSuccess: (d) => { queryClient.setQueryData(key, d); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); queryClient.invalidateQueries({ queryKey: ["/api/tags"] }); setMsg(""); setText(""); },
    onError: (e: Error) => setMsg(e.message),
  });
  const tags = data?.tags ?? [];
  const add = () => { const t = text.trim(); if (t) save.mutate([...tags, t]); };
  return (
    <div className={card} data-testid="card-tags">
      <h3 className="font-semibold">Tags</h3>
      {msg && <p role="alert" className="text-xs text-destructive">{msg}</p>}
      {!!tags.length && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs" data-testid={`tag-${t}`}>
              {t}
              <button type="button" aria-label={`Remove tag ${t}`} className="text-muted-foreground hover:text-foreground" onClick={() => save.mutate(tags.filter((x) => x !== t))}><X className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <Input className="h-8 text-xs" list={`tag-list-${ticketId}`} placeholder="Add a tag" value={text} maxLength={30} onChange={(e) => setText(e.target.value)} aria-label="Add a tag" data-testid="input-tag" />
        <datalist id={`tag-list-${ticketId}`}>{(all ?? []).filter((a) => !tags.includes(a.tag)).slice(0, 40).map((a) => <option key={a.tag} value={a.tag} />)}</datalist>
        <Button type="submit" size="sm" variant="outline" className="h-8" disabled={!text.trim() || save.isPending} data-testid="button-add-tag"><Plus /> Add</Button>
      </form>
    </div>
  );
}

type Brief = { id: number; restricted: boolean; subject?: string; status?: string; assigneeName?: string | null };
type Family = { parent: Brief | null; children: Brief[]; open: number; max: number };

function Row({ b }: { b: Brief }) {
  if (b.restricted) return <li className="text-xs text-muted-foreground">#{b.id} Restricted ticket</li>;
  return (
    <li className="flex items-center justify-between gap-2">
      <Link href={`/tickets/${b.id}`} className="min-w-0 truncate hover:underline"><span className="text-muted-foreground">#{b.id}</span> {b.subject}</Link>
      {b.status && <StatusPill status={b.status as any} />}
    </li>
  );
}

/** Parent and child tickets. */
export function FamilyCard({ ticketId }: { ticketId: number }) {
  const key = [`/api/tickets/${ticketId}/family`];
  const { data } = useQuery<Family>({ queryKey: key });
  const [subject, setSubject] = useState("");
  const [link, setLink] = useState("");
  const [msg, setMsg] = useState("");
  const refresh = () => { queryClient.invalidateQueries({ queryKey: key }); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); queryClient.invalidateQueries({ queryKey: ["/api/tickets"] }); setMsg(""); };
  const addChild = useMutation({
    mutationFn: () => api("POST", `/api/tickets/${ticketId}/children`, { subject: subject.trim() }),
    onSuccess: () => { setSubject(""); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const setParent = useMutation({
    mutationFn: (parentId: number | null) => api("PUT", `/api/tickets/${ticketId}/parent`, { parentId }),
    onSuccess: () => { setLink(""); refresh(); },
    onError: (e: Error) => setMsg(e.message),
  });
  if (!data) return null;
  const isChild = !!data.parent;
  return (
    <div className={card} data-testid="card-family">
      <h3 className="font-semibold">Parent and child tickets</h3>
      {msg && <p role="alert" className="text-xs text-destructive" data-testid="family-error">{msg}</p>}
      {data.parent && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">This ticket is a child of</p>
          <ul className="space-y-1"><Row b={data.parent} /></ul>
          <Button size="sm" variant="outline" className="h-7" onClick={() => setParent.mutate(null)} data-testid="button-unlink-parent"><Unlink /> Unlink</Button>
        </div>
      )}
      {!!data.children.length && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{data.children.length - data.open} of {data.children.length} child tickets done</p>
          <ul className="space-y-1" data-testid="family-children">{data.children.map((c) => <Row key={c.id} b={c} />)}</ul>
        </div>
      )}
      {!isChild && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (subject.trim().length >= 3) addChild.mutate(); }}>
          <Input className="h-8 text-xs" placeholder="New child ticket subject" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="New child ticket subject" data-testid="input-child-subject" />
          <Button type="submit" size="sm" variant="outline" className="h-8" disabled={subject.trim().length < 3 || addChild.isPending} data-testid="button-add-child"><Plus /> Add</Button>
        </form>
      )}
      {!isChild && !data.children.length && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); const n = Number(link.replace("#", "")); if (n > 0) setParent.mutate(n); }}>
          <Input className="h-8 text-xs" inputMode="numeric" placeholder="Make this a child of ticket #" value={link} onChange={(e) => setLink(e.target.value)} aria-label="Parent ticket number" data-testid="input-parent" />
          <Button type="submit" size="sm" variant="outline" className="h-8" disabled={!link.trim() || setParent.isPending} data-testid="button-link-parent"><Link2 /> Link</Button>
        </form>
      )}
    </div>
  );
}

export type FieldDef = { id: number; key: string; label: string; type: "text" | "number" | "date" | "dropdown" | "checkbox"; options: string[]; onForm: boolean };

/** One input for one custom field. Used on the ticket card and the new ticket form. */
export function FieldInput({ def, value, onChange, small }: { def: FieldDef; value: string | null; onChange: (v: string | null) => void; small?: boolean }) {
  const cls = `${small ? "h-8 text-xs" : "h-9"}`;
  if (def.type === "checkbox") return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value === "true"} onChange={(e) => onChange(e.target.checked ? "true" : "false")} data-testid={`field-${def.key}`} /> {def.label}</label>;
  return (
    <label className="block space-y-1 text-xs">
      <span className="text-muted-foreground">{def.label}</span>
      {def.type === "dropdown" ? (
        <select className={`w-full rounded-md border border-input bg-background px-2 ${cls}`} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} data-testid={`field-${def.key}`}>
          <option value="">Not set</option>
          {def.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <Input className={cls} type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"} step="any" maxLength={500} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} data-testid={`field-${def.key}`} />
      )}
    </label>
  );
}

/** Custom fields on a ticket. Shows nothing when no fields are defined. */
export function FieldsCard({ ticketId }: { ticketId: number }) {
  const key = [`/api/tickets/${ticketId}/fields`];
  const { data } = useQuery<{ fields: (FieldDef & { value: string | null })[] }>({ queryKey: key });
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const [msg, setMsg] = useState("");
  const save = useMutation({
    mutationFn: () => api("PUT", `/api/tickets/${ticketId}/fields`, { values: draft }),
    onSuccess: (d) => { queryClient.setQueryData(key, d); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticketId}`] }); setDraft({}); setMsg(""); },
    onError: (e: Error) => setMsg(e.message),
  });
  if (!data?.fields.length) return null;
  const dirty = Object.keys(draft).length > 0;
  return (
    <div className={card} data-testid="card-fields">
      <h3 className="font-semibold">Extra details</h3>
      {msg && <p role="alert" className="text-xs text-destructive">{msg}</p>}
      <div className="space-y-2">
        {data.fields.map((f) => <FieldInput key={f.id} small def={f} value={f.key in draft ? draft[f.key] : f.value} onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))} />)}
      </div>
      {dirty && (
        <div className="flex gap-1.5">
          <Button size="sm" className="h-7" disabled={save.isPending} onClick={() => save.mutate()} data-testid="button-save-fields">Save</Button>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => { setDraft({}); setMsg(""); }}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
