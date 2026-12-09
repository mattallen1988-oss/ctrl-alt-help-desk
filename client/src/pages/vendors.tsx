import { Fragment, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/common";
import { saveBlob } from "@/components/ticket-extras";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

type V = { id: number | null; contact: string; email: string; phone: string; notes: string; name: string; quotes: number; lastQuote: string | null; won: number; wonCents: number; lowest: number; contracts: number; contractCents: number };
type D = { quotes: { id: number; ticket: number; subject: string; ref: string; cents: number; validUntil: string | null; created: string; approvalStatus: string | null }[]; contracts: { id: number; name: string; kind: string; renews: string; costCents: number }[] };
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n / 100);

const control = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
function VendorForm({ v, onDone }: { v?: V; onDone: () => void }) {
  const [f, setF] = useState({ name: v?.name ?? "", contact: v?.contact ?? "", email: v?.email ?? "", phone: v?.phone ?? "", notes: v?.notes ?? "" });
  const [msg, setMsg] = useState("");
  const save = useMutation({
    mutationFn: () => api("POST", "/api/vendors", f),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/vendors"] }); onDone(); },
    onError: (e: Error) => setMsg(e.message),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const lab = "grid gap-1.5 text-sm font-medium";
  return <form className="space-y-3 rounded-md border p-4" onSubmit={(e) => { e.preventDefault(); setMsg(""); save.mutate(); }}>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={lab}>Vendor name<Input required minLength={2} maxLength={120} value={f.name} onChange={set("name")} disabled={!!v} data-testid="input-vendor-name" /></label>
      <label className={lab}>Contact person (optional)<Input maxLength={120} value={f.contact} onChange={set("contact")} data-testid="input-vendor-contact" /></label>
      <label className={lab}>Email (optional)<Input type="email" maxLength={200} value={f.email} onChange={set("email")} data-testid="input-vendor-email" /></label>
      <label className={lab}>Phone (optional)<Input maxLength={60} value={f.phone} onChange={set("phone")} data-testid="input-vendor-phone" /></label>
    </div>
    <label className={lab}>Notes (optional)<textarea className={control + " h-20 py-2"} maxLength={500} value={f.notes} onChange={set("notes")} data-testid="input-vendor-notes" /></label>
    {msg && <p role="alert" className="text-sm text-destructive">{msg}</p>}
    <div className="flex gap-2"><Button type="submit" size="sm" disabled={save.isPending} data-testid="button-save-vendor">Save vendor</Button><Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button></div>
  </form>;
}

function Detail({ v }: { v: V }) {
  const name = v.name;
  const [editing, setEditing] = useState(false);
  const rm = useMutation({ mutationFn: () => api("DELETE", `/api/vendors/${v.id}`), onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/vendors"] }) });
  const q = useQuery<D>({ queryKey: [`/api/vendors/detail?name=${encodeURIComponent(name)}`] });
  if (q.isLoading) return <p className="p-3 text-sm">Loading…</p>;
  if (q.error || !q.data) return <p role="alert" className="p-3 text-sm text-destructive">{q.error?.message}</p>;
  if (editing) return <div className="p-3"><VendorForm v={v} onDone={() => setEditing(false)} /></div>;
  return <div className="space-y-2 p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="vendor-contact">
      <p>{[v.contact, v.email, v.phone].filter(Boolean).join(" · ") || "No contact details saved."}{v.notes && <span className="block text-muted-foreground">{v.notes}</span>}</p>
      <span className="flex gap-2"><Button size="sm" variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-vendor">Edit details</Button>{v.id !== null && <Button size="sm" variant="ghost" onClick={() => rm.mutate()} data-testid="button-remove-vendor">Remove saved details</Button>}</span>
    </div>
    {q.data.quotes.map((x) => <p key={x.id}><Link href={`/tickets/${x.ticket}`} className="font-medium underline">#{x.ticket} {x.subject}</Link> · {usd(x.cents)}{x.ref && ` · Quote ${x.ref}`} · {new Date(x.created).toLocaleDateString()}{x.approvalStatus && ` · Approval ${x.approvalStatus.toLowerCase()}`}</p>)}
    {q.data.contracts.map((c) => <p key={c.id}>Contract: {c.name} ({c.kind}) · renews {c.renews} · {usd(c.costCents)}</p>)}
    {!q.data.quotes.length && !q.data.contracts.length && <p>No history.</p>}
  </div>;
}

export function VendorsPage() {
  const q = useQuery<V[]>({ queryKey: ["/api/vendors"] });
  const [open, setOpen] = useState("");
  const [adding, setAdding] = useState(false);
  const dl = () => rawFetch("/api/export/vendors.csv").then((r) => saveBlob(r, "vendors.csv"));
  return <main className="max-w-5xl space-y-4 p-4 md:p-6">
    <PageHeader title="Vendors" description="Every vendor in one place. Add one here with no quote or contract needed, or let quotes and contracts add them. Won is purchases approved on one of the vendor's quotes." actions={<div className="flex gap-2"><Button size="sm" onClick={() => setAdding(true)} data-testid="button-add-vendor">Add vendor</Button><Button size="sm" variant="outline" onClick={dl} data-testid="button-vendors-csv"><Download />Download CSV</Button></div>} />
    {adding && <VendorForm onDone={() => setAdding(false)} />}
    {q.error && <p role="alert" className="text-sm text-destructive">{q.error.message}</p>}
    {q.data && !q.data.length && <p className="text-sm text-muted-foreground">No vendors yet. Press Add vendor, or add a quote on a ticket or a contract.</p>}
    {!!q.data?.length && <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead><tr className="border-b text-left">{["Vendor", "Quotes", "Won", "Approved total", "Lowest", "Contracts", "Last quote"].map((h) => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead><tbody>
      {q.data.map((v) => <Fragment key={v.name}><tr className="border-b last:border-0"><td className="p-2"><button type="button" className="flex items-center gap-1 font-medium" aria-expanded={open === v.name} onClick={() => setOpen(open === v.name ? "" : v.name)}>{open === v.name ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}{v.name}</button></td>
        <td className="p-2">{v.quotes}</td><td className="p-2">{v.won}</td><td className="p-2">{usd(v.wonCents)}</td><td className="p-2">{v.lowest}</td><td className="p-2">{v.contracts}</td><td className="p-2">{v.lastQuote ? new Date(v.lastQuote).toLocaleDateString() : ""}</td></tr>
        {open === v.name && <tr className="border-b bg-muted/40"><td colSpan={7}><Detail v={v} /></td></tr>}</Fragment>)}
    </tbody></table></div>}
  </main>;
}
