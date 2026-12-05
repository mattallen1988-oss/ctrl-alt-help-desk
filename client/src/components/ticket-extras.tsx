import { useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Paperclip, Download, Trash2, Siren, KeyRound, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusPill, timeAgo } from "@/components/common";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { api, queryClient, rawFetch } from "@/lib/queryClient";

export type Attachment = { id: number; name: string; mime: string; size: number; shared: boolean; uploaderName: string; fromRequester: boolean; originTicket: number; createdAt: string };
export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const clean = (m: string) => m.replace(/^\d+:\s*/, "");

/** Saves a downloaded blob with its original name. */
export async function saveBlob(res: Response, name: string) {
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function AttachmentsCard({ ticketId, readOnly }: { ticketId: number; readOnly?: boolean }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const key = [`/api/tickets/${ticketId}/attachments`];
  const { data, error } = useQuery<Attachment[]>({ queryKey: key, refetchInterval: 30000 });
  const [share, setShare] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId] });
  };
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const f of files)
        await rawFetch(`/api/tickets/${ticketId}/attachments${share ? "?shared=1" : ""}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(f.name) },
          body: f,
        });
    },
    onSuccess: () => toast({ title: "File attached" }),
    onError: (e: Error) => toast({ title: "Could not attach the file", description: clean(e.message), variant: "destructive" }),
    onSettled: () => {
      refresh();
      if (input.current) input.current.value = "";
    },
  });
  const toggle = useMutation({
    mutationFn: (a: Attachment) => api("PATCH", `/api/attachments/${a.id}`, { shared: !a.shared }),
    onSettled: refresh,
    onError: (e: Error) => toast({ title: "Could not change sharing", description: clean(e.message), variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (a: Attachment) => api("DELETE", `/api/attachments/${a.id}`),
    onSettled: refresh,
  });
  const download = (a: Attachment) =>
    rawFetch(`/api/attachments/${a.id}/download`)
      .then((r) => saveBlob(r, a.name))
      .catch((e: Error) => toast({ title: "Download failed", description: clean(e.message), variant: "destructive" }));

  if (readOnly && !data?.length) return null;
  return (
    <section className="space-y-3 rounded-md border p-4" aria-label="Files" data-testid="card-attachments">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Paperclip className="size-4" /> Files {data?.length ? <span className="text-muted-foreground">({data.length})</span> : null}
        </h2>
        {!readOnly && (
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} data-testid="checkbox-share-upload" />
              Share with requester
            </label>
            <input ref={input} type="file" multiple className="hidden" onChange={(e) => e.target.files?.length && upload.mutate(Array.from(e.target.files))} data-testid="input-attachment" />
            <Button size="sm" variant="outline" disabled={upload.isPending} onClick={() => input.current?.click()} data-testid="button-attach">
              <Upload /> {upload.isPending ? "Uploading..." : "Attach file"}
            </Button>
          </div>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{clean(error.message)}</p>}
      {data?.length ? (
        <ul className="divide-y text-sm">
          {data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-2" data-testid={`attachment-${a.id}`}>
              <button type="button" className="min-w-0 flex-1 text-left hover:underline" onClick={() => download(a)}>
                <span className="block wrap-anywhere font-medium">{a.name}</span>
                <span className="text-xs text-muted-foreground">
                  {fileSize(a.size)} · {a.fromRequester ? `From requester ${a.uploaderName}` : a.uploaderName} · {timeAgo(a.createdAt)}
                  {a.originTicket !== ticketId ? ` · from #${a.originTicket}` : ""}
                </span>
              </button>
              {a.fromRequester ? (
                <span className="text-xs text-muted-foreground">Visible to requester</span>
              ) : (
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" disabled={readOnly || toggle.isPending} checked={a.shared} onChange={() => toggle.mutate(a)} data-testid={`checkbox-share-${a.id}`} />
                  Shared
                </label>
              )}
              <Button size="icon" variant="ghost" className="size-8" onClick={() => download(a)} aria-label={`Download ${a.name}`}>
                <Download className="size-4" />
              </Button>
              {user?.role === "admin" && !readOnly && (
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Delete ${a.name}`} onClick={() => confirm(`Delete ${a.name}? This cannot be undone.`) && remove.mutate(a)} data-testid={`button-delete-attachment-${a.id}`}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No files yet. Screenshots, PDFs, Office files and logs up to 15 MB. Files stay internal unless you share them.</p>
      )}
    </section>
  );
}

type MajorInfo = { major: boolean; note: string | null; public?: boolean; linked: { id: number; subject: string; status: string; requesterName: string; createdAt: string }[]; parent: { id: number; subject: string; status: string } | null };
type OpenMajor = { id: number; subject: string; note: string; createdAt: string; linked: number };

export function MajorIncidentCard({ ticketId, status }: { ticketId: number; status: string }) {
  const { toast } = useToast();
  const key = [`/api/tickets/${ticketId}/major`];
  const { data } = useQuery<MajorInfo>({ queryKey: key, refetchInterval: 20000 });
  const majors = useQuery<OpenMajor[]>({ queryKey: ["/api/majors"], refetchInterval: 30000 });
  const [mode, setMode] = useState<"" | "declare" | "resolve">("");
  const [text, setText] = useState("");
  const [pick, setPick] = useState("");
  const [pub, setPub] = useState(true);
  const refresh = () => {
    for (const k of [key, ["/api/majors"], ["/api/tickets"], ["/api/stats"]]) queryClient.invalidateQueries({ queryKey: k });
  };
  const act = useMutation({
    mutationFn: (v: { method: string; url: string; body?: unknown }) => api(v.method, v.url, v.body),
    onSuccess: (r: any, v) => {
      setMode("");
      toast({ title: v.url.endsWith("/resolve") ? `Resolved ${r.resolved} ticket(s)` : "Saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: clean(e.message), variant: "destructive" }),
    onSettled: refresh,
  });
  if (!data) return null;
  const closed = ["resolved", "closed"].includes(status);
  const candidates = (majors.data ?? []).filter((m) => m.id !== ticketId);

  return (
    <section
      className={`space-y-3 rounded-md border p-4 ${data.major ? "border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/10" : ""}`}
      aria-label="Major incident"
      data-testid="card-major"
    >
      <h2 className="flex items-center gap-1.5 text-sm font-semibold">
        <Siren className="size-4" /> {data.major ? "Major incident" : "Outage or widespread issue?"}
      </h2>
      {data.major ? (
        <>
          <p className="text-sm wrap-anywhere">
            {data.public === false ? <span className="text-muted-foreground" data-testid="major-internal">Staff only. Not shown on the request portal.</span> : <><span className="text-muted-foreground">Shown on the request portal:</span> {data.note}</>}
          </p>
          <div className="text-sm">
            <div className="font-medium">Linked tickets ({data.linked.length})</div>
            {data.linked.length ? (
              <ul className="mt-1 space-y-1">
                {data.linked.map((l) => (
                  <li key={l.id}>
                    <Link href={`/tickets/${l.id}`} className="flex items-center gap-2 text-xs hover:underline">
                      <span className="font-mono text-muted-foreground">#{l.id}</span>
                      <span className="min-w-0 flex-1 truncate">{l.subject} · {l.requesterName}</span>
                      <StatusPill status={l.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">None yet. Staff can pick "This affects me too" on the portal, or agents can link tickets here.</p>
            )}
          </div>
          {!closed && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => { setText(""); setMode("resolve"); }} data-testid="button-major-resolve">Resolve all</Button>
              <Button size="sm" variant="outline" onClick={() => { setText(data.note ?? ""); setPub(data.public !== false); setMode("declare"); }}>Edit portal message</Button>
              <Button size="sm" variant="ghost" onClick={() => confirm("Cancel the major incident? Linked tickets will be unlinked but stay open.") && act.mutate({ method: "DELETE", url: `/api/tickets/${ticketId}/major` })}>Cancel major incident</Button>
            </div>
          )}
        </>
      ) : data.parent ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 wrap-anywhere">
            Linked to major incident <Link href={`/tickets/${data.parent.id}`} className="font-medium underline">#{data.parent.id} {data.parent.subject}</Link>. It resolves with the parent.
          </span>
          <Button size="sm" variant="ghost" onClick={() => act.mutate({ method: "POST", url: `/api/tickets/${ticketId}/link-major`, body: { majorId: null } })}>Unlink</Button>
        </div>
      ) : closed ? (
        <p className="text-xs text-muted-foreground">Reopen the ticket to declare or link a major incident.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {candidates.length > 0 && (
            <>
              <select className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Open major incident" data-testid="select-link-major">
                <option value="">Link to an open major incident</option>
                {candidates.map((m) => <option key={m.id} value={m.id}>#{m.id} {m.subject}</option>)}
              </select>
              <Button size="sm" variant="outline" disabled={!pick} onClick={() => act.mutate({ method: "POST", url: `/api/tickets/${ticketId}/link-major`, body: { majorId: Number(pick) } })} data-testid="button-link-major">Link</Button>
            </>
          )}
          <Button size="sm" variant="outline" onClick={() => { setText(""); setPub(true); setMode("declare"); }} data-testid="button-declare-major">Declare major incident</Button>
        </div>
      )}

      <Dialog open={!!mode} onOpenChange={(o) => !o && !act.isPending && setMode("")}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{mode === "resolve" ? "Resolve the major incident" : data.major ? "Edit portal message" : "Declare a major incident"}</DialogTitle>
            <DialogDescription>
              {mode === "resolve"
                ? `This reply goes to the requester of this ticket and all ${data.linked.filter((l) => !["resolved", "closed"].includes(l.status)).length} open linked ticket(s), then resolves them.`
                : "This message appears as a banner on the request portal so staff can see the issue is known. Teams gets an alert. Keep it plain and non-sensitive."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "resolve") act.mutate({ method: "POST", url: `/api/tickets/${ticketId}/major/resolve`, body: { message: text } });
              else act.mutate({ method: "POST", url: `/api/tickets/${ticketId}/major`, body: { note: text, public: pub } });
            }}
          >
            {mode === "declare" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={pub} onChange={(e) => setPub(e.target.checked)} data-testid="check-major-portal" /> Show on the request portal main page</label>}
            <Textarea required={mode === "resolve" || pub} minLength={mode === "resolve" || pub ? 5 : undefined} maxLength={mode === "resolve" ? 5000 : 500} rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === "resolve" ? "e.g. Email is working again. Restart Outlook if it still shows disconnected." : "e.g. Email is down for all staff. We are working on it."} data-testid="input-major-text" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMode("")}>Cancel</Button>
              <Button type="submit" disabled={act.isPending} data-testid="button-major-save">{act.isPending ? "Saving..." : mode === "resolve" ? "Send and resolve all" : "Save"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export type AccessRow = { id: number; ticket: number; item: string; access_level: string; for_user: string; status: string; granted: string | null; remove_on: string | null; license_name: string | null; removed: string | null; grantedByName: string | null; removedByName: string | null; reviewerName: string };

/** Access recorded for the requester. Useful when offboarding. */
export function AccessHeldCard({ email, name }: { email: string; name: string }) {
  const [q, setQ] = useState("");
  const params = q.trim().length >= 3 ? { email: q.trim(), name: "" } : { email, name };
  const { data } = useQuery<AccessRow[]>({ queryKey: ["/api/access/person", params] });
  if (!data) return null;
  return (
    <div className="space-y-2" data-testid="card-access-held">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <KeyRound className="size-3.5" /> Access on record
      </div>
      <Input className="h-8 text-xs" placeholder="Look up another person" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Look up access by name or email" />
      {data.length ? (
        <ul className="space-y-1">
          {data.map((a) => (
            <li key={a.id}>
              <Link href={`/tickets/${a.ticket}`} className="block rounded px-1 py-1 text-xs hover-elevate">
                <span className="block wrap-anywhere font-medium">{a.item}: {a.access_level}</span>
                <span className="text-muted-foreground wrap-anywhere">
                  {a.for_user}
                  {a.license_name ? ` · ${a.license_name} seat` : ""}
                  {a.remove_on ? ` · remove on ${a.remove_on}` : ""} · #{a.ticket}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No granted access recorded{q ? " for that search" : " for this requester"}.</p>
      )}
      {data.length > 0 && <p className="text-xs text-muted-foreground">Offboarding? Open each grant and use "Mark as removed".</p>}
    </div>
  );
}
