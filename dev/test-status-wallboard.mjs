// npm run build && node dev/test-status-wallboard.mjs
// Status board: outages, major incidents, known issues, maintenance; no requester data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15395, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "sb-"));
let child;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
const H = 3600e3;
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", RATE_LIMIT_PER_MINUTE: "0" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  await call(admin, "POST", "/api/users", { email: "tech2@example.org", name: "Tina Tech", password: "tech-password-2", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  const tech2 = (await call(null, "POST", "/api/auth/login", { email: "tech2@example.org", password: "tech-password-2" })).token;
  const tg = (h) => ({ critical: { response: h, resolve: h }, high: { response: h, resolve: h }, normal: { response: h, resolve: h }, low: { response: h, resolve: h } });
  const mk = (o) => call(admin, "POST", "/api/tickets", { subject: "Test ticket", requesterName: "Sam Staff", requesterEmail: "staff@example.org", phone: "910-555-0100", description: "x", type: "incident", category: "Other", priority: "normal", department: "Finance", workShift: "Day", ...o }, 201);
  await call(null, "GET", "/api/wallboard/status", null, 401);
  let s = await call(tech, "GET", "/api/wallboard/status");
  assert.deepEqual([s.outages, s.major, s.known, s.maintenance], [[], [], [], []]);
  await call(admin, "POST", "/api/outages", { title: "Email is down", impact: "outage", body: "Mail server not responding", portal: false }, 201);
  const t = await mk({ subject: "Network cut", description: "secret details" });
  await call(admin, "POST", `/api/tickets/${t.id}/major`, { note: "Core switch failed. Working on it." });
  const p = await call(admin, "POST", "/api/problems", { title: "Printer drops off", ticketIds: [t.id] }, 201);
  await call(admin, "PUT", `/api/problems/${p.id}`, { title: p.title, status: "known_error", workaround: "Power cycle the printer" });
  await call(admin, "POST", "/api/maintenance", { title: "Switch upgrade", message: "", startsAt: new Date(Date.now() - H).toISOString(), endsAt: new Date(Date.now() + H).toISOString(), pauseSla: false, showBanner: true }, 201);
  await call(admin, "POST", "/api/maintenance", { title: "Later window", message: "", startsAt: new Date(Date.now() + 5 * H).toISOString(), endsAt: new Date(Date.now() + 6 * H).toISOString(), pauseSla: false, showBanner: true }, 201);
  s = await call(tech, "GET", "/api/wallboard/status");
  assert.equal(s.outages[0].title, "Email is down"); assert.equal(s.outages[0].update, "Mail server not responding");
  assert.equal(s.major[0].subject, "Network cut"); assert.match(s.major[0].note, /Core switch/);
  assert.equal(s.known[0].workaround, "Power cycle the printer");
  assert.deepEqual(s.maintenance.map((m) => m.title), ["Switch upgrade"]);
  const raw = JSON.stringify(s);
  for (const bad of ["Sam Staff", "staff@example.org", "910-555-0100", "secret details"]) assert.ok(!raw.includes(bad), "leaks " + bad);
  s = await call(tech, "GET", "/api/wallboard/status?subjects=0");
  assert.equal(s.major[0].subject, ""); assert.equal(s.outages[0].update, ""); assert.equal(s.known[0].workaround, "");
  assert.equal(s.outages[0].title, "Email is down");
  const o = (await call(admin, "GET", "/api/outages")).open[0];
  await call(admin, "POST", `/api/outages/${o.id}/updates`, { state: "resolved", body: "Mail is back" }, 201).catch(() => {});
  console.log("PASS: status board (agents only, outages, major, known issues, maintenance, no requester data, subjects=0)");
} finally { child?.kill(); }
