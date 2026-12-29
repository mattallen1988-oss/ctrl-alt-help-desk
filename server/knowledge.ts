// Knowledge support: helpful votes, usage, stale flags, article from a ticket, embeddable widget, and Teams lookups.
import type { Express, RequestHandler } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, ticketStore, getSettings, now } from "./storage";
import { terms } from "./workspace-features";
import { audit } from "./audit";
import { separateClients } from "./clients";
import { ticketUrl } from "./teams";
import { saveVersion, kbSnapshot, listVersions, readVersion } from "./versions";

sqlite.exec(`CREATE TABLE IF NOT EXISTS kb_meta (article_id INTEGER PRIMARY KEY, shown INTEGER NOT NULL DEFAULT 0, reviewed TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_sources (article_id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kb_votes (article_id INTEGER NOT NULL, voter TEXT NOT NULL, helpful INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY(article_id, voter));`);

export const STALE_DAYS = 180;
type A = { id: number; title: string; keywords: string; body: string; audience: string };

/** Staff or public search, for the Teams command and the widget. */
export function kbSearch(q: string, staff: boolean, limit = 3): A[] {
  const words = terms(q.slice(0, 200));
  if (!words.length) return [];
  const rows = sqlite.prepare("SELECT * FROM kb_articles WHERE audience='public' OR (?=1 AND audience='staff')").all(staff ? 1 : 0) as A[];
  return rows.map((a) => { const t = terms(a.title), k = terms(a.keywords); return { a, s: words.reduce((n, w) => n + (t.includes(w) ? 3 : 0) + (k.includes(w) ? 2 : 0), 0) }; })
    .filter((x) => x.s > 0).sort((x, y) => y.s - x.s || x.a.id - y.a.id).slice(0, limit).map((x) => x.a);
}

const ensure = (id: number) => sqlite.prepare("INSERT OR IGNORE INTO kb_meta(article_id,reviewed) VALUES(?,?)").run(id, now());

