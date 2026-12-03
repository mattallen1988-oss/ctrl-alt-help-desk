// npm run build && node dev/test-secrets.mjs
// Covers secrets at rest: encrypted settings, hashed API key and session tokens, sealed two-step seeds,
// migration of plain-text data from older versions, and the key travelling inside backups.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15300, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "secrets-"));
const sha = (t) => createHash("sha256").update(t).digest("hex");
let child, token;
const env = (d) => ({ ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: d, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org" });
async function start(d = dir) {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: env(d) });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
}
async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const e = once(child, "exit"); child.kill(); await e; } }
async function call(method, url, body, tok = token, headers = {}) {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
}
const login = async () => (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" }, null)).body.token;
const dbRows = (d, sql) => { const db = new Database(join(d, "helpdesk.db"), { readonly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };

try {
  await start();
  token = await login();

  // sessions are stored hashed and still work
  let rows = dbRows(dir, "SELECT token FROM sessions");
  assert.ok(rows.length >= 1 && rows.every((r) => /^[a-f0-9]{64}$/.test(r.token)) && !rows.some((r) => r.token === token), "session tokens hashed");
  assert.equal((await call("GET", "/api/settings")).status, 200, "hashed session works");

  // settings secrets are encrypted, and still usable
  let r = await call("PUT", "/api/settings", { snipeitToken: "snipe-token-123", teamsOutgoingSecret: "c2VjcmV0", teamsWebhookUrl: "https://example.webhook.office.com/hook/abc" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call("PUT", "/api/settings/team-channels", { channels: { "Help Desk": "https://example.webhook.office.com/hook/team" } });
  const key = (await call("POST", "/api/settings/api-key")).body.apiKey;
  rows = dbRows(dir, "SELECT key,value FROM settings WHERE key IN ('snipeitToken','teamsOutgoingSecret','teamsWebhookUrl','teamChannels','apiKey')");
  const dump = JSON.stringify(rows);
  for (const plain of ["snipe-token-123", "c2VjcmV0", "hook/abc", "hook/team", key]) assert.equal(dump.includes(plain), false, `${plain} must not be stored in plain text`);
  assert.ok(rows.find((x) => x.key === "snipeitToken").value.includes("v1:"), "encrypted");
  assert.match(JSON.parse(rows.find((x) => x.key === "apiKey").value), /^sha256:[a-f0-9]{64}$/);
  const s = (await call("GET", "/api/settings")).body;
  assert.equal(s.snipeitTokenSet, true); assert.equal(s.teamsWebhookUrlSet, true); assert.equal(s.apiKeySet, true); assert.equal(s.secretsUnreadable, false);
  // the API key still works, a wrong one does not
  assert.equal((await call("GET", "/api/v1/tickets/1", null, null, { "X-API-Key": key })).status !== 401, true, "good key accepted");
  assert.equal((await call("GET", "/api/v1/tickets/1", null, null, { "X-API-Key": key + "x" })).status, 401);
  assert.equal((await call("GET", "/api/v1/tickets/1", null, null, {})).status, 401);

  // two-step seed is stored sealed
  const setup = (await call("POST", "/api/account/mfa/setup", {})).body;
  rows = dbRows(dir, "SELECT secret FROM user_mfa");
  assert.ok(rows[0].secret.startsWith("v1:") && !rows[0].secret.includes(setup.secret), "mfa seed sealed");

  // the backup download carries the key
  const bk = await fetch(base + "/api/backup", { headers: { Authorization: "Bearer " + token } });
  const bkFile = join(dir, "dl.tar.gz"); await writeFile(bkFile, Buffer.from(await bk.arrayBuffer()));
  const listing = spawnSync("tar", ["-tzf", bkFile], { encoding: "utf8" }).stdout;
  assert.match(listing, /mail\.key/); assert.match(listing, /helpdesk\.db/);

  // restart: everything survives
  await stop(); await start();
  assert.equal((await call("GET", "/api/settings")).body.snipeitTokenSet, true, "secrets readable after restart");
  assert.equal((await call("GET", "/api/v1/tickets/1", null, null, { "X-API-Key": key })).status !== 401, true);

  // migration: plain-text data from an older version is protected on the next start
  await stop();
  const old = await mkdtemp(join(tmpdir(), "secrets-old-"));
  await start(old); const t0 = await login(); await stop();
  const db = new Database(join(old, "helpdesk.db"));
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('snipeitToken',?),('apiKey',?),('teamsWebhookUrl',?)").run(JSON.stringify("legacy-snipe"), JSON.stringify("hd_legacykey"), JSON.stringify("https://legacy.example/hook"));
  db.prepare("UPDATE sessions SET token=? WHERE token=?").run("plain-session-token-" + "x".repeat(20), sha(t0));
  db.prepare("INSERT OR REPLACE INTO user_mfa(user_id,secret,enabled,created,last_step) VALUES(1,'JBSWY3DPEHPK3PXP',0,'2026-01-01',0)").run();
  db.close();
  await start(old);
  const leftovers = JSON.stringify(dbRows(old, "SELECT key,value FROM settings WHERE key IN ('snipeitToken','apiKey','teamsWebhookUrl')")) + JSON.stringify(dbRows(old, "SELECT token FROM sessions")) + JSON.stringify(dbRows(old, "SELECT secret FROM user_mfa"));
  for (const plain of ["legacy-snipe", "hd_legacykey", "legacy.example", "plain-session-token", "JBSWY3DPEHPK3PXP"]) assert.equal(leftovers.includes(plain), false, `${plain} migrated`);
  assert.equal((await call("GET", "/api/settings", null, "plain-session-token-" + "x".repeat(20))).status, 200, "old session still signed in");
  assert.equal((await call("GET", "/api/v1/tickets/1", null, null, { "X-API-Key": "hd_legacykey" })).status !== 401, true, "old API key still works");
  assert.equal((await call("GET", "/api/settings", null, "plain-session-token-" + "x".repeat(20))).body.snipeitTokenSet, true);
  await stop();

  // a restore without the key shows a clear warning instead of failing
  await rmKey(old);
  await start(old);
  const t1 = await login();
  const warn = (await call("GET", "/api/settings", null, t1)).body;
  assert.equal(warn.secretsUnreadable, true, "unreadable secrets are flagged");
  assert.equal(warn.snipeitTokenSet, false);
  console.log("secrets tests passed");
} finally { await stop(); }

async function rmKey(d) {
  const { rm, writeFile: w } = await import("node:fs/promises");
  await rm(join(d, "mail.key")); await w(join(d, "mail.key"), "a-different-key-entirely");
}
