import { isLocked, canSeeUser, LOCKED_TEXT } from "./visibility";
import { wakeTicket } from "./snooze";
// Web push alerts for the installable app. Keys are generated once and kept in the database.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import * as webpush from "web-push";
import { sqlite, now } from "./storage";

sqlite.exec("CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT NOT NULL)");

function keys() {
  const row = sqlite.prepare("SELECT v FROM auto_config WHERE k='vapid'").get() as { v: string } | undefined;
  if (row) return JSON.parse(row.v) as { publicKey: string; privateKey: string };
  const k = webpush.generateVAPIDKeys();
  sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('vapid',?)").run(JSON.stringify(k));
  return k;
}
let ready = false;
function init() {
  if (ready) return;
  const k = keys();
  const pub = process.env.PUBLIC_URL || "";
  webpush.setVapidDetails(pub.startsWith("https://") ? pub : `mailto:${process.env.ADMIN_EMAIL || "admin@example.org"}`, k.publicKey, k.privateKey);
  ready = true;
}

sqlite.exec("CREATE TABLE IF NOT EXISTS push_prefs (user_id INTEGER NOT NULL, event TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY (user_id, event))");

/** Alert kinds a person can switch on or off. Quiet ones that would be noisy for everyone start off. */
export const PUSH_EVENTS = [
  { key: "assigned", label: "Ticket assigned to me", help: "A new or reassigned ticket lands on you.", on: true },
  { key: "oncall", label: "On-call pages", help: "You are paged, or you are the backup after no response.", on: true },
  { key: "approval", label: "Approvals waiting on me", help: "A purchase or permission request needs your decision.", on: true },
  { key: "handoff", label: "On-call handoff notes", help: "The person going off shift left a note for you.", on: true },
  { key: "requester_reply", label: "Requester replied", help: "A requester answers on a ticket assigned to you.", on: true },
  { key: "watching", label: "Tickets I am watching", help: "Replies, notes, assignment and resolution on tickets you watch.", on: true },
  { key: "snooze_end", label: "Snoozed tickets coming back", help: "A ticket you snoozed or own wakes up, by date or because the requester replied.", on: true },
  { key: "sla", label: "SLA warnings and breaches", help: "A ticket assigned to you is close to or past its target.", on: true },
  { key: "unassigned", label: "New unassigned tickets", help: "A ticket arrives with nobody assigned. Can be busy, so it starts off.", on: false },
] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number]["key"];
const defaultOn = (e: PushEvent) => PUSH_EVENTS.find((x) => x.key === e)!.on;
function wants(userId: number, e: PushEvent) {
  const r = sqlite.prepare("SELECT enabled FROM push_prefs WHERE user_id=? AND event=?").get(userId, e) as { enabled: number } | undefined;
  return r ? r.enabled === 1 : defaultOn(e);
}

export type PushPayload = { title: string; body: string; url?: string; tag?: string };
/** Sends to every device a user registered. Never throws. Dead subscriptions are removed. */
export function pushTo(userId: number, payload: PushPayload, event: PushEvent) {
  try {
    if (!wants(userId, event)) return;
    init();
    const subs = sqlite.prepare("SELECT * FROM push_subs WHERE user_id=?").all(userId) as { endpoint: string; p256dh: string; auth: string }[];
    for (const s of subs) {
      webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 }).catch((e: { statusCode?: number }) => {
        if (e.statusCode === 404 || e.statusCode === 410) sqlite.prepare("DELETE FROM push_subs WHERE endpoint=?").run(s.endpoint);
        else console.warn("[push]", e.statusCode ?? "failed");
      });
    }
  } catch (e) { console.warn("[push]", (e as Error).message); }
}

/** Alerts driven by ticket events: requester replies, SLA problems and unassigned arrivals. Never throws. */
const WATCH_LABELS: Record<string, string> = { reply: "Requester replied", assigned: "Assigned", resolved: "Resolved", reopened: "Reopened", sla_breach: "SLA missed", major: "Major incident", note: "New internal note", agent_reply: "Technician replied" };
/** Alerts people watching a ticket. Skips the person who did it and the assignee, who already get their own alerts. */
export function pushToWatchers(t: { id: number; subject: string }, event: string, snippet?: string, actorName?: string) {
  try {
    const label = WATCH_LABELS[event];
    if (!label) return;
    const assignee = (sqlite.prepare("SELECT assignee_id a FROM tickets WHERE id=?").get(t.id) as { a: number | null } | undefined)?.a ?? -1;
    const rows = sqlite.prepare("SELECT w.user_id id, u.name FROM ticket_watchers w JOIN users u ON u.id=w.user_id WHERE w.ticket_id=? AND u.active=1").all(t.id) as { id: number; name: string }[];
    for (const w of rows) {
      if (w.id === assignee && (event === "reply" || event === "sla_breach")) continue;
      if (actorName && w.name === actorName) continue;
      pushTo(w.id, { title: `${label} on #${t.id}`, body: (isLocked(t.id) ? LOCKED_TEXT : snippet || t.subject).slice(0, 120), url: `./#/tickets/${t.id}`, tag: `watch-${t.id}` }, "watching");
    }
  } catch (e) { console.warn("[push]", (e as Error).message); }
}

