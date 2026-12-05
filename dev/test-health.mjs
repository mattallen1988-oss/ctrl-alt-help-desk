// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15298, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "health-"));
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
import { mkdirSync, writeFileSync } from "node:fs";
const get = async (tok, headers = {}, expect = 200) => { const r = await fetch(base + "/api/system/health", { headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), ...headers } }); assert.equal(r.status, expect, await r.clone().text()); return expect === 200 ? r.json() : null; };
const by = (h, k) => h.checks.find((c) => c.key === k);
try {
  await start();
  const admin = token;
  await call("POST", "/api/users", { name: "sam", email: "sam@example.org", password: "long-enough-pass-1", role: "agent" });
  const samT = (await call("POST", "/api/auth/login", { email: "sam@example.org", password: "long-enough-pass-1" }, null)).token;
  await get(null, {}, 401); await get(samT, {}, 403);

  let h = await get(admin);
  assert.equal(by(h, "db").status, "ok"); assert.equal(by(h, "disk").status, "ok");
  assert.equal(by(h, "backup").status, "warn", "no backup report yet");
  assert.equal(by(h, "snipe").status, "info"); assert.equal(by(h, "intake").status, "info");
  assert.equal(h.status, "warn"); assert.ok(h.checks.length >= 10);

  const st = join(dir, "backup-status"); mkdirSync(st, { recursive: true });
  const ago = (hrs) => new Date(Date.now() - hrs * 3600000).toISOString();
  writeFileSync(join(st, "last-backup.json"), JSON.stringify({ ok: true, time: ago(3), file: "x.gpg", bytes: 2097152, tickets: 12, offsite: "s3:bucket" }));
  h = await get(admin); assert.equal(by(h, "backup").status, "ok"); assert.match(by(h, "backup").detail, /12 tickets/);
  assert.equal(by(h, "restore").status, "warn", "backup exists but no restore test");
  writeFileSync(join(st, "last-restore-test.json"), JSON.stringify({ ok: true, time: ago(40), tickets: 12 }));
  h = await get(admin); assert.equal(by(h, "restore").status, "ok");
  writeFileSync(join(st, "last-backup.json"), JSON.stringify({ ok: true, time: ago(50), tickets: 12 }));
  h = await get(admin); assert.equal(by(h, "backup").status, "fail", "stale backup"); assert.equal(h.status, "fail");
  writeFileSync(join(st, "last-backup.json"), JSON.stringify({ ok: false, time: ago(1), message: "rclone could not connect" }));
  h = await get(admin); assert.match(by(h, "backup").detail, /rclone could not connect/);
  writeFileSync(join(st, "last-restore-test.json"), JSON.stringify({ ok: false, time: ago(1), message: "wrong passphrase" }));
  h = await get(admin); assert.equal(by(h, "restore").status, "fail");

  // the stale public URL mistake: saved as http while the page is served over https
  await call("PUT", "/api/settings", { publicUrl: "http://44.199.49.200" });
  h = await get(admin, { "X-Forwarded-Proto": "https" });
  assert.equal(by(h, "url").status, "fail"); assert.match(by(h, "url").fix, /Public URL/);
  h = await get(admin); assert.notEqual(by(h, "url").status, "fail", "plain http everywhere is not flagged as a mismatch");
  console.log("health tests passed");
} finally { if (child) child.kill(); }
