// npm run build && node dev/test-uptime.mjs
// Systems down detector: up, down after failed checks, recovery, maintenance, permissions, blocked addresses.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15396, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "ud-"));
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
  let srv = http.createServer((_q, r) => r.end("ok")); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port, url = `http://127.0.0.1:${port}/`;
  const H = 3600e3;
  await call(null, "GET", "/api/uptime", null, 401);
  await call(tech, "POST", "/api/uptime", { name: "x", target: url }, 403);
  await call(admin, "POST", "/api/uptime", { name: "", target: url }, 400);
  await call(admin, "POST", "/api/uptime", { name: "Bad", target: "not a target" }, 400);
  const web = await call(admin, "POST", "/api/uptime", { name: "Web app", target: url, failAfter: 2 }, 201);
  assert.equal(web.state, "up");
  const tcp = await call(admin, "POST", "/api/uptime", { name: "Port", target: `127.0.0.1:${port}` }, 201);
  assert.equal(tcp.state, "up"); assert.equal(tcp.kind, "tcp");
  const meta = await call(admin, "POST", "/api/uptime", { name: "Meta", target: "http://169.254.169.254/latest/" }, 201);
  assert.notEqual(meta.state, "up"); assert.match(meta.lastError, /not allowed/);
  await call(admin, "DELETE", `/api/uptime/${meta.id}`);
  let u = await call(tech, "GET", "/api/uptime");
  assert.equal(u.summary.down, 0);
  // Stop the server: one failed check is not enough, two is
  await new Promise((r) => srv.close(r)); srv.closeAllConnections?.();
  let w = await call(admin, "POST", `/api/uptime/${web.id}/check`);
  assert.equal(w.state, "up", "one failure does not flip it");
  w = await call(admin, "POST", `/api/uptime/${web.id}/check`);
  assert.equal(w.state, "down");
  await call(admin, "POST", `/api/uptime/${tcp.id}/check`); await call(admin, "POST", `/api/uptime/${tcp.id}/check`);
  u = await call(tech, "GET", "/api/uptime");
  assert.equal(u.summary.down, 2);
  const wb = await call(tech, "GET", "/api/wallboard");
  assert.deepEqual(wb.systemsDown.map((x) => x.name).sort(), ["Port", "Web app"]);
  const sb = await call(tech, "GET", "/api/wallboard/status");
  assert.equal(sb.systemsDown.length, 2);
  assert.ok(!JSON.stringify(sb.systemsDown).includes(String(port)), "no addresses on the wallboard");
  assert.ok((await call(tech, "GET", `/api/uptime/${web.id}/events`))[0].state === "down");
  // Maintenance hides the alert state
  await call(admin, "POST", "/api/maintenance", { title: "Patching", message: "", startsAt: new Date(Date.now() - H).toISOString(), endsAt: new Date(Date.now() + H).toISOString(), pauseSla: false, showBanner: true }, 201);
  assert.equal((await call(tech, "GET", "/api/wallboard/status")).systemsDown.length, 0);
  assert.equal((await call(tech, "GET", "/api/uptime")).checks.find((c) => c.name === "Web app").state, "maintenance");
  // Recovery
  srv = http.createServer((_q, r) => r.end("ok")); await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  w = await call(admin, "POST", `/api/uptime/${web.id}/check`);
  assert.equal(w.state, "up");
  assert.equal((await call(tech, "GET", `/api/uptime/${web.id}/events`))[0].state, "up");
  // Pause and remove
  const p = await call(admin, "PUT", `/api/uptime/${web.id}`, { name: "Web app", target: url, enabled: false });
  assert.equal(p.state, "paused");
  await call(tech, "DELETE", `/api/uptime/${web.id}`, null, 403);
  await call(admin, "DELETE", `/api/uptime/${web.id}`);
  await call(admin, "DELETE", `/api/uptime/${web.id}`, null, 404);
  srv.close();
  console.log("PASS: systems down detector (up, two-strike down, recovery, maintenance, wallboards, permissions, blocked address)");
} finally { child?.kill(); }
