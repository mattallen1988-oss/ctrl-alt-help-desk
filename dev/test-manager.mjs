// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15297, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "manager-"));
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
const t = { subject: "Ticket", description: "Test", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "normal" };
try {
  await start();
  const admin = token;
  const sam = await call("POST", "/api/users", { name: "sam", email: "sam@example.org", password: "long-enough-pass-1", role: "agent" });
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const viewT = (await call("POST", "/api/auth/login", { email: "view@example.org", password: "long-enough-pass-1" }, null)).token;
  const ids = [];
  for (const s of ["A", "B", "C", "D", "E", "F"]) ids.push((await call("POST", "/api/tickets", { ...t, subject: "Ticket " + s })).id);
  const [A, B, C, D, E, F] = ids;
  const db = new Database(join(dir, "helpdesk.db"));
  const set = db.prepare("UPDATE tickets SET created_at=?, resolved_at=?, status=?, resolution_due=?, assignee_id=?, merged_into=?, csat=? WHERE id=?");
  set.run(iso(3), iso(2), "resolved", iso(1), sam.id, null, 1, A);   // resolved on time this period
  set.run(iso(5), iso(1), "resolved", iso(3), sam.id, null, 0, B);   // resolved late this period
  set.run(iso(40), iso(39), "resolved", iso(30), sam.id, null, null, C); // resolved on time last period
  set.run(iso(45), null, "open", iso(40), null, null, null, D);     // old, open, past deadline, unassigned
  set.run(iso(1), null, "open", null, sam.id, null, null, E);        // new, assigned
  set.run(iso(50), null, "open", null, null, A, null, F);            // merged, must not count
  db.close();

  await call("GET", "/api/reports/manager", undefined, null, 401);
  await call("GET", "/api/reports/manager", undefined, viewT, 403);
  const m = await call("GET", "/api/reports/manager?days=30");
  assert.equal(m.days, 30);
  assert.equal(m.current.created, 3); assert.equal(m.current.resolved, 2);
  assert.equal(m.current.resolutionSla, 50); assert.equal(m.previous.resolutionSla, 100);
  assert.equal(m.previous.created, 2); assert.equal(m.previous.resolved, 1);
  assert.equal(m.current.satisfaction, 50); assert.equal(m.current.ratings, 2);
  assert.equal(m.backlog.open, 2, "merged tickets are not counted"); assert.equal(m.backlog.unassigned, 1);
  assert.equal(m.backlog.over30, 1); assert.equal(m.backlog.breached, 1);
  assert.equal(m.backlog.oldest[0].id, D); assert.ok(m.backlog.oldest[0].ageDays >= 44);
  assert.equal(m.weeks.length, 8); assert.equal(m.weeks.reduce((n, w) => n + w.created, 0), 5, "A, B, E, C and D fall inside eight weeks");
  const samRow = m.agents.find((a) => a.name === "sam");
  assert.equal(samRow.open, 1); assert.equal(samRow.resolved, 2);
  assert.ok(m.highlights.some((h) => /fell 50 points/.test(h)), m.highlights.join("|"));
  assert.ok(m.highlights.some((h) => /past the resolution deadline/.test(h)));
  assert.equal(m.teams.reduce((n, r) => n + r.created, 0), 3);
  assert.equal(m.departments[0].name, "Human Resources");
  assert.equal((await call("GET", "/api/reports/manager?days=1")).days, 7, "days is clamped to at least 7");
  assert.equal((await call("GET", "/api/reports/manager?days=9999")).days, 365);
  console.log("manager dashboard tests passed");
} finally { if (child) child.kill(); }
