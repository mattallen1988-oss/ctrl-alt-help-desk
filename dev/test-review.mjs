// npm run build && node dev/test-review.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15321, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "review-"));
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
  const sam = await call("POST", "/api/users", { name: "sam", email: "sam@example.org", password: "long-enough-pass-1", role: "agent" });
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const viewT = (await call("POST", "/api/auth/login", { email: "view@example.org", password: "long-enough-pass-1" }, null)).token;
  const ids = [];
  for (const s of ["A", "B", "C", "D", "E"]) ids.push((await call("POST", "/api/tickets", { ...t, subject: "Ticket " + s })).id);
  const [A, B, C, D, E] = ids;
  const db = new Database(join(dir, "helpdesk.db"));
  const set = db.prepare("UPDATE tickets SET created_at=?, updated_at=?, status=?, resolution_due=?, assignee_id=?, resolved_at=?, csat=? WHERE id=?");
  set.run(iso(20), iso(10), "open", iso(5), null, null, null, A);   // stale, past deadline, unassigned
  set.run(iso(3), iso(1), "open", null, sam.id, null, null, B);     // healthy: not an exception
  set.run(iso(8), iso(6), "pending", null, sam.id, null, null, C);  // stale and waiting
  set.run(iso(9), iso(2), "resolved", null, sam.id, iso(2), -1, D); // closed this week, unhappy
  set.run(iso(2), iso(1), "open", null, sam.id, null, null, E);     // healthy
  db.close();

  await call("GET", "/api/review", undefined, null, 401);
  await call("GET", "/api/review", undefined, viewT, 200);
  await call("POST", `/api/review/${A}/done`, {}, viewT, 403);

  let q = await call("GET", "/api/review");
  assert.deepEqual(q.items.map((i) => i.id), [A, C, D]);
  assert.ok(q.items[0].flags.includes("Past deadline") && q.items[0].flags.includes("Unassigned"));
  assert.ok(q.items[2].flags.includes("Unhappy requester"));
  assert.equal(q.counts.total, 3); assert.equal(q.counts.remaining, 3);

  q = await call("GET", "/api/review?all=1");
  assert.deepEqual(q.items.map((i) => i.id).sort(), [A, B, C, E].sort());
  assert.equal(q.counts.total, 4);

  q = await call("GET", "/api/review?team=Nope");
  assert.equal(q.items.length, 0);

  await call("POST", `/api/review/${A}/done`, { note: "Waiting on vendor" });
  await call("POST", `/api/review/${C}/snooze`, { days: 7 });
  await call("POST", `/api/review/${C}/snooze`, { days: 99 }, token, 400);
  await call("POST", "/api/review/999999/done", {}, token, 404);
  q = await call("GET", "/api/review");
  assert.deepEqual(q.items.map((i) => i.id), [D]);
  assert.equal(q.counts.reviewed, 1); assert.equal(q.counts.snoozed, 1); assert.equal(q.counts.remaining, 1);
  q = await call("GET", "/api/review?showDone=1");
  assert.equal(q.items.length, 3);
  assert.equal(q.items.find((i) => i.id === A).review.note, "Waiting on vendor");

  // a change after review brings the ticket back
  await new Promise((r) => setTimeout(r, 1100));
  await call("PATCH", `/api/tickets/${A}`, { priority: "high" });
  q = await call("GET", "/api/review");
  assert.ok(q.items.some((i) => i.id === A), "changed ticket returns");
  await call("DELETE", `/api/review/${C}`);
  q = await call("GET", "/api/review");
  assert.ok(q.items.some((i) => i.id === C), "undo returns ticket");

  const sm = await call("GET", "/api/review/summary");
  assert.equal(sm.summary.reviewed, 1); assert.equal(sm.summary.openNow, 4);
  assert.equal(sm.summary.notes[0].note, "Waiting on vendor");
  const run = await call("POST", "/api/review/runs", {});
  assert.equal(run.summary.reviewed, 1); assert.equal(run.teamsError, "");
  const run2 = await call("POST", "/api/review/runs", { teams: true });
  assert.ok(run2.teamsError, "teams not set up is reported, not thrown");
  assert.equal((await call("GET", "/api/review/summary")).runs.length, 2);

  // survives a restart
  await stop(); await start();
  q = await call("GET", "/api/review?showDone=1");
  assert.ok(q.items.find((i) => i.id === D));
  console.log("PASS: weekly review (exceptions, all open, team, reviewed, snooze, undo, change returns, summary, saved runs, Teams error, auth, restart)");
} finally { try { await stop(); } catch {} }
