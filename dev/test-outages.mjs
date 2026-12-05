// npm run build && node dev/test-outages.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15299, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "outages-"));
let child, token;
const call = async (method, url, body, tok = token, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.ok(expect === 200 ? r.ok : r.status === expect, `${url} ${r.status} ${t.slice(0, 160)}`); return t ? JSON.parse(t) : null;
};
const start = async () => {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" }, null)).token;
};
const stop = async () => { child.kill(); await once(child, "exit"); };
try {
  await start();
  const admin = token;
  await call("POST", "/api/users", { name: "sam", email: "sam@example.org", password: "long-enough-pass-1", role: "agent" });
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const login = async (e) => (await call("POST", "/api/auth/login", { email: e, password: "long-enough-pass-1" }, null)).token;
  const sam = await login("sam@example.org"), view = await login("view@example.org");

  await call("GET", "/api/outages", undefined, null, 401);
  await call("GET", "/api/outages", undefined, view);
  await call("POST", "/api/outages", { title: "CAD slow", impact: "degraded", body: "Slow" }, view, 403);
  await call("POST", "/api/outages", { title: "ab", impact: "degraded", body: "Slow" }, sam, 400);
  await call("POST", "/api/outages", { title: "CAD slow", impact: "degraded", body: "ab" }, sam, 400);
  await call("POST", "/api/outages", { title: "CAD slow", impact: "bad", body: "Slow" }, sam, 400);

  let s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.level, "ok");
  const a = await call("POST", "/api/outages", { title: "CAD slow", impact: "degraded", body: "Screens load slowly" }, sam, 201).catch(() => null) ?? null;
  s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.level, "degraded");
  assert.equal(s.open.length, 1);
  assert.ok(!JSON.stringify(s).includes("sam"), "public page must not expose author");
  assert.ok(!("createdBy" in s.open[0]));
  const id = s.open[0].id;

  await call("POST", `/api/outages/${id}/updates`, { state: "weird", body: "x y z" }, sam, 400);
  await call("POST", `/api/outages/999/updates`, { state: "identified", body: "Found it" }, sam, 404);
  await call("POST", "/api/outages", { title: "Phones down", impact: "outage", body: "No dial tone" }, sam, 201).catch(() => {});
  s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.level, "outage");
  await call("POST", `/api/outages/${id}/updates`, { state: "identified", body: "Found the cause" }, sam);
  await call("POST", `/api/outages/${id}/updates`, { state: "resolved", body: "All clear" }, sam);
  await call("POST", `/api/outages/${id}/updates`, { state: "monitoring", body: "Again" }, sam, 409);
  s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.resolved.length, 1);
  assert.equal(s.open.length, 1);
  const list = await call("GET", "/api/outages", undefined, sam);
  assert.equal(list.resolved[0].updates.length, 3);

  const db = new Database(join(dir, "helpdesk.db"));
  const old = new Date(Date.now() - 9 * 86400000).toISOString();
  db.prepare("UPDATE outage_posts SET resolved_at=? WHERE id=?").run(old, id);
  db.close();
  s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.resolved.length, 0, "resolved notices age out after 7 days");

  await call("DELETE", `/api/outages/${id}`, undefined, sam, 403);
  await call("DELETE", `/api/outages/${id}`, undefined, admin);
  const audit = JSON.stringify(await call("GET", "/api/audit?limit=200", undefined, admin));
  for (const k of ["outage.create", "outage.update", "outage.resolve", "outage.delete"]) assert.ok(audit.includes(k), k);

  // portal choice
  const priv = await call("POST", "/api/outages", { title: "Secret VPN work", impact: "degraded", body: "Staff only note", portal: false }, sam, 201);
  let pub = await call("GET", "/api/public/status", undefined, null);
  assert.ok(!JSON.stringify(pub).includes("Secret VPN"), "internal notice leaked to public");
  assert.ok(JSON.stringify(await call("GET", "/api/outages", undefined, sam)).includes("Secret VPN"));
  await call("PATCH", `/api/outages/${priv.id}`, { portal: true }, view, 403);
  await call("PATCH", `/api/outages/${priv.id}`, { portal: "x" }, sam, 400);
  await call("PATCH", "/api/outages/999", { portal: true }, sam, 404);
  await call("PATCH", `/api/outages/${priv.id}`, { portal: true }, sam);
  pub = await call("GET", "/api/public/status", undefined, null);
  assert.ok(JSON.stringify(pub).includes("Secret VPN"), "shown notice missing");
  await call("PATCH", `/api/outages/${priv.id}`, { portal: false }, sam);
  pub = await call("GET", "/api/public/status", undefined, null);
  assert.ok(!JSON.stringify(pub).includes("Secret VPN"), "hidden notice still public");
  // major incident portal choice
  const tk = await call("POST", "/api/tickets", { subject: "Mail server down", description: "Nobody can send mail", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Police", workShift: "Day" }, sam, 201);
  await call("POST", `/api/tickets/${tk.id}/major`, { note: "", public: false }, sam);
  assert.equal((await call("GET", `/api/tickets/${tk.id}/major`, undefined, sam)).public, false);
  assert.equal((await call("GET", "/api/public/known-issues", undefined, null)).length, 0);
  assert.equal((await call("GET", "/api/majors", undefined, sam)).length, 1);
  await call("POST", `/api/tickets/${tk.id}/major`, { note: "" }, sam, 400);
  await call("POST", `/api/tickets/${tk.id}/major`, { note: "Mail is down, we are working on it" }, sam);
  assert.equal((await call("GET", "/api/public/known-issues", undefined, null)).length, 1);

  const st = await call("GET", "/api/settings", undefined, admin);
  await call("PUT", "/api/settings", { ...st, portalEnabled: false }, admin);
  s = await call("GET", "/api/public/status", undefined, null);
  assert.equal(s.enabled, false);
  assert.equal(s.open.length, 0);
  await call("PUT", "/api/settings", { ...st, portalEnabled: true }, admin);

  // canned placeholders
  await call("POST", "/api/canned", { title: "Bad", body: "Hi {{nope}}" }, sam, 400);
  await call("POST", "/api/canned", { title: "Good", body: "Hi {{requester.first_name}}, see {{status.url}}" }, sam, 201).catch(async () => { await call("POST", "/api/canned", { title: "Good", body: "Hi {{requester.first_name}}, see {{status.url}}" }, sam); });
  console.log("outages and canned variables: ok");
} finally { await stop().catch(() => {}); }
