// npm run build && node dev/test-change-reports.mjs
// Emergency changes, CAB agenda, outcomes, maintenance link, known errors, auditor role and the monthly report.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15352, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "chg-"));
let child;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
const hours = (n) => new Date(Date.now() + n * 3600000).toISOString();
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const login = async (email, password) => (await call(null, "POST", "/api/auth/login", { email, password })).token;
  const admin = await login("admin@example.org", "isolated-password");
  await call(admin, "POST", "/api/users", { email: "audit@example.org", name: "Ann Auditor", password: "audit-password-1", role: "auditor" }, 201);
  const aud = await login("audit@example.org", "audit-password-1");

  // Emergency change
  const base1 = { risk: "high", rollback: "Restore the firewall backup", starts: hours(1), ends: hours(3), kind: "emergency" };
  await call(admin, "POST", "/api/changes", { ...base1, title: "Patch the firewall now", description: "" }, 400);
  const e = await call(admin, "POST", "/api/changes", { ...base1, title: "Patch the firewall now", description: "Actively exploited vulnerability" }, 201);
  assert.equal(e.kind, "emergency");
  await call(admin, "POST", `/api/changes/${e.id}/submit`);
  await call(admin, "POST", `/api/changes/${e.id}/decision`, { approve: true }, 400); // needs a note
  await call(admin, "POST", `/api/changes/${e.id}/decision`, { approve: true, note: "Approved by phone, vendor advisory" }); // requester may approve an emergency
  const n = await call(admin, "POST", "/api/changes", { title: "Routine update", description: "", risk: "low", starts: hours(30), ends: hours(31) }, 201);
  await call(admin, "POST", `/api/changes/${n.id}/submit`);

  // CAB agenda
  const cab = await call(admin, "GET", "/api/changes/cab");
  assert.equal(cab.awaiting.length, 1); assert.equal(cab.upcoming.length, 1);
  assert.ok(cab.text.includes("Routine update") && cab.text.includes("[EMERGENCY]"));

  // Outcome required to close
  await call(admin, "POST", `/api/changes/${e.id}/status`, { status: "completed" }, 400);
  await call(admin, "POST", `/api/changes/${e.id}/status`, { status: "completed", outcome: "issues" }, 400);
  const closed = await call(admin, "POST", `/api/changes/${e.id}/status`, { status: "completed", outcome: "issues", reviewNote: "VPN dropped for ten minutes" });
  assert.equal(closed.outcome, "issues");

  // Maintenance window from an approved change
  await call(admin, "POST", `/api/changes/${n.id}/maintenance`, null, 409); // only approved
  await call(admin, "POST", `/api/changes/${n.id}/decision`, { approve: true });
  const pub = await call(admin, "POST", `/api/changes/${n.id}/maintenance`);
  assert.ok(pub.maintenanceId);
  assert.ok((await call(admin, "GET", "/api/maintenance")).some((w) => w.title === "Routine update"));
  await call(admin, "POST", `/api/changes/${n.id}/maintenance`, null, 409);

  // Known error, KB draft, ticket banner data
  const t = await call(admin, "POST", "/api/tickets", { subject: "Printer offline", description: "x", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Finance", workShift: "Day" }, 201);
  const p = await call(admin, "POST", "/api/problems", { title: "Printer drops off the network", ticketIds: [t.id] }, 201);
  await call(admin, "POST", `/api/problems/${p.id}/publish-kb`, null, 400); // no workaround yet
  await call(admin, "PUT", `/api/problems/${p.id}`, { title: p.title, status: "known_error", workaround: "Power cycle the printer" });
  const ke = await call(admin, "GET", "/api/known-errors");
  assert.equal(ke.length, 1);
  const tp = await call(admin, "GET", `/api/tickets/${t.id}/problems`);
  assert.equal(tp[0].workaround, "Power cycle the printer");
  const kb = await call(admin, "POST", `/api/problems/${p.id}/publish-kb`);
  assert.ok(kb.kbArticleId);
  await call(admin, "POST", `/api/problems/${p.id}/publish-kb`, null, 409);

  // Auditor: reports yes, tickets no
  const rep = await call(aud, "GET", "/api/reports/council");
  assert.equal(rep.tickets.created, 1);
  assert.equal(rep.changes.emergency, 1); assert.equal(rep.changes.withIssues, 1);
  assert.ok(!JSON.stringify(rep).includes("Printer offline"), "no ticket subjects");
  const csv = await call(aud, "GET", "/api/reports/council.csv");
  assert.ok(csv.startsWith('"Section"'));
  await call(aud, "GET", "/api/tickets", null, 403);
  await call(aud, "GET", `/api/tickets/${t.id}`, null, 403);
  await call(aud, "GET", "/api/export/tickets.csv", null, 403);
  const mgr = await call(aud, "GET", "/api/reports/manager");
  assert.equal(mgr.backlog.oldest.length, 0, "auditor sees no ticket subjects");
  assert.ok((await call(admin, "GET", "/api/reports/manager")).backlog.oldest.length > 0);
  await call(admin, "GET", "/api/reports/council?month=2020-02");
  console.log("change and report tests passed");
} finally { child?.kill(); }
