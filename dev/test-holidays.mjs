// npm run build && node dev/test-holidays.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15326, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "holiday-"));
let child, token;
const call = async (method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.ok(r.status === expect || (expect === 200 && r.ok), `${url} ${r.status} ${t.slice(0, 160)}`); return t ? JSON.parse(t) : null;
};
const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const t = { subject: "Ticket", description: "Test", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day" };
const hoursToDue = async (priority) => { const x = await call("POST", "/api/tickets", { ...t, priority }); return (new Date(x.resolutionDue) - new Date(x.createdAt)) / 3600000; };
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;

  // A clock that runs every hour of every day, so only a holiday can change the due time
  const bh = { enabled: true, start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] };
  await call("PUT", "/api/settings", { businessHours: bh });
  assert.deepEqual((await call("GET", "/api/settings")).businessHours.holidays, []);
  assert.ok(Math.abs((await hoursToDue("high")) - 24) < 2, "no holiday: 24 hours");

  // Holiday tomorrow: the 24 hour target skips that whole day
  await call("PUT", "/api/settings", { businessHours: { ...bh, holidays: [{ date: ymd(1), name: "Test day" }] } });
  assert.equal((await call("GET", "/api/settings")).businessHours.holidays.length, 1);
  const h = await hoursToDue("high");
  assert.ok(Math.abs(h - 48) < 2, "holiday tomorrow: 48 hours, got " + h);
  assert.ok(Math.abs((await hoursToDue("critical")) - 4) < 0.1, "critical ignores holidays");

  // Validation
  await call("PUT", "/api/settings", { businessHours: { ...bh, holidays: [{ date: "tomorrow", name: "x" }] } }, 400);

  // Survives a restart
  child.kill(); await once(child, "exit");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  assert.equal((await call("GET", "/api/settings")).businessHours.holidays[0].name, "Test day");
  console.log("holidays: all checks passed");
} finally { child?.kill(); }
