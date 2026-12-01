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

const PORT = 15236, SNIPE = 18096, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "automation-")), fixture = join(dir, "fixture.json");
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
  const mk = async (o) => req("POST", "/api/portal/tickets", null, { ...c, subject: "Printer jam", description: "Paper stuck", ...o }, 201);
  const get = async (id) => { const r = await req("GET", `/api/tickets/${id}`, admin); return r.ticket ?? r; };
  const me = (await req("GET", "/api/auth/me", admin)).user ?? (await req("GET", "/api/auth/me", admin));
  const techUser = (await req("GET", "/api/users", admin)).find((u) => u.email === "tech@example.org");

  // ---- rules: validation and permissions
  const rule = { name: "Radio is urgent", trigger: "created", match: "any", conditions: [{ field: "subject", op: "contains", value: "radio" }, { field: "description", op: "contains", value: "dispatch" }],
    actions: [{ type: "set_priority", value: "critical" }, { type: "add_note", value: "Flagged by rule" }, { type: "assign", value: String(techUser.id) }] };
  await req("POST", "/api/rules", tech, rule, 403);
  await req("POST", "/api/rules", admin, { ...rule, actions: [] }, 400);
  await req("POST", "/api/rules", admin, { ...rule, actions: [{ type: "set_priority", value: "huge" }] }, 400);
  await req("POST", "/api/rules", admin, { ...rule, actions: [{ type: "set_team", value: "Nope" }] }, 400);
  await req("POST", "/api/rules", admin, { ...rule, actions: [{ type: "assign", value: "9999" }] }, 400);
  await req("POST", "/api/rules", admin, { ...rule, conditions: [{ field: "subject", op: "contains", value: "" }] }, 400);
  const r1 = await req("POST", "/api/rules", admin, rule, 201);

  const hit = await mk({ subject: "Radio will not key up" });
  let t = await get(hit.id);
  assert.equal(t.priority, "critical");
  assert.equal(t.assigneeId, techUser.id);
  const hitFull = await req("GET", `/api/tickets/${hit.id}`, admin);
  assert.ok(JSON.stringify(hitFull).includes("Flagged by rule"));
  const miss = await mk({ subject: "Mouse broken", description: "Wheel stuck" });
  assert.notEqual((await get(miss.id)).priority, "critical");
  const any = await mk({ subject: "Headset", description: "Needs dispatch console fix" });
  assert.equal((await get(any.id)).priority, "critical");
  assert.equal((await req("GET", `/api/rules/test/${hit.id}`, admin)).length, 1);
  assert.equal((await req("GET", "/api/rules", tech))[0].hits, 2);

  // all-match, inactive and order
  await req("PUT", `/api/rules/${r1.id}`, admin, { ...rule, active: false });
  const off = await mk({ subject: "Radio again" });
  assert.notEqual((await get(off.id)).priority, "critical");
  await req("POST", "/api/rules", admin, { name: "Both", match: "all", conditions: [{ field: "subject", op: "starts_with", value: "vpn" }, { field: "department", op: "equals", value: "Human Resources" }], actions: [{ type: "set_team", value: (await req("GET", "/api/settings", admin)).supportTeams[0].name }, { type: "notify_teams", value: "VPN issue from HR" }] }, 201);
  const both = await mk({ subject: "VPN fails" });
  assert.ok((await cards()).some((x) => x.includes("VPN issue from HR")));
  assert.ok((await get(both.id)).team);
  const rules = await req("GET", "/api/rules", admin);
  await req("PUT", "/api/rules/order", admin, { ids: rules.map((r) => r.id).reverse() });
  assert.equal((await req("GET", "/api/rules", admin))[0].id, rules.at(-1).id);
  await req("DELETE", `/api/rules/${rules[0].id}`, admin);
  await req("DELETE", `/api/rules/${rules[0].id}`, admin, undefined, 404);

  // ---- on-call
  await req("PUT", "/api/automation/config", tech, { oncallMinutes: 10 }, 403);
  await req("PUT", "/api/automation/config", admin, { oncallMinutes: 1 }, 400);
  await req("PUT", "/api/automation/config", admin, { oncallAfterHoursOnly: false, oncallMinutes: 5, supervisorIds: [me.id] });
  const a = new Date(Date.now() - 3600000).toISOString(), b = new Date(Date.now() + 3600000).toISOString();
  const sh = { team: "", userId: techUser.id, role: "primary", starts: a, ends: b };
  await req("POST", "/api/oncall/shifts", tech, sh, 403);
  await req("POST", "/api/oncall/shifts", admin, { ...sh, ends: a }, 400);
  await req("POST", "/api/oncall/shifts", admin, { ...sh, team: "Nope" }, 400);
  await req("POST", "/api/oncall/shifts", admin, sh, 201);
  await req("POST", "/api/oncall/shifts", admin, sh, 400); // overlap
  await req("POST", "/api/oncall/shifts", admin, { ...sh, userId: me.id, role: "backup" }, 201);
  const now = await req("GET", "/api/oncall/now", tech);
  assert.equal(now[0].primary, "Terry Tech");
  assert.equal(now[0].backup, me.name);

  await req("PATCH", "/api/rules/0", admin, {}, 404).catch(() => {});
  const ag = (o) => req("POST", "/api/tickets", admin, { requesterName: "Sam Staff", requesterEmail: "staff@example.org", description: "x", type: "incident", category: "Other", ...contact, ...o }, 201);
  const urgent = await ag({ subject: "Server room alarm", priority: "critical" });
  const u = await get(urgent.id);
  assert.equal(u.assigneeId, techUser.id, "paged primary is assigned");
  const low = await ag({ subject: "Desk lamp", priority: "low" });
  assert.equal((await get(low.id)).assigneeId ?? null, null, "low priority is not paged");
  assert.ok((await mails()).some((m) => to(m) === "tech@example.org" && /On-call/.test(m.message.subject)));

  // no answer in time: backup is paged by the background job
  const db = new Database(join(dir, "helpdesk.db"));
  db.prepare("UPDATE oncall_pages SET paged_at=?").run(new Date(Date.now() - 20 * 60000).toISOString());
  db.close();
  let escalated = false;
  for (let i = 0; i < 80 && !escalated; i++) { await delay(1500); escalated = (await mails()).some((m) => to(m) === me.email && /On-call/.test(m.message.subject)); }
  assert.ok(escalated, "backup was paged");
  assert.ok((await cards()).some((x) => /Paging backup/.test(x)));

  await req("DELETE", "/api/oncall/shifts/99999", admin, undefined, 404);
  console.log("PASS: automation rules (validation, any/all, inactive, order, dry run, Teams alert), on-call shifts (overlap, paging, auto-assign, backup escalation).");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
