import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileText, Paperclip, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { saveBlob } from "@/components/ticket-extras";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

export type Quote = { id: number; vendor: string; ref: string; cents: number; validUntil: string | null; note: string; byName: string; created: string; attachmentId: number | null; attachmentName: string | null; lowest: boolean; expired: boolean; approvalId: number | null; approvalStatus: string | null };
const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n / 100);
const field = "grid gap-1.5 text-sm font-medium";

/** Quotes collected for a ticket. Agents only; requesters never see them. */
export function Quotes({ ticket, onUse }: { ticket: number; onUse: (q: Quote) => void }) {
  const key = `/api/tickets/${ticket}/quotes`;
  const list = useQuery<Quote[]>({ queryKey: [key] });
  const vendors = useQuery<{ name: string }[]>({ queryKey: ["/api/vendors"] });
  const [open, setOpen] = useState(false), [vendor, setVendor] = useState(""), [amount, setAmount] = useState(""), [ref, setRef] = useState(""), [until, setUntil] = useState(""), [note, setNote] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const refresh = () => { queryClient.invalidateQueries({ queryKey: [key] }); queryClient.invalidateQueries({ queryKey: ["/api/vendors"] }); queryClient.invalidateQueries({ queryKey: [`/api/tickets/${ticket}`] }); };
  const add = useMutation({
    mutationFn: async () => {
      let attachmentId: number | undefined;
      const f = file.current?.files?.[0];
      if (f) {
        const r = await rawFetch(`/api/tickets/${ticket}/attachments`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(f.name) }, body: f });
        attachmentId = (await r.json()).id;
      }
      return api("POST", key, { vendor, dollars: Number(amount), ref, validUntil: until || null, note, attachmentId });
    },
    onSuccess: () => { setOpen(false); refresh(); },
  });
  const del = useMutation({ mutationFn: (id: number) => api("DELETE", `${key}/${id}`), onSuccess: refresh });
  const rows = list.data ?? [];
  return <div className="space-y-2 border-t pt-3" data-testid="quotes-panel">
    <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium">Vendor quotes</h3>
      <Button size="sm" variant="outline" onClick={() => { add.reset(); setVendor(""); setAmount(""); setRef(""); setUntil(""); setNote(""); setOpen(true); }} data-testid="button-add-quote"><Plus />Add quote</Button></div>
    {list.error && <p role="alert" className="text-sm text-destructive">{list.error.message}</p>}
    {!list.isLoading && !rows.length && <p className="text-xs text-muted-foreground">No quotes yet. Add one to compare vendors and base a purchase approval on it.</p>}
    {rows.map((q) => <div key={q.id} className="rounded-md border p-2 text-sm" data-testid={`quote-${q.id}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><strong>{q.vendor}</strong><span>{money(q.cents)}</span>
        {q.lowest && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-200">Lowest</span>}
        {q.expired && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">Expired {q.validUntil}</span>}
        {q.approvalStatus && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Approval {q.approvalStatus.toLowerCase()}</span>}</div>
      <p className="text-xs text-muted-foreground">{q.ref && `Quote ${q.ref} · `}{q.validUntil && !q.expired && `Valid until ${q.validUntil} · `}Added by {q.byName}</p>
      {q.note && <p className="text-xs">{q.note}</p>}
      <div className="mt-1 flex flex-wrap gap-2">
        {q.attachmentId && <Button size="sm" variant="ghost" onClick={() => rawFetch(`/api/attachments/${q.attachmentId}/download`).then((r) => saveBlob(r, q.attachmentName ?? "quote"))}><Paperclip />{q.attachmentName}</Button>}
        {!q.approvalId && <Button size="sm" variant="outline" onClick={() => onUse(q)} data-testid={`button-use-quote-${q.id}`}><FileText />Use for approval</Button>}
        {!q.approvalId && <Button size="sm" variant="ghost" disabled={del.isPending} onClick={() => { if (confirm(`Remove the ${q.vendor} quote?`)) del.mutate(q.id); }} aria-label={`Remove ${q.vendor} quote`}><Trash2 /></Button>}
      </div></div>)}
    {del.error && <p role="alert" className="text-sm text-destructive">{del.error.message}</p>}
    <Dialog open={open} onOpenChange={(o) => { if (!add.isPending) setOpen(o); }}><DialogContent className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>Add a vendor quote</DialogTitle><DialogDescription>Quotes are for agents only. The requester does not see them.</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!add.isPending) add.mutate(); }}>
        <label className={field}>Vendor<Input required minLength={2} maxLength={120} list="quote-vendors" value={vendor} onChange={(e) => setVendor(e.target.value)} data-testid="input-quote-vendor" /></label>
        <datalist id="quote-vendors">{vendors.data?.map((v) => <option key={v.name} value={v.name} />)}</datalist>
        <label className={field}>Quoted total (USD)<Input type="number" required min=".01" max="999999999.99" step=".01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-quote-amount" /></label>
        <label className={field}>Quote file (optional)<input ref={file} type="file" className="text-sm font-normal" data-testid="input-quote-file" /></label>
        <details className="text-sm"><summary className="cursor-pointer font-medium">More details</summary><div className="mt-3 grid gap-3">
          <label className={field}>Quote number<Input maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
          <label className={field}>Valid until<Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          <label className={field}>Note<Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label></div></details>
        {add.error && <p role="alert" className="text-sm text-destructive">{add.error.message.replace(/^\d+:\s*/, "")}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={add.isPending} onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={add.isPending} data-testid="button-save-quote">{add.isPending ? "Saving…" : "Save quote"}</Button></div>
      </form></DialogContent></Dialog>
  </div>;
}
