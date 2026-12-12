// Pull documents in from SharePoint (Microsoft Graph) as knowledge base drafts. Read only: nothing is written to SharePoint.
// Uses an app registration with the Sites.Read.All application permission (or Sites.Selected for one site).
import type { Express, RequestHandler } from "express";
import mammoth from "mammoth";
import { z } from "zod";
import { sqlite, now } from "./storage";
import { audit } from "./audit";
import { seal, unseal } from "./secrets";
import { terms } from "./workspace-features";
import { saveVersion, kbSnapshot } from "./versions";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS sp_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sp_sources (
  article_id INTEGER PRIMARY KEY, drive_id TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL, web_url TEXT NOT NULL DEFAULT '',
  modified TEXT NOT NULL DEFAULT '', imported_at TEXT NOT NULL, UNIQUE(drive_id, item_id)
);
`);

const LOGIN = () => process.env.MS_LOGIN_BASE || "https://login.microsoftonline.com";
const GRAPH = () => process.env.MS_GRAPH_BASE || "https://graph.microsoft.com";
const GUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const MAX_BYTES = 10 * 1024 * 1024, MAX_FILES = 25, MAX_BODY = 20000;
export const SUPPORTED = [".docx", ".txt", ".md", ".html", ".htm"];

const get = (k: string) => (sqlite.prepare("SELECT value FROM sp_config WHERE key=?").get(k) as { value: string } | undefined)?.value;
const put = (k: string, v: string) => sqlite.prepare("INSERT INTO sp_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);

function creds() {
  const tenant = get("tenant") ?? process.env.SHAREPOINT_TENANT_ID ?? "", client = get("client") ?? process.env.SHAREPOINT_CLIENT_ID ?? "";
  const stored = get("secret");
  const secret = stored !== undefined ? unseal(stored) ?? "" : process.env.SHAREPOINT_CLIENT_SECRET ?? "";
  return { tenant, client, secret, source: get("tenant") !== undefined ? "app" : "environment", lost: stored !== undefined && stored !== "" && unseal(stored) === null };
}

class SpError extends Error { constructor(public status: number, m: string) { super(m); } }
let cached: { key: string; token: string; exp: number } | null = null;
async function token(): Promise<string> {
  const c = creds();
  if (!c.tenant || !c.client || !c.secret) throw new SpError(409, "SharePoint access is not set up yet.");
  const key = `${c.tenant}|${c.client}|${c.secret}`;
  if (cached && cached.key === key && cached.exp > Date.now() + 60000) return cached.token;
  let r: Response;
  try {
    r = await fetch(`${LOGIN()}/${encodeURIComponent(c.tenant)}/oauth2/v2.0/token`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000), body: new URLSearchParams({ client_id: c.client, client_secret: c.secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }) });
  } catch { throw new SpError(502, "Cannot reach Microsoft. Check the server network."); }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const d = String(j?.error_description || "");
    throw new SpError(400, /AADSTS7000215|AADSTS7000222|AADSTS50012/.test(d) ? "The client secret is wrong or expired. Create a new secret and paste its Value, not its Secret ID."
      : /AADSTS700016/.test(d) ? "Microsoft does not know this client ID in this tenant."
      : /AADSTS90002|AADSTS900023/.test(d) ? "Microsoft does not know this tenant ID." : `Microsoft sign-in failed (HTTP ${r.status}). Check the tenant ID, client ID and secret.`);
  }
  cached = { key, token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return cached.token;
}
async function graph(path: string): Promise<any> {
  if (!path.startsWith("/v1.0/")) throw new SpError(502, "Unexpected address.");
  const base = new URL(GRAPH());
  const url = new URL(base.href.replace(/\/$/, "") + path);
  if (url.origin !== base.origin) throw new SpError(502, "Unexpected address in a Microsoft response.");
  let r: Response;
  try { r = await fetch(url.href, { redirect: "error", signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${await token()}` } }); }
  catch (e) { if (e instanceof SpError) throw e; throw new SpError(502, "Cannot reach Microsoft Graph. Check the server network."); }
  if (r.status === 401 || r.status === 403) throw new SpError(403, "Microsoft refused the request. Give the app the Sites.Read.All application permission (or Sites.Selected with access to this site) and grant admin consent.");
  if (r.status === 404) throw new SpError(404, "SharePoint could not find that. Check the address.");
  if (!r.ok) throw new SpError(502, `Microsoft Graph returned HTTP ${r.status}.`);
  return r.json();
}

