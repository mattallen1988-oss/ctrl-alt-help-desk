// npm run build && node dev/test-features.mjs
// Covers requester email, email threading, attachments, external approvals, temporary access,
// the access register, access reviews, license seats, MFA, idle timeout, audit log, asset alerts,
// recurring tickets, major incidents and the weekly report. No real tenant or Snipe-IT is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import crypto from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15237, SNIPE = 18097, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "itsm-")), fixture = join(dir, "fixture.json");
let child, mock;
const contact = { phone: "910-555-0100", department: "Human Resources", workShift: "Day" };

async function setMail(first = [], attachments = {}) { await writeFile(fixture, JSON.stringify({ first, second: [], attachments })); }
const mails = async () => (existsSync(fixture + ".mail") ? (await readFile(fixture + ".mail", "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const cards = async () => (existsSync(fixture + ".cards") ? (await readFile(fixture + ".cards", "utf8")).trim().split("\n").filter(Boolean) : []);
const to = (m) => m.message.toRecipients.map((r) => r.emailAddress.address).join(",");

async function req(method, path, token, body, expect = 200, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(base + path, {
    method,
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  assert.equal(r.status, expect, `${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  return json;
}
const login = async (email, password, code) => req("POST", "/api/auth/login", null, { email, password, ...(code ? { code } : {}) });


const jar = {};
async function my(method, path, body, expect = 200, who = "a", headers = {}) {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(base + path, { method, headers: { ...(jar[who] ? { Cookie: jar[who] } : {}), ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const sc = r.headers.get("set-cookie");
  if (sc && /hd_req=[^;]+/.test(sc)) jar[who] = sc.match(/(?:__Host-)?hd_req=[^;]+/)[0];
  const text = await r.text(); let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  assert.equal(r.status, expect, `${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  return json;
}
const linkToken = async () => { const m = (await mails()).pop(); return m.message.body.content.match(/#\/my\/signin\/([A-Za-z0-9_-]+)/)[1]; };

try {
  mock = spawn(process.execPath, ["dev/mock-snipeit.mjs"], { stdio: "ignore", env: { ...process.env, MOCK_PORT: String(SNIPE) } });
  await setMail();
  child = spawn(process.execPath, ["--require", "./dev/mock-graph.cjs", "dist/index.cjs"], {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false",
      ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org",
      EMAIL_INTAKE_ENABLED: "true", EMAIL_SEND_ENABLED: "true", EMAIL_MAILBOX: "desk@example.org",
      EMAIL_TENANT_ID: "12345678-1111-1111-1111-123456789012", EMAIL_CLIENT_ID: "12345678-1111-1111-1111-123456789013", EMAIL_CLIENT_SECRET: "fixture",
      MOCK_GRAPH_FIXTURE: fixture, TEAMS_WEBHOOK_URL: "https://unit-teams.example.test/test",
      SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token",
    },
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await login("admin@example.org", "isolated-password")).token;
  await req("POST", "/api/users", admin, { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await login("tech@example.org", "tech-password-1")).token;

  const c = { name: "Sam Staff", email: "staff@example.org", ...contact };
  const get = async (id) => { const r = await req("GET", `/api/tickets/${id}`, admin); return r.ticket ?? r; };
  const mk = (o) => req("POST", "/api/portal/tickets", null, { ...c, subject: "Need a new kiosk", description: "Lobby kiosk for visitors", ...o }, 201);
  const users = await req("GET", "/api/users", admin);
  const techId = users.find((u) => u.email === "tech@example.org").id;
  const att = await req("POST", "/api/portal/tickets", null, { ...c, subject: "Kiosk plan", description: "Details" }, 201);

  // ---- projects
  const t = await mk({});
  await req("POST", `/api/tickets/${t.id}/convert-to-project`, admin, { name: "x" }, 400);
  await req("POST", `/api/tickets/${t.id}/convert-to-project`, admin, { name: "Lobby kiosk", targetDate: "2027-13-40" }, 400);
  await req("POST", `/api/tickets/${t.id}/convert-to-project`, admin, { name: "Lobby kiosk", ownerId: 9999 }, 400);
  const wf = (await req("GET", "/api/workflows", admin))[0];
  const p = await req("POST", `/api/tickets/${t.id}/convert-to-project`, admin, { name: "Lobby kiosk", ownerId: techId, targetDate: "2027-03-01", priority: "high", workflowId: wf.id }, 201);
  assert.equal(p.ownerName, "Terry Tech"); assert.equal(p.requesterEmail, "staff@example.org"); assert.equal(p.department, "Human Resources");
  assert.match(p.description, /Lobby kiosk/); assert.ok(p.tasks.length >= 1); assert.equal(p.sourceTicket, t.id); assert.equal(p.tickets[0].id, t.id);
  assert.equal((await get(t.id)).status, "closed");
  await req("POST", `/api/tickets/${t.id}/convert-to-project`, admin, { name: "Again" }, 409);
  assert.equal((await req("GET", `/api/tickets/${t.id}/project`, tech)).id, p.id);
  const kdb = new Database(join(dir, "helpdesk.db")); const key = kdb.prepare("SELECT access_key k FROM tickets WHERE id=?").get(t.id).k; kdb.close();
  // requester sees public progress only
  const task = p.tasks[0];
  await req("PUT", `/api/projects/${p.id}/tasks/${task.id}`, tech, { title: task.title, done: true }, 200);
  await req("POST", `/api/projects/${p.id}/updates`, tech, { body: "Internal budget note", public: false }, 201);
  await req("POST", `/api/projects/${p.id}/updates`, tech, { body: "Hardware ordered", public: true }, 201);
  const pv = await req("GET", `/api/portal/tickets/${t.id}/${key}/project`);
  assert.equal(pv.name, "Lobby kiosk"); assert.ok(pv.doneCount >= 1);
  assert.ok(pv.updates.some((u) => u.body === "Hardware ordered")); assert.ok(!JSON.stringify(pv).includes("Internal budget"));
  await req("GET", `/api/portal/tickets/${t.id}/wrongkey/project`, null, undefined, 404);
  assert.ok((await cards()).some((x) => x.includes("Hardware ordered")));
  const ext = await req("POST", `/api/projects/${p.id}/tasks`, tech, { title: "Install screen", assigneeId: techId, due: "2027-02-01" }, 201);
  await req("POST", `/api/projects/${p.id}/tasks`, tech, { title: "x" }, 400);
  await req("POST", `/api/projects/${p.id}/tickets`, tech, { ticketId: att.id });
  assert.equal((await req("GET", `/api/projects/${p.id}`, tech)).tickets.length, 2);
  await req("PUT", `/api/projects/${p.id}`, tech, { name: "Lobby kiosk", status: "active", priority: "high", ownerId: techId, targetDate: "2027-03-01" });
  await req("DELETE", `/api/projects/${p.id}`, tech, undefined, 403);
  await req("DELETE", `/api/projects/${p.id}`, admin);
  await req("GET", `/api/projects/${p.id}`, admin, undefined, 404);

  // ---- changes
  const d = (h) => new Date(Date.now() + h * 3600000).toISOString();
  const ch = { title: "Patch firewall", risk: "high", rollback: "Restore saved config", starts: d(48), ends: d(50) };
  await req("POST", "/api/changes", tech, { ...ch, rollback: "" }, 400);
  await req("POST", "/api/changes", tech, { ...ch, ends: d(40) }, 400);
  const c1 = await req("POST", "/api/changes", tech, ch, 201);
  await req("POST", `/api/changes/${c1.id}/decision`, admin, { approve: true }, 409);
  await req("POST", `/api/changes/${c1.id}/submit`, tech);
  await req("POST", `/api/changes/${c1.id}/decision`, tech, { approve: true }, 403);
  await req("POST", `/api/changes/${c1.id}/decision`, admin, { approve: false }, 400);
  const c2 = await req("POST", "/api/changes", admin, { ...ch, title: "Overlap", risk: "low", starts: d(49), ends: d(51) }, 201);
  await req("POST", `/api/changes/${c2.id}/submit`, admin);
  assert.equal((await req("GET", "/api/changes", admin)).find((x) => x.id === c2.id).conflicts[0].id, c1.id);
  await req("POST", `/api/changes/${c1.id}/decision`, admin, { approve: true });
  await req("PUT", `/api/changes/${c1.id}`, tech, ch, 409);
  await req("POST", `/api/changes/${c1.id}/status`, tech, { status: "completed", outcome: "successful" });
  await req("POST", `/api/changes/${c1.id}/status`, tech, { status: "scheduled" }, 409);

  // ---- problems
  const a = await mk({ subject: "Wifi drops" }), b = await mk({ subject: "Wifi slow" });
  const pr = await req("POST", "/api/problems", tech, { title: "AP firmware bug", ticketIds: [a.id, b.id] }, 201);
  await req("POST", "/api/problems", tech, { title: "Bad link", ticketIds: [99999] }, 400);
  assert.equal(pr.tickets.length, 2);
  await req("PUT", `/api/problems/${pr.id}`, tech, { title: "AP firmware bug", status: "known_error" }, 400);
  await req("PUT", `/api/problems/${pr.id}`, tech, { title: "AP firmware bug", status: "resolved" }, 400);
  await req("POST", `/api/problems/${pr.id}/resolve-tickets`, tech, {}, 409);
  await req("PUT", `/api/problems/${pr.id}`, tech, { title: "AP firmware bug", status: "resolved", rootCause: "Firmware 1.2 leaks memory" });
  assert.equal((await req("POST", `/api/problems/${pr.id}/resolve-tickets`, tech, {})).resolved, 2);
  assert.equal((await get(a.id)).status, "resolved");
  assert.equal((await req("GET", `/api/tickets/${a.id}/problems`, tech))[0].id, pr.id);

  // ---- contracts
  const soon = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const k = { vendor: "Acme", name: "Firewall support", kind: "support", renews: soon, costCents: 250000, noticeDays: 60, ownerId: techId };
  await req("POST", "/api/contracts", tech, k, 403);
  await req("POST", "/api/contracts", admin, { ...k, renews: "soon" }, 400);
  const ct = await req("POST", "/api/contracts", admin, k, 201);
  assert.ok(ct.daysLeft >= 19 && ct.daysLeft <= 21);
  let alerted = false;
  for (let i = 0; i < 40 && !alerted; i++) { await delay(1500); alerted = (await mails()).some((m) => to(m) === "tech@example.org" && /Renewal/.test(m.message.subject)); }
  assert.ok(alerted, "renewal alert was sent");
  await req("DELETE", `/api/contracts/${ct.id}`, admin);
  console.log("PASS: ticket to project (carry over, close, requester view, private notes), changes (risk, rollback, conflicts, approval), problems (link, resolve tickets) and contract renewal alerts.");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
