// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15296, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "handoff-"));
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
const H = 3600e3, iso = (ms) => new Date(Date.now() + ms).toISOString();
const t = { subject: "Dispatch printer down", description: "Down", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "critical" };
try {
  await start();
  const admin = token;
  const mk = (email, role) => call("POST", "/api/users", { name: email.split("@")[0], email, password: "long-enough-pass-1", role });
  const sam = await mk("sam@example.org", "agent"); await mk("view@example.org", "viewer");
  const login = async (email) => (await call("POST", "/api/auth/login", { email, password: "long-enough-pass-1" }, null)).token;
  const [samT, viewT] = [await login("sam@example.org"), await login("view@example.org")];
  await call("POST", "/api/tickets", t); await call("POST", "/api/tickets", { ...t, subject: "Low one", priority: "low" });
  await call("POST", "/api/maintenance", { title: "Switch upgrade", message: "", startsAt: iso(-H), endsAt: iso(H), pauseSla: false, showBanner: true });
  await call("POST", "/api/oncall/shifts", { team: "", userId: sam.id, role: "primary", starts: iso(-H), ends: iso(24 * H) });

  await call("POST", "/api/oncall/handoffs", { body: "x" }, admin, 400);
  await call("POST", "/api/oncall/handoffs", { body: "Watch the printer", team: "Nope" }, admin, 400);
  await call("POST", "/api/oncall/handoffs", { body: "Watch the printer" }, null, 401);
  await call("POST", "/api/oncall/handoffs", { body: "Watch the printer" }, viewT, 403);
  const n = await call("POST", "/api/oncall/handoffs", { body: "Printer on the dispatch floor keeps dying. Parts arrive Monday.", team: "" }, admin, 201);
  assert.equal(n.snapshot.urgent.length, 1, "only urgent tickets in the snapshot");
  assert.equal(n.snapshot.urgent[0].priority, "critical");
  assert.equal(n.snapshot.openCount, 2); assert.equal(n.snapshot.unassigned, 2);
  assert.equal(n.snapshot.activeWindows[0].title, "Switch upgrade");
  // later changes do not rewrite the snapshot
  await call("POST", "/api/tickets", { ...t, subject: "Another critical" });
  const list = await call("GET", "/api/oncall/handoffs", undefined, samT);
  assert.equal(list.length, 1); assert.equal(list[0].snapshot.urgent.length, 1); assert.equal(list[0].acks.length, 0);
  await call("GET", "/api/oncall/handoffs", undefined, viewT, 403);
  // acknowledge
  const a = await call("POST", `/api/oncall/handoffs/${n.id}/ack`, {}, samT);
  assert.equal(a.acks.length, 1); assert.equal(a.acks[0].name, "sam");
  assert.equal((await call("POST", `/api/oncall/handoffs/${n.id}/ack`, {}, samT)).acks.length, 1, "acknowledging twice counts once");
  await call("POST", "/api/oncall/handoffs/999/ack", {}, samT, 404);
  // deleting
  await call("DELETE", `/api/oncall/handoffs/${n.id}`, undefined, samT, 403);
  const own = await call("POST", "/api/oncall/handoffs", { body: "Sam's note here" }, samT, 201);
  await call("DELETE", `/api/oncall/handoffs/${own.id}`, undefined, samT);
  await call("DELETE", `/api/oncall/handoffs/${n.id}`, undefined, admin);
  await call("DELETE", `/api/oncall/handoffs/${n.id}`, undefined, admin, 404);
  const audit = JSON.stringify(await call("GET", "/api/audit"));
  assert.ok(audit.includes("oncall.handoff"), "handoffs are audited");
  console.log("handoff tests passed");
} finally { if (child) child.kill(); }