const hostOk = (h: string) => /\.sharepoint\.com$/i.test(h) || (!!process.env.SHAREPOINT_HOST_SUFFIX && h.toLowerCase().endsWith(process.env.SHAREPOINT_HOST_SUFFIX.toLowerCase()));
/** A site address such as https://town.sharepoint.com/sites/IT, or any link inside that site. */
export function parseSite(raw: string): { host: string; path: string } | string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return "Enter the full address, starting with https://"; }
  if (u.protocol !== "https:" || u.username || u.password || !hostOk(u.hostname)) return "Use an https address on your SharePoint domain, such as https://yourtown.sharepoint.com/sites/IT";
  const seg = decodeURIComponent(u.pathname).split("/").filter(Boolean);
  const i = seg.findIndex((s) => /^(sites|teams)$/i.test(s));
  return { host: u.hostname.toLowerCase(), path: i >= 0 && seg[i + 1] ? `${seg[i].toLowerCase()}/${seg[i + 1]}` : "" };
}

const extOf = (n: string) => (/\.[^.\\/]+$/.exec(n)?.[0] ?? "").toLowerCase();
const ENT: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** Repeats a replacement until the text stops changing, so nested or split tags cannot survive one pass. */
const settle = (t: string, re: RegExp, to: string) => { let prev: string; do { prev = t; t = t.replace(re, to); } while (t !== prev); return t; };
const strip = (h: string) => {
  let t = settle(h, /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  t = t.replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n");
  t = settle(t, /<[^>]*>/g, "");
  t = t.replace(/<[^>]*$/, "").replace(/[<>]/g, " ");
  return t.replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_m, k: string) => ENT[k]); // one pass, so &amp;lt; stays &lt;
};
async function toText(name: string, buf: Buffer): Promise<string> {
  const e = extOf(name);
  let t: string;
  if (e === ".docx") t = (await mammoth.extractRawText({ buffer: buf })).value;
  else if (e === ".html" || e === ".htm") t = strip(buf.toString("utf8"));
  else t = buf.toString("utf8");
  return t.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function download(url: string): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== "https:" && !process.env.MS_GRAPH_BASE) throw new SpError(502, "The download address was not https.");
  const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new SpError(502, `The download returned HTTP ${r.status}.`);
  if (Number(r.headers.get("content-length") || 0) > MAX_BYTES) throw new SpError(413, "The file is larger than 10 MB.");
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > MAX_BYTES) throw new SpError(413, "The file is larger than 10 MB.");
  return b;
}

const idPart = z.string().regex(/^[A-Za-z0-9!_\-.,=$]{1,200}$/, "Invalid id");
const enc = encodeURIComponent;

