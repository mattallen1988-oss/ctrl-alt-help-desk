import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/common";
import { saveBlob } from "@/components/ticket-extras";
import { HandoffPanel } from "@/components/handoff-panel";
import { useAuth } from "@/lib/auth";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

type Paging = { webhookUrl: string; hasToken: boolean; webhookSet: boolean; mailReady: boolean; contacts: { userId: number; name: string; phone: string; address: string }[]; log: { id: number; ticket: number | null; name: string; channel: string; ok: boolean; detail: string; created: string }[] };
type Report = { from: string; to: string; rows: { ticket: number; subject: string; system: string; status: string; flaggedBy: string; flaggedAt: string; requester: string; assignee: string; workedBy: string }[] };
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const iso = (d: Date) => d.toISOString().slice(0, 10);

function Contact({ c, admin }: { c: Paging["contacts"][number]; admin: boolean }) {
  const [phone, setPhone] = useState(c.phone), [address, setAddress] = useState(c.address), [msg, setMsg] = useState("");
  const save = useMutation({ mutationFn: () => api("PUT", `/api/paging/contact/${c.userId}`, { phone, address }), onSuccess: () => { setMsg("Saved."); queryClient.invalidateQueries({ queryKey: ["/api/paging"] }); }, onError: (e: Error) => setMsg(e.message.replace(/^\d+:\s*/, "")) });
  const test = useMutation({ mutationFn: () => api("POST", "/api/paging/test", { userId: c.userId }), onSuccess: (r: { channel: string; ok: boolean; detail: string }[]) => { setMsg(r.map((x) => `${x.channel}: ${x.ok ? "sent" : "failed"} (${x.detail})`).join(". ")); queryClient.invalidateQueries({ queryKey: ["/api/paging"] }); }, onError: (e: Error) => setMsg(e.message) });
  return <form className="grid gap-2 rounded-md border p-3 text-sm sm:grid-cols-[1fr_1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); setMsg(""); save.mutate(); }}>
    <strong className="self-center">{c.name}</strong>
    <Input aria-label={`Phone for ${c.name}`} placeholder="Phone (for the webhook)" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
    <Input aria-label={`Text message address for ${c.name}`} type="email" placeholder="Text address, e.g. 9105550100@vtext.com" value={address} onChange={(e) => setAddress(e.target.value)} />
    <div className="flex gap-2"><Button size="sm" type="submit" disabled={save.isPending}>Save</Button>{admin && <Button size="sm" type="button" variant="outline" disabled={test.isPending} onClick={() => { setMsg(""); test.mutate(); }} data-testid={`button-test-page-${c.userId}`}>Send test page</Button>}</div>
    {msg && <p role="status" className="text-xs sm:col-span-4">{msg}</p>}
  </form>;
}

