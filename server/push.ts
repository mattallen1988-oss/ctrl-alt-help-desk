// Web push alerts for the installable app. Keys are generated once and kept in the database.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import webpush from "web-push";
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

export type PushPayload = { title: string; body: string; url?: string; tag?: string };
/** Sends to every device a user registered. Never throws. Dead subscriptions are removed. */
export function pushTo(userId: number, payload: PushPayload) {
  try {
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
  app.get("/api/push/status", agent, (req, res) => res.json({ devices: (sqlite.prepare("SELECT COUNT(*) n FROM push_subs WHERE user_id=?").get(req.user!.id) as { n: number }).n }));
}
