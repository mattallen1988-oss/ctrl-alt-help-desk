// Optional AI helpers on a model you host yourself (Ollama, or any server that speaks the OpenAI chat format,
// such as llama.cpp or vLLM). Off by default. Nothing leaves your network unless you point it elsewhere.
// Helpers only suggest: they summarize a ticket, draft a reply, or suggest a category and priority.
// A person always reviews and sends. Tickets marked CJIS are never sent to the model.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { PRIORITIES } from "@shared/schema";
import { sqlite, ticketStore, commentStore, getSettings } from "./storage";
import { audit } from "./audit";

sqlite.exec("CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
type Cfg = { enabled: boolean; style: "ollama" | "openai"; url: string; model: string; timeoutSec: number };
const DEFAULT: Cfg = { enabled: false, style: "ollama", url: "http://ollama:11434", model: "llama3.1:8b", timeoutSec: 60 };

export function getAi(): Cfg {
  const r = sqlite.prepare("SELECT v FROM auto_config WHERE k='ai'").get() as { v: string } | undefined;
  if (!r) return DEFAULT;
  try { const j = JSON.parse(r.v); return { ...DEFAULT, ...j, enabled: j.enabled === true }; } catch { return DEFAULT; }
}
const cfgSchema = z.object({
  enabled: z.boolean(), style: z.enum(["ollama", "openai"]),
  url: z.string().trim().max(300).refine((u) => { try { const p = new URL(u); return (p.protocol === "http:" || p.protocol === "https:") && !p.hostname.startsWith("169.254."); } catch { return false; } }, "Enter a web address such as http://ollama:11434"),
  model: z.string().trim().min(1, "Enter a model name").max(100), timeoutSec: z.number().int().min(5).max(300),
});

async function ask(c: Cfg, system: string, user: string, json = false): Promise<string> {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), c.timeoutSec * 1000);
  const base = c.url.replace(/\/+$/, "");
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  try {
    const r = c.style === "ollama"
      ? await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctl.signal, body: JSON.stringify({ model: c.model, messages, stream: false, ...(json ? { format: "json" } : {}), options: { temperature: 0.2 } }) })
      : await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctl.signal, body: JSON.stringify({ model: c.model, messages, temperature: 0.2, ...(json ? { response_format: { type: "json_object" } } : {}) }) });
    if (!r.ok) throw Object.assign(new Error(`The model server answered ${r.status}`), { status: 502 });
    const j: any = await r.json();
    const out = String(j?.message?.content ?? j?.choices?.[0]?.message?.content ?? "").trim();
    if (!out) throw Object.assign(new Error("The model returned nothing"), { status: 502 });
    return out.slice(0, 6000);
  } catch (e: any) {
    if (e?.status) throw e;
    throw Object.assign(new Error(e?.name === "AbortError" ? "The model took too long to answer" : "Could not reach the model server"), { status: 502 });
  } finally { clearTimeout(timer); }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + " [cut]" : s);
/** Text sent to the model. Names, emails and phone numbers are left out. */
function ticketText(id: number, internal: boolean) {
  const t = ticketStore.get(id)!;
  const lines = commentStore.list(id).filter((c) => internal || c.kind === "reply").slice(-12).map((c) => `${c.kind === "note" ? "Internal note" : c.authorId ? "Agent" : "Requester"}: ${clip(c.body, 800)}`);
  return `Subject: ${clip(t.subject, 200)}\nCategory: ${t.category}\nPriority: ${t.priority}\nStatus: ${t.status}\nDescription: ${clip(t.description, 1500)}\n\nConversation:\n${lines.join("\n") || "(none yet)"}`;
}
const scrub = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/\+?\d[\d\s().-]{8,}\d/g, "[phone]");

export function registerAi(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const hits = new Map<number, { n: number; reset: number }>();
  const allow = (uid: number) => { const t = Date.now(), h = hits.get(uid); if (!h || h.reset < t) { hits.set(uid, { n: 1, reset: t + 60000 }); return true; } return ++h.n <= 20; };

  app.get("/api/ai/status", agent, (_req, res) => res.json({ enabled: getAi().enabled }));
  app.get("/api/settings/ai", admin, (_req, res) => res.json(getAi()));
  app.put("/api/settings/ai", admin, (req, res) => {
    const p = cfgSchema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "input"}: ${p.error.issues[0].message}` });
    sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('ai',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(p.data));
    audit(req.user ?? null, "ai.save", `${p.data.enabled ? "on" : "off"} ${p.data.style} ${p.data.url} ${p.data.model}`, req.ip ?? "");
    res.json(getAi());
  });
  app.post("/api/settings/ai/test", admin, async (req, res) => {
    const p = cfgSchema.safeParse({ ...getAi(), ...req.body });
    if (!p.success) return res.status(400).json({ message: p.error.issues[0].message });
    try { const out = await ask(p.data, "Answer with one short word.", "Say ready.", false); res.json({ ok: true, sample: out.slice(0, 80) }); }
    catch (e: any) { res.status(e.status ?? 502).json({ message: e.message }); }
  });

  const run = (name: string, build: (id: number, c: Cfg) => Promise<unknown>): RequestHandler => async (req, res) => {
    const c = getAi();
    if (!c.enabled) return res.status(409).json({ message: "AI helpers are turned off" });
    const id = Number(req.params.id);
    if (!ticketStore.get(id)) return res.status(404).json({ message: "Ticket not found" });
    if (sqlite.prepare("SELECT 1 FROM cjis_flags WHERE ticket_id=?").get(id)) return res.status(403).json({ message: "AI helpers are never used on tickets marked CJIS" });
    if (!allow(req.user!.id)) return res.status(429).json({ message: "Slow down: 20 AI requests a minute" });
    try {
      const out = await build(id, c);
      audit(req.user ?? null, "ai.use", `${name} on ticket #${id}`, req.ip ?? ""); // the text itself is not stored
      res.json(out);
    } catch (e: any) { res.status(e.status ?? 502).json({ message: e.message }); }
  };

  app.post("/api/tickets/:id/ai/summary", agent, run("summary", async (id, c) => ({
    text: await ask(c, "You summarize IT help desk tickets for the technician. Write 3 to 5 short plain sentences: the problem, what was tried, and what is left. Do not invent facts. Do not use dashes as punctuation.", scrub(ticketText(id, true))),
  })));
  app.post("/api/tickets/:id/ai/reply", agent, run("reply", async (id, c) => ({
    text: await ask(c, "You draft a reply from an IT help desk technician to the person who asked for help. Be polite, brief and specific. Ask at most one question if information is missing. Do not promise times. Do not mention internal notes. Do not use dashes as punctuation. Do not sign with a name. Output only the reply text.", scrub(ticketText(id, false))),
  })));
  app.post("/api/tickets/:id/ai/triage", agent, run("triage", async (id, c) => {
    const cats = getSettings().categories;
    const raw = await ask(c, `You classify IT help desk tickets. Reply with JSON only: {"category": one of ${JSON.stringify(cats)}, "priority": one of ${JSON.stringify([...PRIORITIES])}, "why": one short sentence}.`, scrub(ticketText(id, false)), true);
    let j: any = {}; try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { /* handled below */ }
    const category = cats.find((x) => x.toLowerCase() === String(j.category ?? "").toLowerCase()) ?? null;
    const priority = [...PRIORITIES].find((x) => x === String(j.priority ?? "").toLowerCase()) ?? null;
    if (!category && !priority) throw Object.assign(new Error("The model gave no usable suggestion"), { status: 502 });
    return { category, priority, why: String(j.why ?? "").slice(0, 200) };
  }));
}
