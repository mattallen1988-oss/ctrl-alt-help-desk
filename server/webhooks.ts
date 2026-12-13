// Outgoing webhooks: the help desk calls a web address you choose when a ticket is created, changes status,
// is assigned, changes priority or gets a reply or note. Each call is signed so the receiver can check it.
// Payloads are small on purpose: no description, no requester email or phone. Tickets flagged CJIS (and tickets
// of restricted teams while visibility is on) never leave the help desk.
import type { Express, RequestHandler } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, now, ticketStore, userStore, getSettings } from "./storage";
import { audit } from "./audit";
import { seal, unseal } from "./secrets";
import { onEvent, type TicketEvent } from "./events";
import { getTags } from "./tags";
import { isLocked, teamRestricted } from "./visibility";

export const WEBHOOK_EVENTS = ["ticket.created", "ticket.status_changed", "ticket.assigned", "ticket.priority_changed", "ticket.commented"] as const;
const MAX_HOOKS = 10;
// Attempt 1 now, 2 after 30 seconds, 3 after 5 minutes. WEBHOOK_BACKOFF_MS (comma list) shortens this for tests.
const BACKOFF_MS = process.env.WEBHOOK_BACKOFF_MS ? process.env.WEBHOOK_BACKOFF_MS.split(",").map(Number) : [0, 30_000, 300_000];
const TIMEOUT_MS = 10_000;

type Row = { id: number; name: string; url: string; secret: string; events: string; active: number; created: string };
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

function checkUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw fail("url: Enter a full web address such as https://example.org/hook"); }
  if (!/^https?:$/.test(u.protocol)) throw fail("url: Use http or https");
  if (u.username || u.password) throw fail("url: Do not put a username or password in the address. Use the signing secret instead.");
  if (/^169\.254\./.test(u.hostname) || u.hostname === "metadata.google.internal") throw fail("url: That address is not allowed");
  return u.toString();
}
const newSecret = () => "whsec_" + crypto.randomBytes(24).toString("base64url");
export const sign = (secret: string, ts: string, body: string) => "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

/** Whether a ticket may leave the help desk in a webhook. */
function shareable(ticketId: number): boolean {
  if (sqlite.prepare("SELECT 1 FROM cjis_flags WHERE ticket_id=?").get(ticketId)) return false;
  const t = ticketStore.raw(ticketId);
  if (!t) return false;
  if (isLocked(ticketId)) return false;
  if (t.team && teamRestricted(t.team)) return false;
  return true;
}

function ticketPayload(ticketId: number) {
  const t = ticketStore.get(ticketId);
  if (!t) return null;
  const base = getSettings().publicUrl.replace(/\/+$/, "");
  return { id: t.id, subject: t.subject, status: t.status, priority: t.priority, type: t.type, category: t.category, team: t.team || null, assignee: t.assigneeName ?? null, tags: getTags(t.id), url: base ? `${base}/#/tickets/${t.id}` : null };
}

async function post(hook: Row, event: string, ticketId: number | null, body: string, attempt: number) {
  const secret = unseal(hook.secret) ?? "";
  const ts = String(Math.floor(Date.now() / 1000));
  const deliveryId = crypto.randomUUID();
  const started = Date.now();
  let status: number | null = null, error = "";
  try {
    const r = await fetch(hook.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "content-type": "application/json", "user-agent": "CtrlAltHelpDesk-Webhook/1", "x-helpdesk-event": event, "x-helpdesk-delivery": deliveryId, "x-helpdesk-timestamp": ts, "x-helpdesk-signature": sign(secret, ts, body) },
      body,
    });
    status = r.status;
    if (!(r.status >= 200 && r.status < 300)) error = r.status >= 300 && r.status < 400 ? "Redirects are not followed" : `The receiver answered ${r.status}`;
  } catch (e) {
    error = (e as Error).name === "TimeoutError" ? "No answer within 10 seconds" : String((e as Error).cause ? ((e as Error).cause as Error).message : (e as Error).message).slice(0, 200);
  }
  const ms = Date.now() - started, ok = !error;
  sqlite.prepare("INSERT INTO webhook_deliveries(webhook_id,event,ticket_id,attempt,http_status,ok,error,ms,created) VALUES(?,?,?,?,?,?,?,?,?)").run(hook.id, event, ticketId, attempt, status, ok ? 1 : 0, error, ms, now());
  sqlite.prepare("DELETE FROM webhook_deliveries WHERE webhook_id=? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id=? ORDER BY id DESC LIMIT 200)").run(hook.id, hook.id);
  return { ok, status, error, ms };
}

/** Send with up to three tries. Retries use timers and are lost if the server restarts. */
function deliver(hook: Row, event: string, ticketId: number | null, body: string, attempt = 1) {
  const run = async () => {
    const r = await post(hook, event, ticketId, body, attempt);
    if (!r.ok && attempt < BACKOFF_MS.length) {
      const fresh = sqlite.prepare("SELECT * FROM webhooks WHERE id=? AND active=1").get(hook.id) as Row | undefined;
      if (fresh) setTimeout(() => deliver(fresh, event, ticketId, body, attempt + 1), BACKOFF_MS[attempt]).unref();
    }
  };
  void run();
}