type ImportResult = { itemId: string; name: string; status: "created" | "updated" | "unchanged" | "failed"; articleId?: number; message?: string };
async function importOne(driveId: string, itemId: string): Promise<ImportResult> {
  let name = itemId;
  try {
    const it = await graph(`/v1.0/drives/${enc(driveId)}/items/${enc(itemId)}?$select=id,name,size,file,folder,webUrl,lastModifiedDateTime,@microsoft.graph.downloadUrl`);
    name = String(it.name || itemId);
    if (it.folder) return { itemId, name, status: "failed", message: "That is a folder. Open it and choose files." };
    if (!SUPPORTED.includes(extOf(name))) return { itemId, name, status: "failed", message: `${extOf(name) || "This"} files are not supported. Use Word (.docx), text, Markdown or HTML.` };
    if (Number(it.size) > MAX_BYTES) return { itemId, name, status: "failed", message: "The file is larger than 10 MB." };
    const url = it["@microsoft.graph.downloadUrl"];
    if (!url) return { itemId, name, status: "failed", message: "SharePoint did not give a download address for this file." };
    let body = await toText(name, await download(url));
    if (body.length < 5) return { itemId, name, status: "failed", message: "The file has no readable text." };
    if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY - 60).trimEnd() + "\n\n[Shortened: the original is longer than the article limit.]";
    const known = sqlite.prepare("SELECT article_id FROM sp_sources WHERE drive_id=? AND item_id=?").get(driveId, itemId) as { article_id: number } | undefined;
    const base = name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
    const title = (base.length < 3 ? base.padEnd(3, ".") : base).slice(0, 160);
    const meta = { modified: String(it.lastModifiedDateTime || ""), url: String(it.webUrl || "") };
    if (known) {
      const cur = sqlite.prepare("SELECT body FROM kb_articles WHERE id=?").get(known.article_id) as { body: string } | undefined;
      if (cur) {
        if (cur.body === body) { sqlite.prepare("UPDATE sp_sources SET modified=?, web_url=? WHERE article_id=?").run(meta.modified, meta.url, known.article_id); return { itemId, name, status: "unchanged", articleId: known.article_id }; }
        const k = kbSnapshot(known.article_id)!;
        saveVersion("kb", known.article_id, k.title, k.snapshot, "SharePoint import", "Before a SharePoint re-import");
        sqlite.prepare("UPDATE kb_articles SET body=? WHERE id=?").run(body, known.article_id);
        sqlite.prepare("UPDATE sp_sources SET modified=?, web_url=?, name=?, imported_at=? WHERE article_id=?").run(meta.modified, meta.url, name, now(), known.article_id);
        return { itemId, name, status: "updated", articleId: known.article_id };
      }
      sqlite.prepare("DELETE FROM sp_sources WHERE article_id=?").run(known.article_id);
    }
    const id = Number(sqlite.prepare("INSERT INTO kb_articles(title,keywords,body,audience) VALUES(?,?,?,'draft')").run(title, terms(title).slice(0, 12).join(" "), body).lastInsertRowid);
    sqlite.prepare("INSERT INTO sp_sources(article_id,drive_id,item_id,name,web_url,modified,imported_at) VALUES(?,?,?,?,?,?,?)").run(id, driveId, itemId, name, meta.url, meta.modified, now());
    return { itemId, name, status: "created", articleId: id };
  } catch (e) {
    return { itemId, name, status: "failed", message: e instanceof SpError || e instanceof Error ? e.message.slice(0, 200) : "Import failed" };
  }
}

