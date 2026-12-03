// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15292, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "baseline-"));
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
  const P = await call("POST", "/api/projects", { name: "Wi-Fi refresh", description: "", priority: "normal", ownerId: null, startDate: "2027-01-04", targetDate: "2027-02-26" });
  const mkTask = (title, start, due, dependsOn) => call("POST", `/api/projects/${P.id}/tasks`, { title, start, due, dependsOn: dependsOn ?? null });
  await call("PUT", `/api/projects/${P.id}/baseline`, undefined, token, 400); // nothing dated yet
  await mkTask("Survey", "2027-01-04", "2027-01-08");
  let d = await mkTask("Order", "2027-01-11", "2027-01-15");
  const [survey, order] = d.tasks.sort((a, b) => a.id - b.id);
  assert.equal(await call("GET", `/api/projects/${P.id}/baseline`), null, "no baseline yet");
  await call("PUT", `/api/projects/${P.id}/baseline`, undefined, null, 401);
  let b = await call("PUT", `/api/projects/${P.id}/baseline`);
  assert.equal(b.tasks.length, 2); assert.equal(b.summary.slipped, 0); assert.equal(b.summary.targetShiftDays, 0);

  // Move Survey 3 days later: it and the dependent plan slip. Order follows only if it depends on it, so link it.
  await call("PUT", `/api/projects/${P.id}/tasks/${order.id}`, { title: "Order", assigneeId: null, due: "2027-01-15", start: "2027-01-11", done: false, dependsOn: survey.id });
  await call("PUT", `/api/projects/${P.id}/tasks/${survey.id}`, { title: "Survey", assigneeId: null, due: "2027-01-11", start: "2027-01-04", done: false });
  await mkTask("Install", "2027-01-18", "2027-01-22");
  await call("PUT", `/api/projects/${P.id}`, { name: "Wi-Fi refresh", description: "", ownerId: null, priority: "normal", status: "planning", startDate: "2027-01-04", targetDate: "2027-03-05" });
  b = await call("GET", `/api/projects/${P.id}/baseline`);
  const sv = b.tasks.find((t) => t.id === survey.id);
  assert.equal(sv.slipDays, 3, "survey ended 3 days later than planned");
  assert.ok(b.summary.slipped >= 1 && b.summary.maxSlipDays >= 3);
  assert.equal(b.summary.added, 1, "one task added since");
  assert.equal(b.summary.targetShiftDays, 7, "target moved a week");
  assert.equal(sv.start, "2027-01-04"); assert.equal(sv.end, "2027-01-08", "baseline keeps the original dates");

  await call("DELETE", `/api/projects/${P.id}/tasks/${survey.id}`);
  b = await call("GET", `/api/projects/${P.id}/baseline`);
  assert.equal(b.summary.removed, 1); assert.equal(b.tasks.find((t) => t.id === survey.id).removed, true);

  b = await call("PUT", `/api/projects/${P.id}/baseline`);
  assert.equal(b.summary.slipped, 0); assert.equal(b.summary.removed, 0); assert.equal(b.summary.targetShiftDays, 0, "reset starts from today's plan");
  await call("DELETE", `/api/projects/${P.id}/baseline`);
  assert.equal(await call("GET", `/api/projects/${P.id}/baseline`), null);
  await call("DELETE", `/api/projects/${P.id}/baseline`, undefined, token, 404);
  await call("GET", "/api/projects/9999/baseline", undefined, token, 404);
  const log = await call("GET", `/api/projects/${P.id}`);
  assert.ok(log.updates.some((u) => /Baseline saved/.test(u.body)) && log.updates.some((u) => /Baseline replaced/.test(u.body)) && log.updates.some((u) => /Baseline removed/.test(u.body)));
  assert.ok(log.updates.filter((u) => /Baseline/.test(u.body)).every((u) => !u.public), "baseline notes are internal");

  await call("PUT", `/api/projects/${P.id}/baseline`);
  await call("DELETE", `/api/projects/${P.id}`);
  await stop(); await start();
  console.log("baseline tests passed");
} finally { child?.kill(); }