onEvent((type: TicketEvent, d) => {
  const hooks = (sqlite.prepare("SELECT * FROM webhooks WHERE active=1").all() as Row[]).filter((h) => (JSON.parse(h.events) as string[]).includes(type));
  if (!hooks.length) return;
  // Wait a moment so the ticket's other changes (assignment, tags) are saved before the payload is built
  setTimeout(() => {
    try {
      if (!shareable(d.ticketId)) return;
      const ticket = ticketPayload(d.ticketId);
      if (!ticket) return;
      const change = type === "ticket.assigned"
        ? { from: d.from ? userStore.get(Number(d.from))?.name ?? null : null, to: d.to ? userStore.get(Number(d.to))?.name ?? null : null }
        : type === "ticket.status_changed" || type === "ticket.priority_changed" ? { from: d.from ?? null, to: d.to ?? null } : undefined;
      const comment = type === "ticket.commented" ? { kind: d.kind === "note" ? "note" : "reply", author: d.author ?? "" } : undefined;
      const body = JSON.stringify({ event: type, createdAt: new Date().toISOString(), ticket, ...(change ? { change } : {}), ...(comment ? { comment } : {}) });
      for (const h of hooks) deliver(h, type, d.ticketId, body);
    } catch (e) { console.warn("[webhooks]", (e as Error).message); }
  }, 250).unref();
});

const view = (h: Row) => {
  const last = sqlite.prepare("SELECT ok, http_status, error, created FROM webhook_deliveries WHERE webhook_id=? ORDER BY id DESC LIMIT 1").get(h.id) as { ok: number; http_status: number | null; error: string; created: string } | undefined;
  return { id: h.id, name: h.name, url: h.url, events: JSON.parse(h.events) as string[], active: !!h.active, created: h.created, last: last ? { ok: !!last.ok, status: last.http_status, error: last.error, at: last.created } : null };
};
const input = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().min(8).max(500),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, "Choose at least one event"),
});

export function registerWebhooks(app: Express, admin: RequestHandler) {
  app.get("/api/settings/webhooks", admin, (_req, res) => {
    const hooks = (sqlite.prepare("SELECT * FROM webhooks ORDER BY id").all() as Row[]).map(view);
    const deliveries = sqlite.prepare("SELECT d.id, d.webhook_id webhookId, w.name webhookName, d.event, d.ticket_id ticketId, d.attempt, d.http_status status, d.ok, d.error, d.ms, d.created FROM webhook_deliveries d LEFT JOIN webhooks w ON w.id=d.webhook_id ORDER BY d.id DESC LIMIT 50").all();
    res.json({ hooks, events: WEBHOOK_EVENTS, max: MAX_HOOKS, deliveries });
  });

  app.post("/api/settings/webhooks", admin, (req, res, next) => {
    try {
      const b = input.safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the webhook details." });
      if ((sqlite.prepare("SELECT COUNT(*) n FROM webhooks").get() as { n: number }).n >= MAX_HOOKS) throw fail(`You can have up to ${MAX_HOOKS} webhooks.`, 409);
      const url = checkUrl(b.data.url);
      const secret = newSecret();
      const id = sqlite.prepare("INSERT INTO webhooks(name,url,secret,events,active,created) VALUES(?,?,?,?,1,?)").run(b.data.name, url, seal(secret), JSON.stringify(b.data.events), now()).lastInsertRowid;
      audit(req.user, "webhook.create", `${b.data.name} ${new URL(url).host}`, req.ip);
      res.status(201).json({ hook: view(sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(id) as Row), secret });
    } catch (e) { next(e); }
  });

  app.put("/api/settings/webhooks/:id", admin, (req, res, next) => {
    try {
      const cur = sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(Number(req.params.id)) as Row | undefined;
      if (!cur) return res.status(404).json({ message: "Webhook not found" });
      const b = input.partial().extend({ active: z.boolean().optional() }).safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the webhook details." });
      const url = b.data.url ? checkUrl(b.data.url) : cur.url;
      sqlite.prepare("UPDATE webhooks SET name=?, url=?, events=?, active=? WHERE id=?").run(b.data.name ?? cur.name, url, JSON.stringify(b.data.events ?? JSON.parse(cur.events)), (b.data.active ?? !!cur.active) ? 1 : 0, cur.id);
      audit(req.user, "webhook.update", cur.name, req.ip);
      res.json(view(sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(cur.id) as Row));
    } catch (e) { next(e); }
  });

  app.post("/api/settings/webhooks/:id/rotate", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur) return res.status(404).json({ message: "Webhook not found" });
    const secret = newSecret();
    sqlite.prepare("UPDATE webhooks SET secret=? WHERE id=?").run(seal(secret), cur.id);
    audit(req.user, "webhook.rotate", cur.name, req.ip);
    res.json({ secret });
  });

  // Sends one test message right away and reports what happened
  app.post("/api/settings/webhooks/:id/test", admin, async (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur) return res.status(404).json({ message: "Webhook not found" });
    const body = JSON.stringify({ event: "webhook.test", createdAt: new Date().toISOString(), message: "This is a test from your help desk. No ticket data is included." });
    res.json(await post(cur, "webhook.test", null, body, 1));
  });

  app.delete("/api/settings/webhooks/:id", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM webhooks WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!cur) return res.status(404).json({ message: "Webhook not found" });
    sqlite.prepare("DELETE FROM webhook_deliveries WHERE webhook_id=?").run(cur.id);
    sqlite.prepare("DELETE FROM webhooks WHERE id=?").run(cur.id);
    audit(req.user, "webhook.delete", cur.name, req.ip);
    res.json({ ok: true });
  });
}