export function registerSharePoint(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const fail = (res: any, e: unknown) => { const s = e instanceof SpError ? e : new SpError(502, "SharePoint request failed"); res.status(s.status).json({ message: s.message }); };

  app.get("/api/sharepoint/config", admin, (_req, res) => {
    const c = creds();
    res.json({ tenant: c.tenant, client: c.client, secretSet: !!c.secret, secretLost: c.lost, configured: !!(c.tenant && c.client && c.secret), source: c.source });
  });
  app.put("/api/sharepoint/config", admin, (req, res) => {
    const p = z.object({ tenant: z.string().trim().refine((v) => !v || GUID.test(v), "must be a GUID like 11111111-2222-3333-4444-555555555555"), client: z.string().trim().refine((v) => !v || GUID.test(v), "must be a GUID like 11111111-2222-3333-4444-555555555555"), secret: z.string().max(500).optional() }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".")}: ${p.error.issues[0].message}` });
    put("tenant", p.data.tenant); put("client", p.data.client);
    if (p.data.secret) put("secret", seal(p.data.secret)); else if (get("secret") === undefined) put("secret", seal(process.env.SHAREPOINT_CLIENT_SECRET ?? ""));
    cached = null;
    audit(req.user, "sharepoint.config", "SharePoint access saved", req.ip);
    res.json({ ok: true });
  });
  app.post("/api/sharepoint/test", admin, async (_req, res) => {
    try { cached = null; await token(); res.json({ ok: true, message: "Signed in to Microsoft. Next, open a site to check it can be read." }); } catch (e) { fail(res, e); }
  });

  /** Finds a site from its address and lists its document libraries. */
  app.post("/api/sharepoint/site", admin, async (req, res) => {
    const p = z.object({ url: z.string().max(500) }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: "url: Enter the site address" });
    const s = parseSite(p.data.url);
    if (typeof s === "string") return res.status(400).json({ message: `url: ${s}` });
    try {
      const site = await graph(`/v1.0/sites/${s.host}${s.path ? ":/" + s.path.split("/").map(enc).join("/") : ""}?$select=id,displayName,webUrl`);
      const drives = await graph(`/v1.0/sites/${enc(site.id)}/drives?$select=id,name,webUrl`);
      res.json({ name: String(site.displayName || s.path || s.host), libraries: (drives.value ?? []).map((d: any) => ({ id: String(d.id), name: String(d.name) })) });
    } catch (e) { fail(res, e); }
  });

  /** One folder level: the root of a library, or a folder inside it. */
  app.get("/api/sharepoint/browse", admin, async (req, res) => {
    const d = idPart.safeParse(req.query.drive), i = req.query.item ? idPart.safeParse(req.query.item) : null;
    if (!d.success || (i && !i.success)) return res.status(400).json({ message: "drive: Choose a library" });
    try {
      const sel = "$select=id,name,size,folder,file,webUrl,lastModifiedDateTime&$top=200";
      const j = await graph(`/v1.0/drives/${enc(d.data)}/${i?.success ? `items/${enc(i.data)}` : "root"}/children?${sel}`);
      const items = (j.value ?? []).map((x: any) => ({ id: String(x.id), name: String(x.name), folder: !!x.folder, size: Number(x.size) || 0, modified: String(x.lastModifiedDateTime || ""), supported: !x.folder && SUPPORTED.includes(extOf(String(x.name))) }));
      items.sort((a: any, b: any) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
      res.json({ items, more: !!j["@odata.nextLink"] });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/sharepoint/import", admin, async (req, res) => {
    const p = z.object({ driveId: idPart, itemIds: z.array(idPart).min(1, "Choose at least one file").max(MAX_FILES, `Choose ${MAX_FILES} files or fewer at a time`) }).safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "itemIds"}: ${p.error.issues[0].message}` });
    const results: ImportResult[] = [];
    for (const id of Array.from(new Set(p.data.itemIds))) results.push(await importOne(p.data.driveId, id));
    const n = results.filter((r) => r.status === "created" || r.status === "updated").length;
    if (n) audit(req.user, "sharepoint.import", `${n} article(s) from SharePoint`, req.ip);
    res.json({ results });
  });

  app.post("/api/sharepoint/resync/:articleId", admin, async (req, res) => {
    const s = sqlite.prepare("SELECT drive_id,item_id FROM sp_sources WHERE article_id=?").get(Number(req.params.articleId)) as { drive_id: string; item_id: string } | undefined;
    if (!s) return res.status(404).json({ message: "This article was not imported from SharePoint." });
    const r = await importOne(s.drive_id, s.item_id);
    if (r.status === "failed") return res.status(502).json({ message: r.message });
    if (r.status === "updated") audit(req.user, "sharepoint.resync", r.name, req.ip);
    res.json(r);
  });

  app.get("/api/sharepoint/sources", agent, (_req, res) => {
    const rows = sqlite.prepare("SELECT article_id,name,web_url,imported_at,modified FROM sp_sources").all() as { article_id: number; name: string; web_url: string; imported_at: string; modified: string }[];
    res.json(rows.map((r) => ({ articleId: r.article_id, name: r.name, webUrl: r.web_url, importedAt: r.imported_at, modified: r.modified })));
  });
}
