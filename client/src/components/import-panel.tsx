import { useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, rawFetch } from "@/lib/queryClient";

type V = { value: string; count: number; suggest: string | number | null };
type Values = { status: V[]; priority: V[]; category: V[]; assignee: V[] };
type Preview = { id: string; headers: string[]; total: number; mapping: Record<string, number>; fields: string[]; sample: string[][]; categories: string[]; agents: { id: number; name: string }[]; values: Values };
type Result = { total: number; imported: number; skippedExisting: number; skippedInvalid: number; unmatchedAssignees: number; errors: string[]; dryRun: boolean; firstIds: number[] };

const LABEL: Record<string, string> = { ref: "Ticket number", subject: "Subject", description: "Description", status: "Status", priority: "Priority", category: "Help topic or category", requester: "Requester name", requesterEmail: "Requester email", assignee: "Assigned to", created: "Date created", closed: "Date closed", department: "Department", phone: "Phone", notes: "Resolution notes" };
const sel = "flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm";

export function ImportPanel() {
  const [p, setP] = useState<Preview | null>(null);
  const [map, setMap] = useState<Record<string, number>>({});
  const [vals, setVals] = useState<Values | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, string>>({});
  const [priorityMap, setPriorityMap] = useState<Record<string, string>>({});
  const [categoryMap, setCategoryMap] = useState<Record<string, string>>({});
  const [assigneeMap, setAssigneeMap] = useState<Record<string, number | null>>({});
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const fail = (e: unknown) => setErr((e as Error).message.replace(/^\d+:\s*/, ""));
  async function upload(file: File) {
    setBusy(true); setErr(""); setRes(null); setP(null);
    try {
      const r = await rawFetch("/api/import/preview", { method: "POST", headers: { "Content-Type": "text/csv" }, body: await file.text() });
      const d: Preview = await r.json();
      setP(d); setMap(d.mapping); setVals(d.values); setStatusMap({}); setPriorityMap({}); setCategoryMap({}); setAssigneeMap({});
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function remap(next: Record<string, number>) {
    setMap(next); setRes(null);
    try { setVals(await api<Values>("POST", "/api/import/values", { id: p!.id, mapping: next })); } catch (e) { fail(e); }
  }
  async function run(dryRun: boolean) {
    setBusy(true); setErr("");
    try {
      setRes(await api<Result>("POST", "/api/import/run", { id: p!.id, mapping: map, dryRun, statusMap, priorityMap, categoryMap, assigneeMap }));
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  const unmatchedCats = vals?.category.filter((v) => !v.suggest) ?? [];
  const unmatchedAsg = vals?.assignee.filter((v) => v.suggest === null) ?? [];

  return (
    <section className="max-w-3xl space-y-5 py-5" data-testid="panel-import">
      <header className="flex gap-3"><Upload className="mt-0.5 size-5 text-primary" /><div><h2 className="font-semibold">Import tickets from ITarian</h2>
        <p className="text-sm text-muted-foreground">Upload a CSV export of your tickets. Imported tickets are added quietly: no emails, Teams cards or alerts are sent, and their SLA clocks stay off. Running the same file twice adds nothing new.</p></div></header>
      <details className="rounded-md border p-4 text-sm"><summary className="cursor-pointer font-medium">How to export from ITarian</summary>
        <ol className="ml-5 mt-2 list-decimal space-y-1"><li>In ITarian Service Desk, open the ticket list and set the filter to include closed tickets and the date range you want.</li><li>Use the export or download option on the list and choose CSV. If the export has a column chooser, include ticket number, subject, status, priority, help topic, requester, requester email, assigned staff, created date, closed date and description.</li><li>Upload the file here. Exact column names vary, so check the matches below before importing.</li></ol>
        <p className="mt-2 text-muted-foreground">Replies and attachments are not part of a ticket list export, so they are not imported. A resolution or notes column, if present, becomes one internal note.</p></details>
      <div><input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} disabled={busy} data-testid="input-import-file" className="text-sm" /></div>
      {err && <p className="text-sm text-destructive" role="alert">{err}</p>}

      {p && (<>
        <div className="rounded-md border p-4 text-sm"><h3 className="font-semibold">{p.total} tickets found. Check the column matches.</h3>
          <div className="mt-3 grid grid-cols-[minmax(0,12rem)_1fr] items-center gap-x-3 gap-y-2">
            {p.fields.map((f) => (<div key={f} className="contents"><label htmlFor={`imp-${f}`}>{LABEL[f]}{f === "subject" ? " (required)" : ""}</label>
              <select id={`imp-${f}`} className={sel} value={map[f] ?? -1} onChange={(e) => { const n = { ...map }; if (Number(e.target.value) < 0) delete n[f]; else n[f] = Number(e.target.value); remap(n); }}>
                <option value={-1}>Not in the file</option>{p.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
              </select></div>))}
          </div>
          {!!p.sample.length && map.subject !== undefined && <p className="mt-3 text-muted-foreground">First row: {p.sample[0][map.subject]}</p>}
        </div>

        {vals && (!!vals.status.length || !!vals.priority.length) && <div className="rounded-md border p-4 text-sm"><h3 className="font-semibold">Status and priority</h3><p className="mb-2 text-muted-foreground">Matched automatically. Change any that look wrong.</p>
          <div className="grid grid-cols-[minmax(0,12rem)_1fr] items-center gap-x-3 gap-y-2">
            {vals.status.map((v) => (<div key={"s" + v.value} className="contents"><span>Status: {v.value} ({v.count})</span>
              <select aria-label={`Status ${v.value}`} className={sel} value={statusMap[v.value] ?? String(v.suggest)} onChange={(e) => setStatusMap({ ...statusMap, [v.value]: e.target.value })}>{["new", "open", "pending", "resolved", "closed"].map((o) => <option key={o}>{o}</option>)}</select></div>))}
            {vals.priority.map((v) => (<div key={"p" + v.value} className="contents"><span>Priority: {v.value} ({v.count})</span>
              <select aria-label={`Priority ${v.value}`} className={sel} value={priorityMap[v.value] ?? String(v.suggest)} onChange={(e) => setPriorityMap({ ...priorityMap, [v.value]: e.target.value })}>{["low", "normal", "high", "critical"].map((o) => <option key={o}>{o}</option>)}</select></div>))}
          </div></div>}

        {(!!unmatchedCats.length || !!unmatchedAsg.length) && <div className="rounded-md border p-4 text-sm"><h3 className="font-semibold">Needs a choice</h3><p className="mb-2 text-muted-foreground">These did not match an existing category or agent. Unchanged, categories become “Other” and tickets stay unassigned. The original value is kept in the ticket description.</p>
          <div className="grid grid-cols-[minmax(0,12rem)_1fr] items-center gap-x-3 gap-y-2">
            {unmatchedCats.map((v) => (<div key={"c" + v.value} className="contents"><span>Topic: {v.value} ({v.count})</span>
              <select aria-label={`Category ${v.value}`} className={sel} value={categoryMap[v.value] ?? ""} onChange={(e) => setCategoryMap({ ...categoryMap, [v.value]: e.target.value })}><option value="">Other</option>{p.categories.map((c) => <option key={c}>{c}</option>)}</select></div>))}
            {unmatchedAsg.map((v) => (<div key={"a" + v.value} className="contents"><span>Staff: {v.value} ({v.count})</span>
              <select aria-label={`Assignee ${v.value}`} className={sel} value={assigneeMap[v.value] ?? ""} onChange={(e) => setAssigneeMap({ ...assigneeMap, [v.value]: e.target.value ? Number(e.target.value) : null })}><option value="">Unassigned</option>{p.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>))}
          </div></div>}

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy || map.subject === undefined} onClick={() => run(true)} data-testid="button-import-check">Check without importing</Button>
          <Button size="sm" disabled={busy || map.subject === undefined || !res || !res.dryRun || res.imported === 0} onClick={() => run(false)} data-testid="button-import-run">{busy ? "Working..." : res?.dryRun ? `Import ${res.imported} tickets` : "Import"}</Button>
        </div>
        {res && <div className="rounded-md border p-4 text-sm" role="status" data-testid="import-result">
          <strong>{res.dryRun ? `Check complete. ${res.imported} tickets would be imported.` : `Done. ${res.imported} tickets imported.`}</strong>
          <ul className="mt-2 list-disc pl-5"><li>{res.skippedExisting} already imported earlier or repeated in the file</li><li>{res.skippedInvalid} skipped because they have no subject</li>{res.unmatchedAssignees > 0 && <li>{res.unmatchedAssignees} with staff that did not match an agent</li>}</ul>
          {res.errors.map((e) => <p key={e} className="mt-1 text-muted-foreground">{e}</p>)}
          {!res.dryRun && <p className="mt-2"><a className="text-primary hover:underline" href="#/tickets">Open the ticket list</a> and choose All to see them.</p>}
        </div>}
      </>)}
    </section>
  );
}
