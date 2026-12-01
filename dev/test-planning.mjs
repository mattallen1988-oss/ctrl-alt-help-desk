// npm run build && node dev/test-planning.mjs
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

const PORT = 15241, SNIPE = 18101, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "planning-")), fixture = join(dir, "fixture.json");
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

  const proj = await req("POST", "/api/projects", tech, { name: "Courthouse Wi-Fi", targetDate: "2027-06-30", startDate: "2027-01-04", budgetDollars: 5000, ownerId: techId }, 201);
  assert.equal(proj.startDate, "2027-01-04"); assert.equal(proj.budgetCents, 500000);
  await req("POST", "/api/projects", tech, { name: "Backwards", startDate: "2027-05-01", targetDate: "2027-04-01" }, 400);
  await req("PUT", `/api/projects/${proj.id}`, tech, { name: "Courthouse Wi-Fi", targetDate: "2027-01-01", startDate: "2027-02-01" }, 400);
  // an older client that leaves out the new fields must not wipe them
  const kept = await req("PUT", `/api/projects/${proj.id}`, tech, { name: "Courthouse Wi-Fi", targetDate: "2027-06-30" });
  assert.equal(kept.startDate, "2027-01-04"); assert.equal(kept.budgetCents, 500000);

  const T = (b) => req("POST", `/api/projects/${proj.id}/tasks`, tech, b, 201);
  let r = await T({ title: "Site survey", start: "2027-01-04", due: "2027-01-08" });
  const survey = r.tasks.at(-1);
  await req("POST", `/api/projects/${proj.id}/tasks`, tech, { title: "Bad dates", start: "2027-02-10", due: "2027-02-01" }, 400);
  await req("POST", `/api/projects/${proj.id}/tasks`, tech, { title: "Bad dep", dependsOn: 99999 }, 400);
  r = await T({ title: "Install access points", start: "2027-01-05", due: "2027-01-12", dependsOn: survey.id });
  const install = r.tasks.at(-1);
  assert.equal(install.start, "2027-01-08", "start pulled forward to the end of its predecessor");
  assert.equal(install.due, "2027-01-15", "length kept when shifted");
  r = await T({ title: "Test coverage", start: "2027-01-15", due: "2027-01-19", dependsOn: install.id });
  const test = r.tasks.at(-1);
  // loops and self-dependency are refused
  await req("PUT", `/api/projects/${proj.id}/tasks/${survey.id}`, tech, { title: "Site survey", dependsOn: test.id }, 400);
  await req("PUT", `/api/projects/${proj.id}/tasks/${survey.id}`, tech, { title: "Site survey", dependsOn: survey.id }, 400);
  // slipping the survey pushes both dependents later and posts a private update
  r = await req("PUT", `/api/projects/${proj.id}/tasks/${survey.id}`, tech, { title: "Site survey", start: "2027-01-04", due: "2027-01-12", pct: 50 });
  const byId = (d, id) => d.tasks.find((t) => t.id === id);
  assert.equal(byId(r, install.id).start, "2027-01-12"); assert.equal(byId(r, install.id).due, "2027-01-19");
  assert.equal(byId(r, test.id).start, "2027-01-19"); assert.equal(byId(r, test.id).due, "2027-01-23");
  assert.ok(r.updates.some((u) => /Schedule slipped/.test(u.body) && !u.public), "slip recorded as a private update");
  assert.equal(byId(r, survey.id).pct, 50);
  // an older client (title, due, done only) keeps start and dependency
  r = await req("PUT", `/api/projects/${proj.id}/tasks/${install.id}`, tech, { title: "Install access points", assigneeId: techId, due: "2027-01-19", done: false });
  assert.equal(byId(r, install.id).start, "2027-01-12"); assert.equal(byId(r, install.id).dependsOn, survey.id);
  // finishing forces 100 percent; progress averages the tasks
  r = await req("PUT", `/api/projects/${proj.id}/tasks/${survey.id}`, tech, { title: "Site survey", done: true });
  assert.equal(byId(r, survey.id).pct, 100); assert.equal(r.progress, 33);
  // deleting a task clears the dependency pointing at it
  r = await req("DELETE", `/api/projects/${proj.id}/tasks/${survey.id}`, tech);
  assert.equal(byId(r, install.id).dependsOn, null);

  const tl = await req("GET", "/api/projects/timeline", tech);
  const mine = tl.find((p) => p.id === proj.id); assert.equal(mine.tasks.length, 2);
  assert.equal((await req("GET", "/api/projects/timeline?department=Nowhere", tech)).length, 0);
  await req("GET", "/api/projects/timeline", null, undefined, 401);

  // ---- budgets
  const fyNow = (await req("GET", "/api/budgets", tech)).currentFy;
  assert.equal((await req("GET", "/api/budgets", tech)).startMonth, 7);
  await req("PUT", "/api/budgets", tech, { fy: 2027, department: "Human Resources", category: "all", dollars: 1000 }, 403);
  await req("PUT", "/api/budgets", admin, { fy: 1999, department: "Human Resources", dollars: 5 }, 400);
  await req("PUT", "/api/budgets", admin, { fy: 2027, department: "", dollars: 5 }, 400);
  await req("PUT", "/api/budgets", admin, { fy: fyNow, department: "Human Resources", category: "all", dollars: 1000 });
  await req("PUT", "/api/budgets", admin, { fy: fyNow, department: "Human Resources", category: "hardware", dollars: 600 });
  await req("PUT", "/api/budgets/settings", tech, { startMonth: 1 }, 403);
  await req("PUT", "/api/budgets/settings", admin, { startMonth: 13 }, 400);

  const tk = await mk({ subject: "Replace access point", department: "Human Resources" });
  await req("POST", `/api/projects/${proj.id}/tickets`, tech, { ticketId: tk.id });
  await req("POST", `/api/tickets/${tk.id}/costs`, tech, { dollars: 450, note: "Access point", category: "hardware" });
  await req("POST", `/api/tickets/${tk.id}/costs`, tech, { dollars: 100, note: "Licence", category: "bogus" }, 400);
  await req("POST", `/api/tickets/${tk.id}/costs`, tech, { dollars: 100, note: "Licence" });
  let pb = await req("GET", `/api/projects/${proj.id}/budget`, tech);
  assert.equal(pb.spent, 55000); assert.equal(pb.level, "ok"); assert.equal(pb.byCategory.hardware.spent, 45000);
  let bt = await req("GET", `/api/budgets?fy=${fyNow}`, tech);
  let hr = bt.rows.find((x) => x.department === "Human Resources");
  assert.equal(hr.planned, 100000); assert.equal(hr.spent, 55000); assert.equal(hr.remaining, 45000);
  assert.equal(hr.lines.find((l) => l.category === "hardware").spent, 45000);

  // purchase approval warns when it would go over, and does not block
  const pbase = `/api/tickets/${tk.id}/procurement`;
  await req("POST", pbase + "/approvals", admin, { kind: "purchase", item: "Switch", cents: 700000, reviewer: techId }, 201);
  const ap = (await req("GET", pbase, admin)).approvals.find((a) => a.item === "Switch");
  const view = await req("GET", pbase, admin);
  const warn = view.approvals.find((a) => a.id === ap.id).budgetWarnings;
  assert.equal(warn.length, 2, JSON.stringify(warn));
  assert.ok(warn.some((w) => /Courthouse Wi-Fi/.test(w)) && warn.some((w) => /Human Resources/.test(w)));
  const inbox = await req("GET", "/api/approval-inbox", tech);
  assert.equal(inbox.find((a) => a.id === ap.id).budgetWarnings.length, 2);
  await req("POST", pbase + "/approvals", admin, { kind: "purchase", item: "Cable", cents: 1000, reviewer: techId }, 201);
  const small = (await req("GET", pbase, admin)).approvals.find((a) => a.item === "Cable");
  assert.equal((await req("GET", pbase, admin)).approvals.find((a) => a.id === small.id).budgetWarnings.length, 0);

  // approving counts as committed and tips the project over
  await req("POST", `${pbase}/approvals/${ap.id}/decision`, tech, { status: "Approved", reason: "Needed" });
  pb = await req("GET", `/api/projects/${proj.id}/budget`, tech);
  // the $100 licence already recorded in the same category is netted off the $7,000 approval
  assert.equal(pb.committed, 690000); assert.equal(pb.level, "over"); assert.ok(pb.remaining < 0);

  // fiscal year maths
  await req("PUT", "/api/budgets/settings", admin, { startMonth: 1 });
  bt = await req("GET", "/api/budgets?fy=2027", tech); assert.equal(bt.start, "2027-01-01"); assert.equal(bt.end, "2027-12-31");
  await req("PUT", "/api/budgets/settings", admin, { startMonth: 7 });
  bt = await req("GET", "/api/budgets?fy=2027", tech); assert.equal(bt.start, "2026-07-01"); assert.equal(bt.end, "2027-06-30");
  await req("GET", "/api/budgets?fy=abc", tech, undefined, 400);

  const csvRes = await fetch(base + `/api/export/budgets.csv?fy=${fyNow}`, { headers: { Authorization: "Bearer " + tech } });
  const csv = await csvRes.text();
  assert.equal(csvRes.status, 200); assert.match(csv, /Human Resources,All categories/);
  await req("PUT", "/api/budgets", admin, { fy: fyNow, department: "Human Resources", category: "hardware", dollars: 0 });
  assert.equal((await req("GET", `/api/budgets?fy=${fyNow}`, tech)).rows.find((x) => x.department === "Human Resources").lines.find((l) => l.category === "hardware").planned, 0);

  // purchases carry a category, and a real cost on the same ticket and category replaces the commitment
  const svcLine = async () => (await req("GET", `/api/budgets?fy=${fyNow}`, tech)).rows.find((x) => x.department === "Human Resources").lines.find((l) => l.category === "services");
  await req("POST", pbase + "/approvals", admin, { kind: "purchase", item: "Bad", cents: 100, category: "bogus", reviewer: techId }, 400);
  const before = await svcLine();
  await req("POST", pbase + "/approvals", admin, { kind: "purchase", item: "Support renewal", cents: 30000, category: "services", reviewer: techId }, 201);
  const sr = (await req("GET", pbase, admin)).approvals.find((a) => a.item === "Support renewal");
  assert.equal(sr.category, "services");
  await req("POST", `${pbase}/approvals/${sr.id}/decision`, tech, { status: "Approved", reason: "ok" });
  const mid = await svcLine();
  assert.equal(mid.committed - before.committed, 30000, "services commitment counted in its own line");
  await req("POST", `/api/tickets/${tk.id}/costs`, tech, { dollars: 300, note: "Renewal invoice", category: "services" });
  const after = await svcLine();
  assert.equal(after.committed, before.committed, "commitment released once the real cost is recorded");
  assert.equal(after.spent - before.spent, 30000, "cost now counts as spent, not both");
  await req("POST", `/api/tickets/${tk.id}/costs`, tech, { dollars: 50, note: "Extra", category: "services" });
  assert.equal((await svcLine()).committed, before.committed, "extra cost never makes committed negative");

  // budget alert emails
  await req("PUT", "/api/budgets/settings", tech, { alertEmails: "x@example.org" }, 403);
  await req("PUT", "/api/budgets/settings", admin, { alertEmails: "not-an-email" }, 400);
  const saved = await req("PUT", "/api/budgets/settings", admin, { alertEmails: "finance@example.org, lead@example.org" });
  assert.equal(saved.alertEmails, "finance@example.org, lead@example.org");
  assert.equal((await req("GET", `/api/budgets?fy=${fyNow}`, tech)).alertEmails, "finance@example.org, lead@example.org");
  assert.equal((await req("GET", `/api/budgets?fy=${fyNow}`, tech)).startMonth, 7, "saving emails keeps the fiscal start month");
  let sent = false;
  for (let i = 0; i < 60 && !sent; i++) { await delay(1500); sent = (await mails()).some((m) => /Budget/.test(m.message.subject) && /finance@example.org/.test(to(m)) && /lead@example.org/.test(to(m))); }
  assert.ok(sent, "budget alert email reached the saved addresses");

  // 80 and 100 percent alerts reach Teams once
  let n = 0;
  for (let i = 0; i < 60 && n < 1; i++) { await delay(1500); n = (await cards()).filter((c) => /Budget/.test(c)).length; }
  assert.ok(n >= 1, "budget alert card sent");
  console.log("PASS: gantt dates, dependencies, slip cascade, loops, portfolio timeline, budgets (fiscal year, categories, purchase categories, netting, alert emails, project rollup, over-budget warnings, csv, alerts)");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