export function registerKnowledge(app: Express, agent: RequestHandler, admin: RequestHandler) {
  // Count how often each article is offered, and mark an article reviewed when an admin edits it.
  app.use(["/api/kb/suggest", "/api/portal/kb/suggest"], (_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (Array.isArray(body)) for (const a of body as A[]) { ensure(a.id); sqlite.prepare("UPDATE kb_meta SET shown=shown+1 WHERE article_id=?").run(a.id); }
      return json(body);
    };
    next();
  });
  // Keep the state an edit is about to replace
  app.put("/api/kb/:id", admin, (req, _res, next) => { const k = kbSnapshot(Number(req.params.id)); if (k) saveVersion("kb", Number(req.params.id), k.title, k.snapshot, req.user!.name); next(); });
  app.get("/api/kb/:id/versions", admin, (req, res) => {
    const id = Number(req.params.id), k = kbSnapshot(id);
    if (!k) return res.status(404).json({ message: "Article not found" });
    res.json(listVersions("kb", id, k.snapshot));
  });
  app.get("/api/kb/:id/versions/:vid", admin, (req, res) => {
    const v = readVersion("kb", Number(req.params.id), Number(req.params.vid));
    if (!v) return res.status(404).json({ message: "Version not found" });
    res.json(v);
  });
  app.post("/api/kb/:id/versions/:vid/restore", admin, (req, res) => {
    const id = Number(req.params.id), cur = kbSnapshot(id), v = readVersion("kb", id, Number(req.params.vid));
    if (!cur || !v) return res.status(404).json({ message: "Version not found" });
    saveVersion("kb", id, cur.title, cur.snapshot, req.user!.name, "Before a restore");
    const x = v.snapshot;
    sqlite.prepare("UPDATE kb_articles SET title=?,keywords=?,body=?,audience=? WHERE id=?").run(x.title, x.keywords, x.body, x.audience, id);
    ensure(id); sqlite.prepare("UPDATE kb_meta SET reviewed=? WHERE article_id=?").run(now(), id);
    audit(req.user, "kb.restore", `${x.title} (version from ${v.changedAt})`, req.ip);
    res.json({ ok: true });
  });
  app.put("/api/kb/:id", admin, (req, _res, next) => { ensure(Number(req.params.id)); sqlite.prepare("UPDATE kb_meta SET reviewed=? WHERE article_id=?").run(now(), Number(req.params.id)); next(); });
  // The widget runs on other pages, so these read and vote routes allow any origin. They carry no cookies and no private data.
  app.use("/api/portal/kb", (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*"); res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  const vote = (id: number, voter: string, helpful: boolean) => {
    const a = sqlite.prepare("SELECT audience FROM kb_articles WHERE id=?").get(id) as { audience: string } | undefined;
    if (!a) return false;
    sqlite.prepare("INSERT INTO kb_votes(article_id,voter,helpful,created) VALUES(?,?,?,?) ON CONFLICT(article_id,voter) DO UPDATE SET helpful=excluded.helpful, created=excluded.created").run(id, voter, helpful ? 1 : 0, now());
    return true;
  };
  const body = z.object({ helpful: z.boolean() });
  app.post("/api/portal/kb/:id/vote", (req, res) => {
    const id = Number(req.params.id), b = body.safeParse(req.body);
    const art = sqlite.prepare("SELECT audience FROM kb_articles WHERE id=?").get(id) as { audience: string } | undefined;
    if (!b.success || !getSettings().portalEnabled || art?.audience !== "public") return res.status(b.success ? 404 : 400).json({ message: b.success ? "Article not found" : "helpful: Send true or false" });
    const voter = "ip:" + crypto.createHash("sha256").update(`${req.ip}|${req.headers["user-agent"] ?? ""}`).digest("hex").slice(0, 24);
    vote(id, voter, b.data.helpful);
    res.json({ ok: true });
  });
  app.post("/api/kb/:id/vote", agent, (req, res) => {
    const b = body.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "helpful: Send true or false" });
    if (!vote(Number(req.params.id), `user:${req.user!.id}`, b.data.helpful)) return res.status(404).json({ message: "Article not found" });
    res.json({ ok: true });
  });

  app.get("/api/kb/stats", agent, (_req, res) => {
    const rows = sqlite.prepare("SELECT * FROM kb_articles ORDER BY title").all() as A[];
    const cutoff = Date.now() - STALE_DAYS * 86400000;
    res.json(rows.map((a) => {
      ensure(a.id);
      const m = sqlite.prepare("SELECT shown,reviewed FROM kb_meta WHERE article_id=?").get(a.id) as { shown: number; reviewed: string };
      const v = sqlite.prepare("SELECT COALESCE(SUM(helpful),0) up, COALESCE(SUM(1-helpful),0) down FROM kb_votes WHERE article_id=?").get(a.id) as { up: number; down: number };
      const src = sqlite.prepare("SELECT ticket_id FROM kb_sources WHERE article_id=?").get(a.id) as { ticket_id: number } | undefined;
      const stale = Date.parse(m.reviewed) < cutoff;
      const weak = v.down >= 3 && v.down > v.up;
      return { id: a.id, title: a.title, audience: a.audience, shown: m.shown, helpful: v.up, notHelpful: v.down, reviewed: m.reviewed, stale, needsWork: weak, sourceTicket: src?.ticket_id ?? null };
    }));
  });
  app.post("/api/kb/:id/reviewed", admin, (req, res) => {
    const id = Number(req.params.id);
    if (!sqlite.prepare("SELECT 1 FROM kb_articles WHERE id=?").get(id)) return res.status(404).json({ message: "Article not found" });
    ensure(id); sqlite.prepare("UPDATE kb_meta SET reviewed=? WHERE article_id=?").run(now(), id);
    res.json({ ok: true });
  });

  /** The draft already made from this ticket, if there is one. */
  const draftFor = (ticketId: number) =>
    sqlite.prepare("SELECT a.id, a.title, a.audience FROM kb_sources s JOIN kb_articles a ON a.id=s.article_id WHERE s.ticket_id=? ORDER BY a.id DESC LIMIT 1").get(ticketId) as { id: number; title: string; audience: string } | undefined;

  app.get("/api/tickets/:id/kb-article", agent, (req, res) => res.json(draftFor(Number(req.params.id)) ?? null));

  /**
   * Drafts an article from a ticket: the problem as the title, the last staff reply as the fix, and the latest internal notes
   * under a heading that says to remove them. An admin reviews and publishes it. One ticket makes one article.
   */
  app.post("/api/tickets/:id/kb-article", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const have = draftFor(t.id);
    if (have) return res.status(200).json({ ...have, existing: true });
    const fix = sqlite.prepare("SELECT body FROM comments WHERE ticket_id=? AND kind='reply' AND author_id IS NOT NULL ORDER BY id DESC LIMIT 1").get(t.id) as { body: string } | undefined;
    const notes = (sqlite.prepare("SELECT body FROM comments WHERE ticket_id=? AND kind='note' AND author_id IS NOT NULL ORDER BY id DESC LIMIT 3").all(t.id) as { body: string }[]).reverse();
    const title = t.subject.replace(/^(re|fwd?):\s*/i, "").slice(0, 160).padEnd(3, ".");
    const keywords = Array.from(new Set([...terms(t.subject), ...terms(t.category)])).slice(0, 12).join(" ");
    let text = `Problem\n${t.description.slice(0, 1500)}\n\nFix\n${fix?.body.slice(0, 3000) ?? "Describe the steps that fixed it."}`;
    if (notes.length) text += `\n\nInternal notes from the ticket (remove names, addresses and anything private before publishing)\n${notes.map((n) => `- ${n.body.slice(0, 600)}`).join("\n")}`;
    text += `\n\nDrafted from ticket #${t.id}`;
    const id = Number(sqlite.prepare("INSERT INTO kb_articles(title,keywords,body,audience,client) VALUES(?,?,?,'draft',?)").run(title, keywords, text, separateClients() ? t.department : "").lastInsertRowid);
    ensure(id);
    sqlite.prepare("INSERT INTO kb_sources(article_id,ticket_id) VALUES(?,?)").run(id, t.id);
    audit(req.user, "kb.from_ticket", `ticket #${t.id} to article ${id}`, req.ip);
    res.status(201).json({ id, title, audience: "draft", existing: false });
  });

  /** One-line embed: <script src="https://help.example.org/widget.js" defer></script> */
  app.get("/widget.js", (_req, res) => {
    res.type("application/javascript").setHeader("Cache-Control", "public, max-age=300");
    res.send(WIDGET);
  });
}

