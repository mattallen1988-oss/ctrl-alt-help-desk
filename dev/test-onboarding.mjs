// npm run build && node dev/test-onboarding.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15302, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "onboard-"));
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
const mk = (subject, extra = {}) => call("POST", "/api/tickets", { subject, description: "Test", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "normal", ...extra });
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA");
const sleep = (ms) => delay(ms);
try {
  await start();
  const admin = token;
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const view = (await call("POST", "/api/auth/login", { email: "view@example.org", password: "long-enough-pass-1" }, null)).token;

  const tpls = await call("GET", "/api/workflows");
  const on = tpls.find((w) => w.name === "Employee onboarding"), off = tpls.find((w) => w.name === "Employee offboarding");
  assert.equal(on.kind, "onboarding"); assert.equal(off.kind, "offboarding");
  assert.ok(on.steps.some((s) => s.dueDays === -5) && on.steps.some((s) => s.dueDays === 0));
  assert.equal((await call("GET", "/api/portal/workflows", undefined, null)).find((w) => w.id === on.id).kind, "onboarding");

  // validation
  const t1 = await mk("Onboard Dana");
  await call("POST", `/api/tickets/${t1.id}/workflows`, { templateId: on.id, person: { name: "D", date: day(10) } }, admin, 400);
  await call("POST", `/api/tickets/${t1.id}/workflows`, { templateId: on.id, person: { name: "Dana Reed", date: "soon" } }, admin, 400);
  await call("POST", `/api/tickets/${t1.id}/workflows`, { templateId: on.id, person: { name: "Dana Reed", email: "nope", date: day(10) } }, admin, 400);

  // due dates from the first day
  const runs = await call("POST", `/api/tickets/${t1.id}/workflows`, { templateId: on.id, person: { name: "Dana Reed", date: day(10), supervisor: "Chris Lane" } }, admin, 201).catch(async () => null);
  const r1 = (runs ?? await call("GET", `/api/tickets/${t1.id}/workflows`))[0];
  assert.equal(r1.person, "Dana Reed"); assert.equal(r1.eventDate, day(10)); assert.equal(r1.supervisor, "Chris Lane");
  const due = (stage) => r1.tasks.find((t) => t.stage === stage).due;
  assert.equal(due(1), day(5)); assert.equal(due(2), day(8)); assert.equal(due(3), day(10));
  assert.ok(r1.tasks.every((t) => !t.overdue));
  const full = await call("GET", `/api/tickets/${t1.id}`);
  assert.ok(JSON.stringify(full).includes("Start date") && JSON.stringify(full).includes("Chris Lane"), "ticket note with date and supervisor");

  // overdue when the first day is close
  const t2 = await mk("Onboard Eli");
  await call("POST", `/api/tickets/${t2.id}/workflows`, { templateId: on.id, person: { name: "Eli Park", date: day(1) } }, admin, 201).catch(() => {});
  const r2 = (await call("GET", `/api/tickets/${t2.id}/workflows`))[0];
  assert.ok(r2.tasks.filter((t) => t.stage === 1).every((t) => t.overdue), "stage 1 due 4 days ago is overdue");
  const up = await call("GET", "/api/workflow-upcoming");
  assert.equal(up.length, 2);
  assert.equal(up[0].person, "Eli Park", "soonest first");
  assert.ok(up[0].late >= 1 && up[0].total === 7 && up[0].finished === 0 && up[0].kind === "onboarding");
  await call("GET", "/api/workflow-upcoming", undefined, null, 401);
  assert.equal((await call("GET", "/api/workflow-upcoming", undefined, view)).length, 2);

  // old style start without details still works
  const t3 = await mk("Onboard Fay");
  await call("POST", `/api/tickets/${t3.id}/workflows`, { templateId: on.id }, admin, 201).catch(() => {});
  const r3 = (await call("GET", `/api/tickets/${t3.id}/workflows`))[0];
  assert.equal(r3.person, ""); assert.ok(r3.tasks.every((t) => t.due === null));
  assert.equal((await call("GET", "/api/workflow-upcoming")).length, 2, "runs without a date are not listed");

  // offboarding return list
  const t4 = await mk("Offboard Gus");
  await call("POST", `/api/tickets/${t4.id}/workflows`, { templateId: off.id, person: { name: "Gus Hall", email: "gus@example.org", date: day(3) } }, admin, 201).catch(() => {});
  let text = "";
  for (let i = 0; i < 20 && !text.includes("Return list for Gus Hall"); i++) { await sleep(100); text = JSON.stringify(await call("GET", `/api/tickets/${t4.id}`)); }
  assert.ok(text.includes("Return list for Gus Hall") && text.includes("Last day"), "return list note");
  assert.ok(text.includes("Snipe-IT is not connected"));

  // created from the new ticket form and from the portal
  const t5 = await mk("Onboard Hal", { workflowId: on.id, workflowPerson: { name: "Hal Moss", date: day(7) } });
  assert.equal((await call("GET", `/api/tickets/${t5.id}/workflows`))[0].person, "Hal Moss");
  const portal = await call("POST", "/api/portal/tickets", { name: "Pat", email: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", type: "request", subject: "Employee onboarding: Ivy Tate", workflowId: on.id, workflowPerson: { name: "Ivy Tate", date: day(9) } }, null, 201).catch(async () => null);
  const pid = portal?.id ?? (await call("GET", "/api/tickets?view=all")).find((t) => t.subject.includes("Ivy Tate"))?.id;
  assert.equal((await call("GET", `/api/tickets/${pid}/workflows`))[0].person, "Ivy Tate");

  // template editor
  const body = { name: "Contractor start", description: "", active: true, portal: false, autoResolve: false, kind: "onboarding", steps: [{ stage: 1, title: "Create account", team: "Help Desk", instructions: "", dueDays: -2 }] };
  const made = await call("POST", "/api/workflows", body, admin, 201).catch(async () => null);
  assert.equal((await call("GET", "/api/workflows")).find((w) => w.name === "Contractor start").steps[0].dueDays, -2);
  await call("POST", "/api/workflows", { ...body, name: "Bad kind", kind: "other" }, admin, 400);
  await call("POST", "/api/workflows", { ...body, name: "Bad due", steps: [{ ...body.steps[0], dueDays: 99 }] }, admin, 400);
  console.log("onboarding and offboarding checklists: ok");
} finally { await stop().catch(() => {}); }
