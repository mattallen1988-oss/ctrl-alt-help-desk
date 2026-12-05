// npm run build && node dev/test-report-schedules.mjs
// Covers scheduled report emails: manager summary and overdue types, day and time validation,
// pausing, failure recording, and an automatic run at the chosen day and hour. Mock mail only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15303, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "repsched-")), fixture = join(dir, "fixture.json");
let child;
const mails = async () => (existsSync(fixture + ".mail") ? (await readFile(fixture + ".mail", "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const call = async (method, url, token, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
};
const start = async (mail = true) => {
  child = spawn(process.execPath, ["--require", "./dev/mock-graph.cjs", "dist/index.cjs"], { stdio: "ignore", env: {
    ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password",
    PUBLIC_URL: "https://help.example.org", ...(mail ? { EMAIL_SEND_ENABLED: "true", EMAIL_MAILBOX: "desk@example.org", EMAIL_TENANT_ID: "12345678-1111-1111-1111-123456789012", EMAIL_CLIENT_ID: "12345678-1111-1111-1111-123456789013", EMAIL_CLIENT_SECRET: "fixture", MOCK_GRAPH_FIXTURE: fixture } : {}) } });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  return (await call("POST", "/api/auth/login", null, { email: "admin@example.org", password: "isolated-password" })).token;
};
const stop = async () => { child.kill(); await once(child, "exit"); };
const body = (m) => m.message.body.content;
try {
  await writeFile(fixture, JSON.stringify({ first: [], second: [], attachments: {} }));
  const admin = await start();
  await call("POST", "/api/users", admin, { name: "tech", email: "tech@example.org", password: "long-enough-pass-1", role: "agent" }, 201);
  const tech = (await call("POST", "/api/auth/login", null, { email: "tech@example.org", password: "long-enough-pass-1" })).token;
  const t = await call("POST", "/api/tickets", admin, { subject: "Printer & scanner down", description: "x", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "high" }, 201);
  new Database(join(dir, "helpdesk.db")).prepare("UPDATE tickets SET resolution_due=? WHERE id=?").run(new Date(Date.now() - 86400000).toISOString(), t.id);

  const mk = (o) => ({ name: "Summary", report: "manager", cadence: "weekly", recipients: ["boss@example.org"], ...o });
  await call("POST", "/api/report-schedules", tech, mk({}), 403);
  await call("POST", "/api/report-schedules", admin, mk({ report: "nope" }), 400);
  await call("POST", "/api/report-schedules", admin, mk({ day: 7 }), 400);
  await call("POST", "/api/report-schedules", admin, mk({ cadence: "monthly", day: 0 }), 400);
  await call("POST", "/api/report-schedules", admin, mk({ cadence: "monthly", day: 29 }), 400);
  await call("POST", "/api/report-schedules", admin, mk({ hour: 24 }), 400);
  const m = await call("POST", "/api/report-schedules", admin, mk({ day: 3, hour: 9 }));
  assert.equal(m.report, "manager"); assert.equal(m.day, 3); assert.equal(m.hour, 9); assert.equal(m.lastError, null);
  const o = await call("POST", "/api/report-schedules", admin, mk({ name: "Late", report: "overdue" }));
  assert.equal(o.hour, 7); assert.equal(o.day, 1);

  await call("POST", `/api/report-schedules/${m.id}/send`, admin, {});
  await call("POST", `/api/report-schedules/${o.id}/send`, admin, {});
  await delay(600);
  const sent = await mails();
  const mgr = sent.find((x) => /Manager summary/.test(x.message.subject)), late = sent.find((x) => /Overdue tickets: 1/.test(x.message.subject));
  assert.ok(mgr && /Open now: 1/.test(body(mgr)) && /manager/.test(body(mgr)) && /Open manager dashboard/.test(body(mgr)), "manager email");
  assert.ok(late && /Printer &amp; scanner down/.test(body(late)) && !/&amp;amp;/.test(body(late)), "overdue email lists the ticket, escaped once");
  const list = await call("GET", "/api/report-schedules", tech);
  assert.ok(list.every((s) => s.lastSent), "last sent recorded");

  // pausing keeps the settings
  const p = await call("PUT", `/api/report-schedules/${o.id}`, admin, mk({ name: "Late", report: "overdue", active: false }));
  assert.equal(p.active, false);

  // automatic run at the chosen day and hour (the scheduler first checks about a minute after start)
  const nowD = new Date();
  await call("DELETE", `/api/report-schedules/${o.id}`, admin);
  await call("PUT", `/api/report-schedules/${m.id}`, admin, mk({ day: nowD.getDay(), hour: nowD.getHours() }));
  const before = (await mails()).length;
  new Database(join(dir, "helpdesk.db")).prepare("UPDATE report_schedules SET last_sent=NULL, last_attempt=NULL WHERE id=?").run(m.id);
  await stop();
  const a2 = await start();
  let got = false;
  for (let i = 0; i < 80 && !got; i++) { await delay(1000); got = (await mails()).length > before; }
  if (nowD.getHours() === new Date().getHours()) assert.ok(got, "scheduled email arrived on its own");
  assert.ok((await call("GET", "/api/report-schedules", a2))[0].lastSent, "automatic send recorded");

  // failure is recorded and does not repeat all day
  await stop();
  const a3 = await start(false);
  const s2 = (await call("GET", "/api/report-schedules", a3))[0];
  await call("POST", `/api/report-schedules/${s2.id}/send`, a3, {}, 409);
  assert.match((await call("GET", "/api/report-schedules", a3))[0].lastError, /not turned on/);
  console.log("scheduled report emails: ok");
} finally { child?.kill(); }
