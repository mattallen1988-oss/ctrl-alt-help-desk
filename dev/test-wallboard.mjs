// npm run build && node dev/test-wallboard.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15290, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "wallboard-"));
let child, token;
const call = async (method, url, body, tok = token, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${url} ${r.status} ${t.slice(0, 160)}`); return t ? JSON.parse(t) : null;
};
const mk = (o) => call("POST", "/api/tickets", { description: "", priority: "normal", type: "incident", category: "Other", requesterName: "Secret Person", requesterEmail: "secret.person@example.gov", phone: "910-555-0100", department: "Human Resources", workShift: "Day", ...o }, token, 201);
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" }, null)).token;

  await call("GET", "/api/wallboard", undefined, null, 401);
  let w = await call("GET", "/api/wallboard");
  assert.equal(w.counts.open, 0); assert.deepEqual(w.attention, []);

  const low = await mk({ subject: "Low thing", priority: "low" });
  const crit = await mk({ subject: "Server down", priority: "critical" });
  const rms = await mk({ subject: "RMS login for Jane Doe fails", priority: "normal" });
  await call("PUT", `/api/tickets/${rms.id}/cjis`, { flagged: true, system: "RMS" });
  w = await call("GET", "/api/wallboard");
  assert.equal(w.counts.open, 3); assert.equal(w.counts.unassigned, 3); assert.equal(w.counts.urgent, 1); assert.equal(w.counts.createdToday, 3);
  assert.equal(w.attention[0].id, crit.id, "critical first");
  assert.equal(w.attention.find((t) => t.id === rms.id).subject, "Restricted ticket", "CJIS ticket text is hidden");
  assert.ok(w.attention.some((t) => t.subject === "Low thing"));
  const json = JSON.stringify(w);
  assert.ok(!json.includes("secret.person") && !json.includes("Secret Person") && !json.includes("910-555"), "no requester details");
  const hidden = await call("GET", "/api/wallboard?subjects=0");
  assert.ok(hidden.attention.every((t) => t.subject === ""), "subjects can be hidden");

  await call("PATCH", `/api/tickets/${low.id}`, { status: "resolved" });
  w = await call("GET", "/api/wallboard");
  assert.equal(w.counts.open, 2); assert.equal(w.counts.resolvedToday, 1);
  console.log("wallboard tests passed");
} finally { if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; } }
process.exit(0);