/** Teams reply text for `kb <question>`. */
export function kbTeamsReply(q: string): string {
  const hits = kbSearch(q, true);
  if (!hits.length) return `No articles matched "${q}". Mention me with the problem to open a ticket.`;
  return hits.map((a) => `**${a.title}**\n\n${a.body.slice(0, 400)}${a.body.length > 400 ? "..." : ""}`).join("\n\n---\n\n");
}
void ticketUrl;

const WIDGET = `(function(){
  var s=document.currentScript,o=s&&s.src?new URL(s.src).origin:location.origin;
  var c=s&&s.getAttribute("data-client")||"";
  if(document.getElementById("hd-widget"))return;
  var css=document.createElement("style");
  css.textContent="#hd-widget{position:fixed;right:16px;bottom:16px;z-index:2147483000;font:14px/1.4 system-ui,sans-serif}#hd-widget button.hd-b{background:#0f6b62;color:#fff;border:0;border-radius:24px;padding:10px 16px;cursor:pointer;font-size:14px}#hd-p{display:none;width:min(340px,calc(100vw - 32px));max-height:70vh;overflow:auto;background:#fff;color:#111;border:1px solid #ccd;border-radius:12px;padding:12px;margin-bottom:8px;box-shadow:0 6px 24px rgba(0,0,0,.18)}#hd-p input{width:100%;box-sizing:border-box;padding:8px;border:1px solid #bbb;border-radius:6px}#hd-p h4{margin:10px 0 2px;font-size:14px}#hd-p p{margin:0 0 6px;white-space:pre-wrap}#hd-p a{color:#0f6b62}#hd-p small button{background:none;border:0;color:#0f6b62;cursor:pointer;padding:0 6px 0 0}";
  document.head.appendChild(css);
  var w=document.createElement("div");w.id="hd-widget";
  w.innerHTML='<div id="hd-p" role="dialog" aria-label="Help"><strong>How can we help?</strong><input id="hd-q" placeholder="Describe the problem" aria-label="Describe the problem"><div id="hd-r"></div><p style="margin-top:8px"><a id="hd-t">Open a ticket</a></p></div><button class="hd-b" type="button" aria-expanded="false">Help</button>';
  document.body.appendChild(w);
  var p=w.querySelector("#hd-p"),b=w.querySelector(".hd-b"),q=w.querySelector("#hd-q"),r=w.querySelector("#hd-r"),tm;
  w.querySelector("#hd-t").href=o+(c?"/#/for/"+encodeURIComponent(c):"/#/submit");w.querySelector("#hd-t").target="_blank";
  b.onclick=function(){var open=p.style.display==="block";p.style.display=open?"none":"block";b.setAttribute("aria-expanded",String(!open));if(!open)q.focus()};
  function esc(t){var d=document.createElement("div");d.textContent=t;return d.innerHTML}
  function vote(id,h,el){fetch(o+"/api/portal/kb/"+id+"/vote",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({helpful:h})}).then(function(){el.textContent="Thanks for the feedback."})}
  q.oninput=function(){clearTimeout(tm);tm=setTimeout(function(){
    if(q.value.trim().length<3){r.innerHTML="";return}
    fetch(o+"/api/portal/kb/suggest?q="+encodeURIComponent(q.value)+(c?"&client="+encodeURIComponent(c):"")).then(function(x){return x.json()}).then(function(a){
      r.innerHTML=a.length?"":"<p>No matching articles. Open a ticket below.</p>";
      a.forEach(function(x){var d=document.createElement("div");d.innerHTML="<h4>"+esc(x.title)+"</h4><p>"+esc(x.body)+"</p><small>Did this help? <button data-h=1>Yes</button><button data-h=0>No</button></small>";
        d.querySelectorAll("button").forEach(function(bt){bt.onclick=function(){vote(x.id,bt.dataset.h==="1",bt.parentNode)}});r.appendChild(d)})
    }).catch(function(){r.innerHTML="<p>Search is unavailable. Open a ticket below.</p>"})
  },300)};
})();`;