export function pushTicketEvent(t: { id: number; subject: string }, event: string, snippet?: string, actorName?: string) {
  try {
    pushToWatchers(t, event, snippet, actorName);
    if (event === "reply" || event === "reopened") wakeTicket(t.id, "The requester replied");
    const row = sqlite.prepare("SELECT assignee_id a FROM tickets WHERE id=?").get(t.id) as { a: number | null } | undefined;
    const url = `./#/tickets/${t.id}`;
    if (event === "reply" && row?.a) pushTo(row.a, { title: `Reply on #${t.id}`, body: (isLocked(t.id) ? LOCKED_TEXT : snippet || t.subject).slice(0, 120), url, tag: `reply-${t.id}` }, "requester_reply");
    else if ((event === "sla_warning" || event === "sla_breach") && row?.a) pushTo(row.a, { title: event === "sla_breach" ? `SLA missed on #${t.id}` : `SLA warning on #${t.id}`, body: isLocked(t.id) ? LOCKED_TEXT : t.subject, url, tag: `sla-${t.id}` }, "sla");
    else if ((event === "created" || event === "email_created") && row && !row.a) {
      for (const u of sqlite.prepare("SELECT id FROM users WHERE active=1 AND role IN ('agent','admin')").all() as { id: number }[])
        if (canSeeUser(u.id, t.id)) pushTo(u.id, { title: `Unassigned ticket #${t.id}`, body: isLocked(t.id) ? LOCKED_TEXT : t.subject, url, tag: `new-${t.id}` }, "unassigned");
    }
  } catch (e) { console.warn("[push]", (e as Error).message); }
}

export function registerPush(app: Express, agent: RequestHandler) {
  app.get("/api/push/key", agent, (_req, res) => { init(); res.json({ publicKey: keys().publicKey }); });
  app.post("/api/push/subscribe", agent, (req, res) => {
    const b = z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().min(10).max(300), auth: z.string().min(5).max(100) }) }).safeParse(req.body);
    if (!b.success || !b.data.endpoint.startsWith("https://")) return res.status(400).json({ message: "A valid push subscription is required" });
    const n = (sqlite.prepare("SELECT COUNT(*) n FROM push_subs WHERE user_id=?").get(req.user!.id) as { n: number }).n;
    if (n >= 10) sqlite.prepare("DELETE FROM push_subs WHERE endpoint IN (SELECT endpoint FROM push_subs WHERE user_id=? ORDER BY created LIMIT 1)").run(req.user!.id);
    sqlite.prepare("INSERT INTO push_subs(endpoint,user_id,p256dh,auth,created) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth").run(b.data.endpoint, req.user!.id, b.data.keys.p256dh, b.data.keys.auth, now());
    res.status(201).json({ ok: true });
  });
  app.delete("/api/push/subscribe", agent, (req, res) => {
    const b = z.object({ endpoint: z.string().max(2000) }).safeParse(req.body);
    if (b.success) sqlite.prepare("DELETE FROM push_subs WHERE endpoint=? AND user_id=?").run(b.data.endpoint, req.user!.id);
    res.json({ ok: true });
  });
  app.get("/api/push/prefs", agent, (req, res) => res.json(PUSH_EVENTS.map((e) => ({ key: e.key, label: e.label, help: e.help, enabled: wants(req.user!.id, e.key) }))));
  app.put("/api/push/prefs", agent, (req, res) => {
    const b = z.object({ event: z.enum(PUSH_EVENTS.map((e) => e.key) as [PushEvent, ...PushEvent[]]), enabled: z.boolean() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Unknown alert type" });
    sqlite.prepare("INSERT INTO push_prefs(user_id,event,enabled) VALUES(?,?,?) ON CONFLICT(user_id,event) DO UPDATE SET enabled=excluded.enabled").run(req.user!.id, b.data.event, b.data.enabled ? 1 : 0);
    res.json({ ok: true });
  });
  app.get("/api/push/status", agent, (req, res) => res.json({ devices: (sqlite.prepare("SELECT COUNT(*) n FROM push_subs WHERE user_id=?").get(req.user!.id) as { n: number }).n }));
}
