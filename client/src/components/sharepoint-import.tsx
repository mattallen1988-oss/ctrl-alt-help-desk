import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, File, Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, queryClient } from "@/lib/queryClient";

type Cfg = { tenant: string; client: string; secretSet: boolean; secretLost: boolean; configured: boolean; source: string };
type Item = { id: string; name: string; folder: boolean; size: number; modified: string; supported: boolean };
type Result = { itemId: string; name: string; status: string; articleId?: number; message?: string };
const clean = (m: string) => m.replace(/^\w+:\s*/, "");
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function SharePointImport({ open, onClose }: { open: boolean; onClose: () => void }) {
  const cfg = useQuery<Cfg>({ queryKey: ["/api/sharepoint/config"], enabled: open, staleTime: 0 });
  const [setup, setSetup] = useState<{ tenant: string; client: string; secret: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [url, setUrl] = useState("");
  const [site, setSite] = useState<{ name: string; libraries: { id: string; name: string }[] } | null>(null);
  const [drive, setDrive] = useState<{ id: string; name: string } | null>(null);
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [results, setResults] = useState<Result[] | null>(null);
  const err = (e: Error) => setMsg({ ok: false, text: clean(e.message) });
  const here = trail[trail.length - 1]?.id;
  const items = useQuery<{ items: Item[]; more: boolean }>({ queryKey: ["/api/sharepoint/browse", { drive: drive?.id, item: here }], enabled: !!drive, staleTime: 0 });

  const saveCfg = useMutation({
    mutationFn: async (f: NonNullable<typeof setup>) => { await api("PUT", "/api/sharepoint/config", f); return api("POST", "/api/sharepoint/test"); },
    onSuccess: (r: any) => { setMsg({ ok: true, text: r.message }); setSetup(null); cfg.refetch(); },
    onError: (e: Error) => { err(e); cfg.refetch(); },
  });
  const find = useMutation({ mutationFn: () => api("POST", "/api/sharepoint/site", { url }), onSuccess: (s) => { setMsg(null); setSite(s); setDrive(null); setTrail([]); setPicked([]); setResults(null); }, onError: err });
  const run = useMutation({
    mutationFn: () => api("POST", "/api/sharepoint/import", { driveId: drive!.id, itemIds: picked }),
    onSuccess: (r: { results: Result[] }) => { setMsg(null); setResults(r.results); setPicked([]); for (const k of ["/api/kb", "/api/sharepoint/sources", "/api/kb/stats"]) queryClient.invalidateQueries({ queryKey: [k] }); },
    onError: err,
  });
  const c = cfg.data;
  const showSetup = setup ?? (c && !c.configured ? { tenant: c.tenant, client: c.client, secret: "" } : null);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import from SharePoint</DialogTitle>
          <DialogDescription>Reads Word, text, Markdown and HTML files and creates draft articles. Nothing in SharePoint is changed.</DialogDescription>
        </DialogHeader>
        {msg ? <p role="alert" className={`rounded-md border p-2 text-sm ${msg.ok ? "" : "border-red-500"}`} data-testid="sp-message">{msg.text}</p> : null}
        {!c ? <p className="text-sm text-muted-foreground">Loading...</p> : showSetup ? (
          <form className="grid gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); setMsg(null); saveCfg.mutate(showSetup); }}>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>A Microsoft 365 administrator opens Microsoft Entra admin center, App registrations, New registration. Name it Help Desk SharePoint. Leave the redirect address empty.</li>
              <li>Open API permissions, Add a permission, Microsoft Graph, Application permissions. Add Sites.Read.All (or Sites.Selected to limit it to one site). Choose Grant admin consent.</li>
              <li>Open Certificates and secrets, New client secret. Copy the Value right away.</li>
              <li>Copy the Directory (tenant) ID and Application (client) ID from the Overview page. Paste all three below.</li>
            </ol>
            <div className="space-y-1.5"><Label htmlFor="sp-tenant">Directory (tenant) ID</Label><Input id="sp-tenant" required value={showSetup.tenant} onChange={(e) => setSetup({ ...showSetup, tenant: e.target.value })} data-testid="input-sp-tenant" /></div>
            <div className="space-y-1.5"><Label htmlFor="sp-client">Application (client) ID</Label><Input id="sp-client" required value={showSetup.client} onChange={(e) => setSetup({ ...showSetup, client: e.target.value })} data-testid="input-sp-client" /></div>
            <div className="space-y-1.5"><Label htmlFor="sp-secret">Client secret value{c.secretSet ? " (leave empty to keep the saved one)" : ""}</Label><Input id="sp-secret" type="password" autoComplete="off" required={!c.secretSet} value={showSetup.secret} onChange={(e) => setSetup({ ...showSetup, secret: e.target.value })} data-testid="input-sp-secret" /></div>
            {c.secretLost ? <p className="text-red-700 dark:text-red-300">The saved secret can no longer be read. Enter it again.</p> : null}
            <DialogFooter>{c.configured ? <Button type="button" variant="ghost" onClick={() => setSetup(null)}>Cancel</Button> : null}<Button type="submit" disabled={saveCfg.isPending} data-testid="button-sp-save">Save and test sign-in</Button></DialogFooter>
          </form>
        ) : (
          <div className="grid gap-3 text-sm">
            <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); find.mutate(); }}>
              <Input aria-label="SharePoint site address" className="min-w-0 flex-1" placeholder="https://contoso.sharepoint.com/sites/IT" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="input-sp-url" />
              <Button type="submit" disabled={find.isPending || !url} data-testid="button-sp-site">Open site</Button>
              <Button type="button" variant="ghost" onClick={() => setSetup({ tenant: c.tenant, client: c.client, secret: "" })}>Sign-in settings</Button>
            </form>
            {site && !drive ? (
              <div className="space-y-1"><p className="font-medium">{site.name}: choose a library</p>
                {site.libraries.map((l) => <button key={l.id} type="button" className="flex w-full items-center gap-2 rounded-md border p-2 text-left hover:bg-muted" onClick={() => { setDrive(l); setTrail([]); }} data-testid={`sp-library-${l.name}`}><Folder className="size-4" /> {l.name}</button>)}
                {!site.libraries.length ? <p className="text-muted-foreground">No document libraries found.</p> : null}
              </div>
            ) : null}
            {drive ? (
              <div className="space-y-2">
                <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-xs">
                  <button type="button" className="underline" onClick={() => { setDrive(null); setTrail([]); }}>{site?.name}</button><ChevronRight className="size-3" />
                  <button type="button" className="underline" onClick={() => setTrail([])}>{drive.name}</button>
                  {trail.map((t, i) => <span key={t.id} className="flex items-center gap-1"><ChevronRight className="size-3" /><button type="button" className="underline" onClick={() => setTrail(trail.slice(0, i + 1))}>{t.name}</button></span>)}
                </nav>
                {items.isLoading ? <p className="text-muted-foreground">Loading...</p> : items.error ? <p role="alert">{clean((items.error as Error).message)}</p> : (
                  <ul className="divide-y rounded-md border">
                    {items.data?.items.map((x) => (
                      <li key={x.id} className="flex items-center gap-2 p-2">
                        {x.folder ? <button type="button" className="flex flex-1 items-center gap-2 text-left" onClick={() => setTrail([...trail, { id: x.id, name: x.name }])}><Folder className="size-4" /> {x.name}</button>
                          : <label className={`flex flex-1 items-center gap-2 ${x.supported ? "" : "text-muted-foreground"}`}><input type="checkbox" disabled={!x.supported} checked={picked.includes(x.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, x.id] : picked.filter((p) => p !== x.id))} data-testid={`sp-file-${x.name}`} /><File className="size-4" /> <span className="wrap-anywhere">{x.name}</span>{x.supported ? null : <span className="text-xs">(type not supported)</span>}</label>}
                        {!x.folder ? <span className="text-xs text-muted-foreground">{kb(x.size)}</span> : null}
                      </li>
                    ))}
                    {!items.data?.items.length ? <li className="p-2 text-muted-foreground">Nothing here.</li> : null}
                  </ul>
                )}
                {items.data?.more ? <p className="text-xs text-muted-foreground">Only the first 200 entries are shown. Open a subfolder to see the rest.</p> : null}
                <Button disabled={!picked.length || run.isPending} onClick={() => run.mutate()} data-testid="button-sp-import">{run.isPending ? "Importing..." : `Import ${picked.length || ""} selected`}</Button>
              </div>
            ) : null}
            {results ? (
              <ul className="space-y-1 rounded-md border p-2" data-testid="sp-results">
                {results.map((r) => <li key={r.itemId}><span className="font-medium">{r.name}</span>: {r.status}{r.message ? ` (${r.message})` : ""}</li>)}
                <li className="text-xs text-muted-foreground">New articles are drafts. Review them in the knowledge base, then set who can see them.</li>
              </ul>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
