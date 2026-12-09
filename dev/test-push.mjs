// npm run build && node dev/test-push.mjs
// Alert settings: defaults, saving, validation, and which events actually try to send a push.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createECDH, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15311, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "push-"));
let child, log = "";
const call = async (method, url, body, tok, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.ok(expect === 200 ? r.ok : r.status === expect, `${method} ${url} ${r.status} ${t.slice(0, 160)}`); return t ? JSON.parse(t) : null;
};
// Each attempted send to the unreachable fake device logs one "[push]" line
const sends = () => (log.match(/\[push\]/g) ?? []).length;
const settle = async () => { await delay(900); return sends(); };
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d.toString(); });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const login = async (e, p) => (await call("POST", "/api/auth/login", { email: e, password: p })).token;
  const admin = await login("admin@example.org", "isolated-password");
  const sam = (await call("POST", "/api/users", { name: "sam", email: "sam@example.org", password: "long-enough-pass-1", role: "agent" }, admin, 201));
  const samTok = await login("sam@example.org", "long-enough-pass-1");

  await call("GET", "/api/push/prefs", undefined, null, 401);
  let prefs = await call("GET", "/api/push/prefs", undefined, samTok);
  assert.equal(prefs.length, 10);
  assert.equal(prefs.find((p) => p.key === "assigned").enabled, true);
  assert.equal(prefs.find((p) => p.key === "unassigned").enabled, false);
  await call("PUT", "/api/push/prefs", { event: "nope", enabled: true }, samTok, 400);
  await call("PUT", "/api/push/prefs", { event: "sla", enabled: "yes" }, samTok, 400);
  await call("PUT", "/api/push/prefs", { event: "sla", enabled: false }, samTok);
  assert.equal((await call("GET", "/api/push/prefs", undefined, samTok)).find((p) => p.key === "sla").enabled, false);
  assert.equal((await call("GET", "/api/push/prefs", undefined, admin)).find((p) => p.key === "sla").enabled, true, "settings are per person");
  await call("PUT", "/api/push/prefs", { event: "sla", enabled: true }, samTok);

  // A fake device for sam that can never be reached, so each attempt shows up as a log line
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  await call("POST", "/api/push/subscribe", { endpoint: "https://127.0.0.1:9/fake", keys: { p256dh: ecdh.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") } }, samTok, 201);

  const ticket = (extra = {}) => call("POST", "/api/tickets", { subject: "Printer jam", description: "Paper stuck", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Police", workShift: "Day", ...extra }, admin, 201);
  let n = await settle();
  const t1 = await ticket({ assigneeId: sam.id });
  assert.equal(await settle(), n + 1, "assigned alert should be sent");
  n = sends();

  await call("PUT", "/api/push/prefs", { event: "assigned", enabled: false }, samTok);
  await ticket({ assigneeId: sam.id });
  assert.equal(await settle(), n, "assigned alert is off, nothing sent");

  // Requester reply goes to the assignee
  const key = new Database(join(dir, Array.from(["helpdesk.db"])[0]), { readonly: true }).prepare("SELECT access_key k FROM tickets WHERE id=?").get(t1.id).k;
  await call("POST", `/api/portal/tickets/${t1.id}/${key}/reply`, { body: "Still jammed" }, null, 201);
  assert.equal(await settle(), n + 1, "requester reply alert should be sent");
  n = sends();
  await call("PUT", "/api/push/prefs", { event: "requester_reply", enabled: false }, samTok);
  await call("POST", `/api/portal/tickets/${t1.id}/${key}/reply`, { body: "Hello again" }, null, 201);
  assert.equal(await settle(), n, "reply alert is off");

  // Unassigned arrivals are off by default and can be turned on
  await ticket();
  assert.equal(await settle(), n, "unassigned alert is off by default");
  await call("PUT", "/api/push/prefs", { event: "unassigned", enabled: true }, samTok);
  await ticket();
  assert.ok((await settle()) >= n + 1, "unassigned alert should be sent once enabled");
  console.log("push alert settings: ok");
} finally { child?.kill(); await once(child, "exit").catch(() => {}); }
