// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15293, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "roles-"));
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
  const admin = token;
  const login = async (email) => (await call("POST", "/api/auth/login", { email, password: "long-enough-pass-1" }, null)).token;
  const roles = await call("GET", "/api/roles");
  assert.ok(roles.roles.find((r) => r.key === "viewer") && roles.roles.find((r) => r.key === "agent"));
  const mkUser = (email, role) => call("POST", "/api/users", { name: email.split("@")[0], email, password: "long-enough-pass-1", role });
  await mkUser("view@example.org", "viewer");
  await mkUser("fin@example.org", "finance");
  await mkUser("agent@example.org", "agent");
  await call("POST", "/api/users", { name: "x", email: "bad@example.org", password: "long-enough-pass-1", role: "nonsense" }, admin, 400);
  const [v, f, a] = [await login("view@example.org"), await login("fin@example.org"), await login("agent@example.org")];

  const me = await call("GET", "/api/auth/me", undefined, v);
  assert.equal(me.access.tickets, 1); assert.equal(me.access.finance, 0);
  assert.equal((await call("GET", "/api/auth/me", undefined, admin)).access.finance, 2);

  const t = { subject: "Printer", description: "Jam", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day" };
  const tk = await call("POST", "/api/tickets", t, a);
  await call("GET", "/api/tickets", undefined, v);
  await call("POST", "/api/tickets", t, v, 403);
  await call("PATCH", `/api/tickets/${tk.id}`, { status: "resolved" }, v, 403);
  await call("GET", "/api/budgets", undefined, v, 403);
  await call("GET", "/api/budgets", undefined, f);
  await call("POST", "/api/tickets", t, f, 403);
  await call("GET", `/api/tickets/${tk.id}/costs`, undefined, v, 403);
  await call("POST", `/api/tickets/${tk.id}/presence`, {}, v).catch(() => assert.fail("presence needs only view"));
  await call("GET", "/api/wallboard", undefined, f, 403);
  await call("GET", "/api/wallboard", undefined, v);
  await call("GET", "/api/stats", undefined, f);
  await call("GET", "/api/budgets", undefined, a);

  // admin-only routes stay blocked for every other role
  for (const tok of [v, f, a]) { await call("GET", "/api/roles", undefined, tok, 403); await call("GET", "/api/audit", undefined, tok, 403); await call("GET", "/api/users/mfa", undefined, tok, 403); }

  // custom role CRUD
  const c = await call("POST", "/api/roles", { label: "Parks IT", access: { tickets: 2, finance: 1, bogus: 2 } }, admin, 200);
  assert.equal(c.access.tickets, 2); assert.equal(c.access.assets, 0);
  await call("POST", "/api/roles", { label: "parks it", access: {} }, admin, 409);
  await call("POST", "/api/roles", { label: "x", access: {} }, admin, 400);
  await call("POST", "/api/roles", { label: "Nope", access: {} }, a, 403);
  await call("PUT", "/api/roles/agent", { label: "Agent", access: {} }, admin, 409);
  await call("DELETE", "/api/roles/viewer", undefined, admin, 409);
  await mkUser("parks@example.org", c.key);
  const p = await login("parks@example.org");
  await call("GET", "/api/budgets", undefined, p);
  await call("POST", "/api/budgets", { name: "x" }, p, 403);
  await call("GET", "/api/snipeit/status", undefined, p, 403);

  // a change applies immediately
  await call("PUT", `/api/roles/${c.key}`, { label: "Parks IT", access: { tickets: 2 } }, admin);
  await call("GET", "/api/budgets", undefined, p, 403);
  await call("DELETE", `/api/roles/${c.key}`, undefined, admin, 409);
  const users = await call("GET", "/api/users");
  const pu = users.find((u) => u.email === "parks@example.org");
  await call("PATCH", `/api/users/${pu.id}`, { role: "agent" });
  await call("GET", "/api/budgets", undefined, p);
  await call("DELETE", `/api/roles/${c.key}`, undefined, admin);
  await call("PATCH", `/api/users/${pu.id}`, { role: "ghost" }, admin, 400);

  // last admin cannot be demoted
  const adm = users.find((u) => u.email === "admin@example.org");
  await call("PATCH", `/api/users/${adm.id}`, { role: "viewer" }, admin, 400);

  const log = await call("GET", "/api/audit");
  const acts = JSON.stringify(log);
  for (const w of ["role.create", "role.update", "role.delete"]) assert.ok(acts.includes(w), w + " audited");
  console.log("roles tests passed");
} finally { if (child) child.kill(); }
