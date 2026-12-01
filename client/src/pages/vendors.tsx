import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common";
import { saveBlob } from "@/components/ticket-extras";
import { rawFetch } from "@/lib/queryClient";

type V = { name: string; quotes: number; lastQuote: string | null; won: number; wonCents: number; lowest: number; contracts: number; contractCents: number };
type D = { quotes: { id: number; ticket: number; subject: string; ref: string; cents: number; validUntil: string | null; created: string; approvalStatus: string | null }[]; contracts: { id: number; name: string; kind: string; renews: string; costCents: number }[] };
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n / 100);

function Detail({ name }: { name: string }) {
  const q = useQuery<D>({ queryKey: [`/api/vendors/detail?name=${encodeURIComponent(name)}`] });
  if (q.isLoading) return <p className="p-3 text-sm">Loading…</p>;
  if (q.error || !q.data) return <p role="alert" className="p-3 text-sm text-destructive">{q.error?.message}</p>;
  return <div className="space-y-2 p-3 text-sm">
    {q.data.quotes.map((x) => <p key={x.id}><Link href={`/tickets/${x.ticket}`} className="font-medium underline">#{x.ticket} {x.subject}</Link> · {usd(x.cents)}{x.ref && ` · Quote ${x.ref}`} · {new Date(x.created).toLocaleDateString()}{x.approvalStatus && ` · Approval ${x.approvalStatus.toLowerCase()}`}</p>)}
    {q.data.contracts.map((c) => <p key={c.id}>Contract: {c.name} ({c.kind}) · renews {c.renews} · {usd(c.costCents)}</p>)}
    {!q.data.quotes.length && !q.data.contracts.length && <p>No history.</p>}
  </div>;
}

export function VendorsPage() {
  const q = useQuery<V[]>({ queryKey: ["/api/vendors"] });
  const [open, setOpen] = useState("");
  const dl = () => rawFetch("/api/export/vendors.csv").then((r) => saveBlob(r, "vendors.csv"));
  return <main className="max-w-5xl space-y-4 p-4 md:p-6">
    <PageHeader title="Vendors" description="Quotes collected on tickets and contracts, grouped by vendor name. Won is purchases approved on one of the vendor's quotes." actions={<Button size="sm" variant="outline" onClick={dl} data-testid="button-vendors-csv"><Download />Download CSV</Button>} />
    {q.error && <p role="alert" className="text-sm text-destructive">{q.error.message}</p>}
    {q.data && !q.data.length && <p className="text-sm text-muted-foreground">No vendors yet. Add a quote on a ticket or a contract and it shows up here.</p>}
    {!!q.data?.length && <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead><tr className="border-b text-left">{["Vendor", "Quotes", "Won", "Approved total", "Lowest", "Contracts", "Last quote"].map((h) => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead><tbody>
      {q.data.map((v) => <Fragment key={v.name}><tr className="border-b last:border-0"><td className="p-2"><button type="button" className="flex items-center gap-1 font-medium" aria-expanded={open === v.name} onClick={() => setOpen(open === v.name ? "" : v.name)}>{open === v.name ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}{v.name}</button></td>
        <td className="p-2">{v.quotes}</td><td className="p-2">{v.won}</td><td className="p-2">{usd(v.wonCents)}</td><td className="p-2">{v.lowest}</td><td className="p-2">{v.contracts}</td><td className="p-2">{v.lastQuote ? new Date(v.lastQuote).toLocaleDateString() : ""}</td></tr>
        {open === v.name && <tr className="border-b bg-muted/40"><td colSpan={7}><Detail name={v.name} /></td></tr>}</Fragment>)}
    </tbody></table></div>}
  </main>;
}
