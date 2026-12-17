// npm run build && node dev/test-intune-actions.mjs
// Intune device actions against a stand-in for Microsoft sign-in and Graph. Not tested against real Intune.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15391, MS = 15392, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "ia-"));
const G = "11111111-2222-3333-4444-555555555555";
const D1 = "aaaaaaaa-0000-0000-0000-000000000001", D2 = "aaaaaaaa-0000-0000-0000-000000000002";
const devices = { [D1]: { deviceName: "FIRE-MDT-02", userPrincipalName: "dana@example.org" }, [D2]: { deviceName: "OTHER-PC", userPrincipalName: "someone.else@example.org" } };
const calls = []; let refuse = false;
const ms = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    if (req.url.includes("/oauth2/v2.0/token")) return res.end(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
    const m = req.url.match(/managedDevices\/([^/?]+)(?:\/(\w+))?/);
    if (m && req.method === "GET") { const d = devices[m[1]]; res.statusCode = d ? 200 : 404; return res.end(JSON.stringify(d ?? {})); }
    if (m && req.method === "POST") { calls.push({ id: m[1], action: m[2], body: b }); res.statusCode = refuse ? 403 : 204; return res.end(); }
    res.statusCode = 404; res.end("{}");
  });
}).listen(MS, "127.0.0.1");
let child;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", RATE_LIMIT_PER_MINUTE: "0", INTUNE_TENANT_ID: G, INTUNE_CLIENT_ID: G, INTUNE_CLIENT_SECRET: "s", MS_LOGIN_BASE: `http://127.0.0.1:${MS}`, MS_GRAPH_BASE: `http://127.0.0.1:${MS}` } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  const mk = (email) => call(admin, "POST", "/api/tickets", { subject: "Laptop is slow", requesterName: "Dana", requesterEmail: email, phone: "910-555-0100", description: "x", type: "incident", category: "Other", priority: "normal", department: "Fire / Rescue", workShift: "Day" }, 201);
  const t = await mk("dana@example.org"), t2 = await mk("nobody@example.org");
  const act = (tok, tid, dev, a, body, exp) => call(tok, "POST", `/api/tickets/${tid}/intune/${dev}/${a}`, body, exp);

  // Off by default
  assert.equal((await call(tech, "GET", `/api/tickets/${t.id}/intune/actions`)).enabled, false);
  await act(tech, t.id, D1, "sync", {}, 409);
  await call(tech, "GET", "/api/settings/intune-actions", null, 403);
  await call(tech, "PUT", "/api/settings/intune-actions", { enabled: true, allowed: ["sync"] }, 403);
  await call(admin, "PUT", "/api/settings/intune-actions", { enabled: true, allowed: ["nope"] }, 400);
  // Turn on with the safe actions only
  await call(admin, "PUT", "/api/settings/intune-actions", { enabled: true, allowed: ["sync", "scan", "reboot"] });
  const info = await call(tech, "GET", `/api/tickets/${t.id}/intune/actions`);
  assert.deepEqual(info.actions.map((a) => a.key), ["sync", "scan", "reboot"]);
  // Allowed action reaches Microsoft
  await act(tech, t.id, D1, "sync", {});
  assert.deepEqual(calls.map((c) => [c.id, c.action]), [[D1, "syncDevice"]]);
  await act(tech, t.id, D1, "scan", {});
  assert.equal(calls[1].action, "windowsDefenderScan"); assert.match(calls[1].body, /quickScan/);
  // Not allowed, unknown, or malformed
  await act(tech, t.id, D1, "lock", { confirm: true }, 403);
  await act(tech, t.id, D1, "wipe", { confirm: true }, 403);
  await act(tech, t.id, D1, "constructor", { confirm: true }, 403);
  await act(tech, t.id, "not-a-guid", "sync", {}, 400);
  // Disruptive needs confirmation
  await act(tech, t.id, D1, "reboot", {}, 400);
  await act(tech, t.id, D1, "reboot", { confirm: true });
  assert.equal(calls[2].action, "rebootNow");
  // Device must belong to the ticket's requester
  const before = calls.length;
  await act(tech, t.id, D2, "sync", {}, 403);
  await act(tech, t2.id, D1, "sync", {}, 403);
  await act(tech, t.id, "aaaaaaaa-0000-0000-0000-0000000000ff", "sync", {}, 404);
  assert.equal(calls.length, before, "nothing was sent to Microsoft for a device that is not the requester's");
  // Recorded on the ticket and in history
  const hist = (await call(tech, "GET", `/api/tickets/${t.id}/intune/actions`)).history;
  assert.equal(hist.length, 3); assert.equal(hist[0].userName, "Terry Tech");
  const detail = await call(admin, "GET", `/api/tickets/${t.id}`);
  assert.ok(JSON.stringify(detail).includes("Intune: Restart now sent to FIRE-MDT-02"), "note on the ticket");
  const log = JSON.stringify(await call(admin, "GET", "/api/audit"));
  assert.ok(log.includes("intune.action"), "audit log entry");
  // Microsoft refusing is reported and logged
  refuse = true;
  const r = await act(tech, t.id, D1, "sync", {}, 502); assert.match(r.message, /PrivilegedOperations/);
  refuse = false;
  // Hourly limit: 3 successes + 1 failure so far, 6 more allowed
  for (let i = 0; i < 6; i++) await act(tech, t.id, D1, "sync", {});
  await act(tech, t.id, D1, "sync", {}, 429);
  // Turning the master switch off blocks everything again
  await call(admin, "PUT", "/api/settings/intune-actions", { enabled: false, allowed: ["sync"] });
  await act(admin, t.id, D1, "sync", {}, 409);
  console.log("PASS: Intune actions (off by default, allowed list, confirmation, requester check, notes, audit, refusal, hourly limit)");
} finally { child?.kill(); ms.close(); }
