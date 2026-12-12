// npm run build && node dev/test-visibility.mjs
// Team-scoped ticket visibility and the CJIS lock.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15351, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "vis-"));
let child;
const raw = (token, method, url, body) => fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const call = async (token, method, url, body, expect = 200) => {
  const r = await raw(token, method, url, body);
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`); return t && t[0] !== "<" && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
const list = async (tok, q = "") => (await call(tok, "GET", "/api/tickets" + q)).map?.((t) => t.id) ?? (await call(tok, "GET", "/api/tickets" + q));
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const login = async (email, password) => (await call(null, "POST", "/api/auth/login", { email, password })).token;
  const admin = await login("admin@example.org", "isolated-password");
  const mk = async (name, email) => { const u = await call(admin, "POST", "/api/users", { email, name, password: "agent-password-1", role: "agent" }, 201); return { id: u.id, tok: await login(email, "agent-password-1") }; };
  const net = await mk("Nina Net", "net@example.org"), sys = await mk("Sam Sys", "sys@example.org"), clr = await mk("Cleo Cleared", "cleo@example.org");
  const cur = await call(admin, "GET", "/api/settings");
  const keep = cur.supportTeams.filter((t) => !["Network", "Systems"].includes(t.name));
  await call(admin, "PUT", "/api/settings", { supportTeams: [...keep, { name: "Network", members: [net.id] }, { name: "Systems", members: [sys.id, clr.id] }] });
  const ticket = (team, subject) => call(admin, "POST", "/api/tickets", { subject, description: "details here", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Finance", workShift: "Day", team }, 201);
  const tn = await ticket("Network", "Secret switch plan"), ts = await ticket("Systems", "Server patching"), tc = await ticket("Systems", "Records system login");
  await call(admin, "PUT", `/api/tickets/${tc.id}/cjis`, { flagged: true, system: "RMS" }).catch(() => {});

  // Off by default: everyone sees everything
  assert.equal((await call(admin, "GET", "/api/settings/visibility")).enabled, false);
  assert.ok((await list(sys.tok)).includes(tn.id), "visible while the feature is off");
  await call(net.tok, "GET", "/api/settings/visibility", null, 403);

  // Restrict Network
  const cfg = { enabled: true, restrictedTeams: ["Network"], lockCjis: false, cleared: [] };
  await call(admin, "PUT", "/api/settings/visibility", cfg);
  assert.ok(!(await list(sys.tok)).includes(tn.id), "list hides restricted ticket");
  assert.ok((await list(sys.tok)).includes(ts.id));
  assert.ok((await list(net.tok)).includes(tn.id), "member sees it");
  assert.ok((await list(admin)).includes(tn.id), "admin sees it");
  await call(sys.tok, "GET", `/api/tickets/${tn.id}`, null, 404);
  await call(sys.tok, "PATCH", `/api/tickets/${tn.id}`, { status: "open" }, 404);
  await call(sys.tok, "GET", `/api/tickets/${tn.id}/comments`, null, 404);
  await call(net.tok, "GET", `/api/tickets/${tn.id}`);
  assert.ok(!JSON.stringify(await list(sys.tok, "?q=Secret")).includes(String(tn.id)), "search hides it");
  const sStats = await call(sys.tok, "GET", "/api/stats"), aStats = await call(admin, "GET", "/api/stats");
  assert.ok(JSON.stringify(sStats) !== JSON.stringify(aStats), "counts differ for hidden tickets");
  for (const p of ["/api/review", "/api/majors", "/api/holds", "/api/export/tickets.csv", "/api/manager/summary", "/api/wallboard"]) {
    const r = await raw(sys.tok, "GET", p);
    if (r.status === 404) continue;
    assert.ok(r.status < 500, `${p} ${r.status}`);
    assert.ok(!(await r.text()).includes("Secret switch plan"), `${p} leaks the subject`);
  }
  await call(admin, "POST", "/api/problems", { title: "Network issue", ticketIds: [tn.id, ts.id] }, 201);
  const probs = await call(sys.tok, "GET", "/api/problems");
  assert.deepEqual(probs[0].tickets.map((x) => x.id), [ts.id], "problem list hides restricted tickets");
  await call(sys.tok, "POST", "/api/tickets/bulk", { ids: [tn.id], action: "status", value: "closed" }, 404).catch(() => {});
  assert.notEqual((await call(admin, "GET", `/api/tickets/${tn.id}`)).status, "closed");
  // Assignee must be allowed to see the ticket
  await call(admin, "PATCH", `/api/tickets/${tn.id}`, { assigneeId: sys.id }, 400);
  await call(admin, "PATCH", `/api/tickets/${tn.id}`, { assigneeId: net.id });

  // CJIS lock
  await call(admin, "PUT", "/api/settings/visibility", { enabled: true, restrictedTeams: [], lockCjis: true, cleared: [clr.id] });
  await call(admin, "PUT", `/api/tickets/${tc.id}/cjis`, { flagged: true, system: "RMS" });
  await call(sys.tok, "GET", `/api/tickets/${tc.id}`, null, 404);
  await call(clr.tok, "GET", `/api/tickets/${tc.id}`);
  assert.ok(!(await list(sys.tok)).includes(tc.id) && (await list(clr.tok)).includes(tc.id));
  await call(sys.tok, "GET", "/api/cjis/report", null, 403);
  await call(clr.tok, "GET", "/api/cjis/report");
  await call(sys.tok, "PUT", `/api/tickets/${tc.id}/cjis`, { flagged: false }, 404);
  await call(admin, "PUT", "/api/settings/visibility", { enabled: true, restrictedTeams: ["Nope"], lockCjis: false, cleared: [] }, 400);

  // Turning it off restores access
  await call(admin, "PUT", "/api/settings/visibility", { enabled: false, restrictedTeams: [], lockCjis: false, cleared: [] });
  await call(sys.tok, "GET", `/api/tickets/${tn.id}`);
  console.log("visibility tests passed");
} finally { child?.kill(); }
