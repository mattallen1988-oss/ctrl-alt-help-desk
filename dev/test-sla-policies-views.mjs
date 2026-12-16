// npm run build && node dev/test-sla-policies-views.mjs
// SLA policies (first match wins, 24x7 clock, recalculation, pause) and saved views, against a local server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15381, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "sp-"));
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
  const tk = async (id) => { const r = await call(admin, "GET", `/api/tickets/${id}`); return r.ticket ?? r; };

  // CRUD and permissions
  await call(tech, "POST", "/api/settings/sla-policies", { name: "x", targets: tg(1) }, 403);
  await call(admin, "POST", "/api/settings/sla-policies", { name: "", targets: tg(1) }, 400);
  assert.deepEqual((await call(tech, "GET", "/api/settings/sla-policies")).policies, []);
  const pA = await call(admin, "POST", "/api/settings/sla-policies", { name: "Network fast", category: "Network", always247: true, targets: tg(2) }, 201);
  const pB = await call(admin, "POST", "/api/settings/sla-policies", { name: "Any network", category: "network", targets: tg(10) }, 201);
  const pC = await call(admin, "POST", "/api/settings/sla-policies", { name: "Requests slow", type: "request", targets: tg(20) }, 201);
  // First match wins, case-insensitive
  const a = await mk({ category: "Network" });
  let t = await tk(a.id);
  assert.equal(Math.round((Date.parse(t.resolutionDue) - Date.parse(t.createdAt)) / H * 100) / 100, 2, "24x7 policy gives created plus 2 hours");
  assert.equal(Math.round((Date.parse(t.firstResponseDue) - Date.parse(t.createdAt)) / H * 100) / 100, 2);
  assert.equal((await call(admin, "GET", `/api/tickets/${a.id}/sla-policy`)).name, "Network fast");
  // Move changes who wins
  await call(admin, "POST", `/api/settings/sla-policies/${pB.id}/move`, { direction: "up" });
  assert.deepEqual((await call(admin, "GET", "/api/settings/sla-policies")).policies.map((p) => p.name), ["Any network", "Network fast", "Requests slow"]);
  assert.equal((await call(admin, "GET", "/api/settings/sla-policies/match?category=Network")).policy.name, "Any network");
  // Inactive policies are skipped
  await call(admin, "PUT", `/api/settings/sla-policies/${pB.id}`, { ...pB, active: false });
  assert.equal((await call(admin, "GET", "/api/settings/sla-policies/match?category=Network")).policy.name, "Network fast");
  // No match keeps the main targets
  const n = await mk({ category: "Other" });
  assert.equal((await call(admin, "GET", `/api/tickets/${n.id}/sla-policy`)).name, null);
  const nBefore = await tk(n.id);
  // Changing category recalculates and records the policy
  await call(admin, "PATCH", `/api/tickets/${n.id}`, { category: "Network" });
  t = await tk(n.id);
  assert.notEqual(t.resolutionDue, nBefore.resolutionDue, "due date recalculated");
  assert.equal(Math.round((Date.parse(t.resolutionDue) - Date.parse(t.createdAt)) / H * 100) / 100, 2);
  assert.equal((await call(admin, "GET", `/api/tickets/${n.id}/sla-policy`)).name, "Network fast");
  // Changing it back returns to the main targets
  await call(admin, "PATCH", `/api/tickets/${n.id}`, { category: "Other" });
  t = await tk(n.id);
  assert.equal(t.resolutionDue, nBefore.resolutionDue);
  assert.equal((await call(admin, "GET", `/api/tickets/${n.id}/sla-policy`)).name, null);
  // Type match
  const r = await mk({ type: "request", category: "Other" });
  assert.equal((await call(admin, "GET", `/api/tickets/${r.id}/sla-policy`)).name, "Requests slow");
  // Pending pause and resume keep a sane due date
  const before = (await tk(a.id)).resolutionDue;
  await call(admin, "PATCH", `/api/tickets/${a.id}`, { status: "pending" });
  await delay(1200);
  await call(admin, "PATCH", `/api/tickets/${a.id}`, { status: "open" });
  const after = (await tk(a.id)).resolutionDue;
  const shift = Date.parse(after) - Date.parse(before);
  assert.ok(shift >= 1000 && shift < 10000, "24x7 clock paused for about the pending time, shift " + shift);
  // Delete
  await call(tech, "DELETE", `/api/settings/sla-policies/${pC.id}`, null, 403);
  await call(admin, "DELETE", `/api/settings/sla-policies/${pC.id}`);
  await call(admin, "DELETE", `/api/settings/sla-policies/${pC.id}`, null, 404);

  // Saved views
  const f = { view: "open", q: "printer", priority: "high", type: "", category: "", team: "", tag: "vip" };
  await call(null, "GET", "/api/views", null, 401);
  const v1 = await call(tech, "POST", "/api/views", { name: "My printers", filters: f }, 201);
  assert.equal(v1.filters.tag, "vip"); assert.equal(v1.mine, true); assert.equal(v1.shared, false);
  await call(tech, "POST", "/api/views", { name: "", filters: f }, 400);
  await call(tech, "POST", "/api/views", { name: "bad", filters: { ...f, view: "nonsense" } }, 400);
  await call(tech, "POST", "/api/views", { name: "share", filters: f, shared: true }, 403);
  assert.equal((await call(tech2, "GET", "/api/views")).length, 0, "private views stay private");
  await call(tech2, "PUT", `/api/views/${v1.id}`, { name: "hijack" }, 404);
  await call(tech2, "DELETE", `/api/views/${v1.id}`, null, 404);
  const sh = await call(admin, "POST", "/api/views", { name: "Everyone: breaching", filters: { ...f, view: "breaching" }, shared: true }, 201);
  const seen = await call(tech2, "GET", "/api/views");
  assert.deepEqual(seen.map((v) => [v.name, v.mine]), [["Everyone: breaching", false]]);
  await call(tech2, "PUT", `/api/views/${sh.id}`, { name: "hijack" }, 404);
  await call(tech, "PUT", `/api/views/${v1.id}`, { shared: true }, 403);
  const up = await call(tech, "PUT", `/api/views/${v1.id}`, { name: "Printers high", filters: { ...f, priority: "critical" } });
  assert.equal(up.name, "Printers high"); assert.equal(up.filters.priority, "critical");
  // Admin can remove anyone's view
  await call(admin, "DELETE", `/api/views/${v1.id}`);
  assert.equal((await call(tech, "GET", "/api/views")).length, 1);
  // Limit per user
  for (let i = 0; i < 30; i++) await call(tech2, "POST", "/api/views", { name: "v" + i, filters: f }, 201);
  await call(tech2, "POST", "/api/views", { name: "one too many", filters: f }, 409);
  // Overdue queues: an expired due date, limited to the user's teams for teamoverdue
  const od = await mk({ category: "Other" });
  const { createRequire } = await import("node:module");
  const Db = createRequire(import.meta.url)("better-sqlite3");
  // Make ticket od overdue by setting its due dates in the past, while the server is running (WAL)
  const db = new Db(join(dir, (await import("node:fs")).readdirSync(dir).find((f) => f.endsWith(".db") || f.endsWith(".sqlite"))));
  db.prepare("UPDATE tickets SET first_response_due=?, resolution_due=? WHERE id=?").run("2020-01-01T00:00:00.000Z", "2020-01-02T00:00:00.000Z", od.id); db.close();
  const ids = (l) => l.map((x) => x.id);
  assert.ok(ids(await call(admin, "GET", "/api/tickets?view=overdue")).includes(od.id), "overdue queue lists it");
  assert.equal(ids(await call(admin, "GET", "/api/tickets?view=teamoverdue")).includes(od.id), false, "not in teamoverdue for a user outside the team");
  const st = await call(admin, "GET", "/api/settings");
  const teams = st.supportTeams.map((x) => x.name === "Help Desk" ? { ...x, members: [...new Set([...x.members, 1])] } : x);
  await call(admin, "PUT", "/api/settings", { ...st, supportTeams: teams });
  await call(admin, "PATCH", `/api/tickets/${od.id}`, { team: "Help Desk" });
  db2: { const d2 = new Db(join(dir, (await import("node:fs")).readdirSync(dir).find((f) => f.endsWith(".db") || f.endsWith(".sqlite")))); d2.prepare("UPDATE tickets SET first_response_due=?, resolution_due=? WHERE id=?").run("2020-01-01T00:00:00.000Z", "2020-01-02T00:00:00.000Z", od.id); d2.close(); }
  assert.ok(ids(await call(admin, "GET", "/api/tickets?view=teamoverdue")).includes(od.id), "in teamoverdue for a team member");
  assert.equal(ids(await call(tech, "GET", "/api/tickets?view=teamoverdue")).includes(od.id), false);
  console.log("PASS: SLA policies (match order, 24x7, recalculation, pause, inactive, permissions) and saved views (privacy, sharing, validation, limits)");
} finally { child?.kill(); }