export function PublicSafetyPage() {
  const { user } = useAuth(), admin = user?.role === "admin";
  const p = useQuery<Paging>({ queryKey: ["/api/paging"] });
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 86400000))), [to, setTo] = useState(iso(new Date()));
  const rep = useQuery<Report>({ queryKey: [`/api/cjis/report?from=${from}&to=${to}`] });
  const [url, setUrl] = useState<string>(), [token, setToken] = useState(""), [msg, setMsg] = useState("");
  const cfg = useMutation({ mutationFn: () => api("PUT", "/api/paging/config", { webhookUrl: url ?? p.data?.webhookUrl ?? "", ...(token ? { webhookToken: token } : {}) }), onSuccess: () => { setMsg("Saved."); setToken(""); queryClient.invalidateQueries({ queryKey: ["/api/paging"] }); }, onError: (e: Error) => setMsg(e.message.replace(/^\d+:\s*/, "")) });
  const dl = () => rawFetch(`/api/export/cjis.csv?from=${from}&to=${to}`).then((r) => saveBlob(r, `cjis-tickets-${from}-to-${to}.csv`));
  return <main className="max-w-5xl space-y-6 p-4 md:p-6">
    <PageHeader title="Public safety" description="Phone paging for after-hours critical tickets and the CJIS ticket report. Set up on-call shifts and the after-hours rule under Automation." />
    <HandoffPanel />
    <section className="space-y-3" aria-label="Phone paging"><h2 className="font-semibold">Phone paging</h2>
      <p className="text-sm text-muted-foreground">When someone on call is paged, the help desk also sends a short message to their phone. Use a text address from your carrier (an email address that arrives as a text), a webhook to your own text or voice relay, or both.</p>
      {p.data && !p.data.mailReady && <p className="rounded border border-amber-500 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">Outbound email is not set up, so text addresses cannot be used yet.</p>}
      {p.error && <p role="alert" className="text-sm text-destructive">{p.error.message}</p>}
      {p.data?.contacts.map((c) => <Contact key={c.userId + c.phone + c.address} c={c} admin={admin} />)}
      {admin && p.data && <form className="grid gap-2 rounded-md border p-3 text-sm" onSubmit={(e) => { e.preventDefault(); setMsg(""); cfg.mutate(); }}>
        <strong>Webhook (optional)</strong>
        <Input aria-label="Webhook address" placeholder="https://relay.example.org/page" value={url ?? p.data.webhookUrl} onChange={(e) => setUrl(e.target.value)} data-testid="input-paging-webhook" />
        <Input aria-label="Webhook token" type="password" autoComplete="off" placeholder={p.data.hasToken ? "Token saved. Type to replace." : "Token (optional)"} value={token} onChange={(e) => setToken(e.target.value)} />
        <p className="text-xs text-muted-foreground">Each page is sent as a JSON POST with title, message, link and the person's name, email and phone. A token is sent as a Bearer header.</p>
        <div><Button size="sm" type="submit" disabled={cfg.isPending}>Save webhook</Button></div>{msg && <p role="status" className="text-xs">{msg}</p>}</form>}
      <h3 className="pt-2 text-sm font-medium">Recent pages</h3>
      {p.data && !p.data.log.length && <p className="text-xs text-muted-foreground">No pages yet.</p>}
      {p.data?.log.map((l) => <p key={l.id} className="text-xs"><span className={l.ok ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}>{l.ok ? "Sent" : "Failed"}</span> · {new Date(l.created).toLocaleString()} · {l.name} · {l.channel}{l.ticket ? <> · <Link href={`/tickets/${l.ticket}`} className="underline">#{l.ticket}</Link></> : ""} · {l.detail}</p>)}
    </section>
    <section className="space-y-3" aria-label="CJIS report"><div className="flex flex-wrap items-end justify-between gap-2"><h2 className="font-semibold">CJIS ticket report</h2>
      <div className="flex flex-wrap items-end gap-2 text-sm"><label className="grid gap-1">From<input type="date" className={control} value={from} onChange={(e) => setFrom(e.target.value)} /></label><label className="grid gap-1">To<input type="date" className={control} value={to} onChange={(e) => setTo(e.target.value)} /></label><Button size="sm" variant="outline" onClick={dl} data-testid="button-cjis-csv"><Download />Download CSV</Button></div></div>
      <p className="text-sm text-muted-foreground">Tickets marked as touching a CJIS system, by the date they were marked. Each download is recorded in the audit log.</p>
      {rep.data && !rep.data.rows.length && <p className="text-sm">No marked tickets in this range.</p>}
      {!!rep.data?.rows.length && <div className="overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead><tr className="border-b text-left">{["Ticket", "System", "Status", "Marked by", "Marked", "Worked on by"].map((h) => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead><tbody>
        {rep.data.rows.map((r) => <tr key={r.ticket} className="border-b last:border-0"><td className="p-2"><Link href={`/tickets/${r.ticket}`} className="underline">#{r.ticket} {r.subject}</Link></td><td className="p-2">{r.system || "Not specified"}</td><td className="p-2">{r.status}</td><td className="p-2">{r.flaggedBy}</td><td className="p-2">{new Date(r.flaggedAt).toLocaleDateString()}</td><td className="p-2">{r.workedBy}</td></tr>)}</tbody></table></div>}
    </section>
  </main>;
}
