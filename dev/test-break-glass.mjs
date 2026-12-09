// npm run build && node dev/test-break-glass.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15324, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "bg-"));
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
const iso = (d) => new Date(Date.now() - d * 86400000).toISOString();
try {
  await start();
  const admin = token;
  const mk = (n, role) => call("POST", "/api/users", { name: n, email: n + "@example.org", password: "long-enough-pass-1", role });
  const bg = await mk("glass", "admin"), boss = await mk("boss", "admin"), sam = await mk("sam", "agent");
  const login = async (n) => (await call("POST", "/api/auth/login", { email: n + "@example.org", password: "long-enough-pass-1" }, null)).token;
  const get = (tok = admin) => call("GET", "/api/break-glass?days=90", undefined, tok);

  // admin only
  const samT = await login("sam");
  await call("GET", "/api/break-glass", undefined, samT, 403);
  await call("POST", "/api/break-glass/accounts", { userId: bg.id }, samT, 403);

  // empty report, candidates are admins
  let r = await get(); assert.equal(r.accounts.length, 0); assert.ok(r.candidates.some((c) => c.id === bg.id)); assert.ok(!r.candidates.some((c) => c.id === sam.id));

  // validation
  await call("POST", "/api/break-glass/accounts", { userId: sam.id }, admin, 400);
  await call("POST", "/api/break-glass/accounts", { userId: 9999 }, admin, 400);
  await call("POST", "/api/break-glass/accounts", {}, admin, 400);
  await call("POST", "/api/break-glass/accounts", { userId: bg.id }, admin, 201);
  await call("POST", "/api/break-glass/accounts", { userId: bg.id }, admin, 409);
  r = await get(); assert.equal(r.accounts.length, 1);
  assert.ok(r.accounts[0].warnings.some((w) => /Never signed in/.test(w)));
  assert.ok(r.accounts[0].warnings.some((w) => /Two-step/.test(w)));
  assert.equal(r.unreviewed, 0);

  // wrong password is recorded as failed
  await call("POST", "/api/auth/login", { email: "glass@example.org", password: "wrong-password-1" }, null, 401);

  // use the account: sign in and do something
  const bgT = await login("glass");
  const tk = (await call("POST", "/api/tickets", { subject: "Emergency fix", description: "x", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "normal" })).id;
  await call("POST", `/api/tickets/${tk}/comments`, { body: "Fixed with emergency access", kind: "note", minutes: 0 }, bgT);
  r = await get();
  assert.equal(r.uses.length, 1); assert.equal(r.unreviewed, 1);
  assert.equal(r.uses[0].name, "glass");
  assert.ok(r.failed.some((f) => f.action === "login.failed"));
  assert.ok(r.uses[0].actions.some((a) => a.action === "ticket.note" && a.detail === `Ticket #${tk}`), "actions listed");
  assert.ok(r.accounts[0].lastSignIn);
  assert.ok(!r.accounts[0].warnings.some((w) => /Never signed in/.test(w)));

  // a normal admin sign-in is not listed
  await login("boss"); r = await get(); assert.equal(r.uses.length, 1);

  // review rules
  const id = r.uses[0].auditId;
  await call("POST", `/api/break-glass/uses/${id}/review`, { note: "x" }, bgT, 409);
  await call("POST", `/api/break-glass/uses/9999/review`, { note: "x" }, admin, 404);
  await call("POST", `/api/break-glass/uses/${id}/review`, { note: "Directory server outage" }, admin);
  await call("POST", `/api/break-glass/uses/${id}/review`, { note: "again" }, admin, 409);
  r = await get(); assert.equal(r.unreviewed, 0); assert.ok(r.uses[0].review.by); assert.equal(r.uses[0].review.note, "Directory server outage");

  // audit trail and CSV
  const log = await call("GET", "/api/audit");
  for (const a of ["breakglass.add", "breakglass.used", "breakglass.review"]) assert.ok(log.some((x) => x.action === a), a);
  const csv = await (await fetch(base + "/api/break-glass.csv?days=90", { headers: { Authorization: "Bearer " + admin } })).text();
  assert.ok(csv.includes("Directory server outage") && csv.includes("glass"));
  const csvNoAuth = await fetch(base + "/api/break-glass.csv"); assert.equal(csvNoAuth.status, 401);

  // survives restart, removal
  await stop(); await start();
  r = await get(); assert.equal(r.uses.length, 1); assert.equal(r.uses[0].review.note, "Directory server outage");
  await call("DELETE", `/api/break-glass/accounts/${bg.id}`);
  await call("DELETE", `/api/break-glass/accounts/${bg.id}`, undefined, admin, 404);
  console.log("break-glass: all checks passed");
} finally { if (child) child.kill(); }
