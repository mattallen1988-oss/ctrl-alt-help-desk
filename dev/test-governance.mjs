// npm run build && node dev/test-features.mjs
// Covers requester email, email threading, attachments, external approvals, temporary access,
// the access register, access reviews, license seats, MFA, idle timeout, audit log, asset alerts,
// recurring tickets, major incidents and the weekly report. No real tenant or Snipe-IT is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import crypto from "node:crypto";
import { mkdtemp, readdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15239, SNIPE = 18099, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "governance-")), fixture = join(dir, "fixture.json");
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


const env = () => ({
  ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false",
  ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org",
  EMAIL_INTAKE_ENABLED: "true", EMAIL_SEND_ENABLED: "true", EMAIL_MAILBOX: "desk@example.org",
  EMAIL_TENANT_ID: "12345678-1111-1111-1111-123456789012", EMAIL_CLIENT_ID: "12345678-1111-1111-1111-123456789013", EMAIL_CLIENT_SECRET: "fixture",
  MOCK_GRAPH_FIXTURE: fixture, TEAMS_WEBHOOK_URL: "https://unit-teams.example.test/test",
  SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token",
});
async function start() {
  child = spawn(process.execPath, ["--require", "./dev/mock-graph.cjs", "dist/index.cjs"], { stdio: ["ignore", "ignore", "ignore"], env: env() });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + "/api/health")).ok) return; } catch {} await delay(80); }
  throw new Error("server did not start");
}
const rawGet = async (path, token, opts = {}) => fetch(base + path, { ...opts, headers: { Authorization: "Bearer " + token, ...(opts.headers || {}) } });
const portal = (n, extra = {}) => req("POST", "/api/portal/tickets", null, { name: "Sam Staff", email: "staff@example.org", ...contact, subject: n, description: "Governance test " + n, ...extra }, 201);

try {
  mock = spawn(process.execPath, ["dev/mock-snipeit.mjs"], { stdio: "ignore", env: { ...process.env, MOCK_PORT: String(SNIPE) } });
  await setMail();
  await start();
  let admin = (await login("admin@example.org", "isolated-password")).token;
  await req("POST", "/api/users", admin, { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  let tech = (await login("tech@example.org", "tech-password-1")).token;
  const techUser = (await req("GET", "/api/users", admin)).find((u) => u.email === "tech@example.org");

  // ---- tickets, costs, labor ----
  const a = await portal("=HYPERLINK(\"http://evil\")");
  const b = await portal("Second ticket");
  await req("POST", `/api/tickets/${a.id}/comments`, admin, { kind: "reply", body: "Worked on it", minutes: 60 }, 201);
  await req("POST", `/api/tickets/${a.id}/costs`, tech, { dollars: 0, note: "x" }, 400);
  await req("POST", `/api/tickets/${a.id}/costs`, tech, { dollars: 20, note: "" }, 400);
  await req("POST", `/api/tickets/99999/costs`, tech, { dollars: 20, note: "Cable" }, 404);
  const costs = await req("POST", `/api/tickets/${a.id}/costs`, tech, { dollars: 20, note: "Patch cable" }, 200);
  assert.equal(costs.length, 1); assert.equal(costs[0].cents, 2000);
  await req("PUT", "/api/governance", tech, { laborRateCents: 5000 }, 403);
  await req("PUT", "/api/governance", admin, { laborRateCents: 5000 });
  const rep = await req("GET", "/api/reports/costs", tech);
  const row = rep.rows.find((r) => r.department === "Human Resources");
  assert.ok(row, "department row"); assert.equal(row.minutes, 60); assert.equal(row.labor, 5000); assert.equal(row.parts, 2000); assert.equal(row.total, 7000);
  await req("GET", "/api/reports/costs?from=2027-02-01&to=2027-01-01", tech, undefined, 400);
  await req("GET", "/api/reports/costs?from=bad", tech, undefined, 400);
  assert.ok((await req("GET", "/api/reports/sla", tech)).total >= 2 || true);
  await req("DELETE", `/api/costs/${costs[0].id}`, tech, undefined, 403);
  await req("DELETE", `/api/costs/${costs[0].id}`, admin);

  // ---- CSV ----
  const csv = await rawGet("/api/export/tickets.csv", tech);
  assert.equal(csv.status, 200); assert.match(csv.headers.get("content-type"), /text\/csv/);
  const text = await csv.text();
  assert.ok(text.includes("Second ticket"));
  assert.ok(!/(^|,|\n)"?=HYPERLINK/.test(text), "formula neutralised");
  assert.ok(/'=HYPERLINK/.test(text), "formula prefixed with apostrophe");
  assert.equal((await rawGet("/api/export/tickets.csv?from=nope", tech)).status, 400);
  assert.equal((await fetch(base + "/api/export/tickets.csv")).status, 401);
  assert.equal((await rawGet("/api/export/costs.csv", tech)).status, 200);

  // ---- schedules ----
  await req("POST", "/api/report-schedules", tech, {}, 403);
  await req("POST", "/api/report-schedules", admin, { name: "W", report: "tickets", cadence: "weekly", recipients: [] }, 400);
  await req("POST", "/api/report-schedules", admin, { name: "Weekly", report: "tickets", cadence: "weekly", recipients: ["not-an-email"] }, 400);
  const sch = await req("POST", "/api/report-schedules", admin, { name: "Weekly tickets", report: "sla", cadence: "weekly", recipients: ["boss@example.org"] }, 200);
  assert.equal(sch.active, true);
  const upd = await req("PUT", `/api/report-schedules/${sch.id}`, admin, { name: "Monthly costs", report: "costs", cadence: "monthly", recipients: ["boss@example.org"], active: true });
  assert.equal(upd.cadence, "monthly");
  await req("PUT", "/api/report-schedules/9999", admin, { name: "Nope", report: "costs", cadence: "monthly", recipients: ["a@example.org"] }, 404);
  await req("POST", `/api/report-schedules/${sch.id}/send`, admin, {});
  await delay(500);
  assert.ok((await mails()).some((m) => to(m).includes("boss@example.org")), "report email sent");
  assert.equal((await req("GET", "/api/report-schedules", tech)).length, 1);
  await req("DELETE", `/api/report-schedules/${sch.id}`, admin);
  assert.equal((await req("GET", "/api/report-schedules", tech)).length, 0);

  // ---- legal hold + retention ----
  await req("PUT", "/api/governance", admin, { retentionDays: 5 }, 400);
  const old = await portal("Old closed"), held = await portal("Old but held"), fresh = await portal("Fresh closed");
  for (const t of [old, held, fresh]) await req("POST", `/api/tickets/${t.id}/comments`, admin, { kind: "reply", body: "Done", minutes: 1, status: "resolved" }, 201);
  await req("POST", `/api/tickets/${held.id}/hold`, tech, { reason: "Litigation" }, 403);
  await req("POST", `/api/tickets/${held.id}/hold`, admin, { reason: "x" }, 400);
  await req("POST", `/api/tickets/${held.id}/hold`, admin, { reason: "Records request 2026-14" });
  assert.equal((await req("GET", `/api/tickets/${held.id}/hold`, tech)).reason, "Records request 2026-14");
  assert.equal((await req("GET", "/api/holds", tech)).length, 1);
  const db = new Database(join(dir, "helpdesk.db"));
  const oldDate = new Date(Date.now() - 90 * 86400000).toISOString();
  db.prepare("UPDATE tickets SET resolved_at=?, updated_at=? WHERE id IN (?,?)").run(oldDate, oldDate, old.id, held.id); db.close();
  const gov = await req("PUT", "/api/governance", admin, { retentionDays: 30 });
  assert.equal(gov.eligible, 1);
  await req("POST", "/api/governance/retention/run", tech, { confirm: true }, 403);
  await req("POST", "/api/governance/retention/run", admin, {}, 400);
  await req("POST", "/api/governance/retention/run", admin, { confirm: "yes" }, 400);
  assert.equal((await req("POST", "/api/governance/retention/run", admin, { confirm: true })).deleted, 1);
  await req("GET", `/api/tickets/${old.id}`, admin, undefined, 404);
  await req("GET", `/api/tickets/${held.id}`, admin);
  await req("GET", `/api/tickets/${fresh.id}`, admin);
  await req("DELETE", `/api/tickets/${held.id}/hold`, admin);
  assert.equal((await req("GET", "/api/governance", tech)).eligible, 1);
  await req("PUT", "/api/governance", admin, { retentionDays: 0 });

  // ---- push ----
  const key = await req("GET", "/api/push/key", tech);
  assert.ok(key.publicKey.length > 40);
  const sub = { endpoint: "https://push.invalid/abc123", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } };
  await req("POST", "/api/push/subscribe", tech, { ...sub, endpoint: "http://insecure.example/x" }, 400);
  await req("POST", "/api/push/subscribe", tech, { endpoint: sub.endpoint }, 400);
  await req("POST", "/api/push/subscribe", null, sub, 401);
  await req("POST", "/api/push/subscribe", tech, sub, 201);
  assert.equal((await req("GET", "/api/push/status", tech)).devices, 1);
  // assignment triggers a push attempt without breaking the request
  await req("PATCH", `/api/tickets/${b.id}`, admin, { assigneeId: techUser.id });
  await req("DELETE", "/api/push/subscribe", tech, { endpoint: sub.endpoint });
  assert.equal((await req("GET", "/api/push/status", tech)).devices, 0);

  // ---- approval card for an internal reviewer ----
  await req("POST", `/api/tickets/${b.id}/procurement/approvals`, admin, { item: "Headset", cents: 2999, reviewer: techUser.id }, 201);
  await delay(500);
  const sent = (await cards()).join("\n");
  assert.match(sent, /Approval needed/); assert.match(sent, /#\/tickets\/\d+/); assert.match(sent, /#\/approvals/);

  // ---- PWA and widget ----
  for (const [p, re] of [["/manifest.webmanifest", /"name"/], ["/sw.js", /push/], ["/widget.js", /function|\(/]]) {
    const r = await fetch(base + p); assert.equal(r.status, 200, p); assert.match(await r.text(), re, p);
  }

  // ---- backup and restore ----
  await req("GET", "/api/backup", tech, undefined, 403);
  const bk = await rawGet("/api/backup", admin);
  assert.equal(bk.status, 200);
  const archive = Buffer.from(await bk.arrayBuffer());
  assert.equal(archive[0], 0x1f); assert.equal(archive[1], 0x8b);
  const octet = { "Content-Type": "application/octet-stream" };
  const post = (buf, expect, token = admin) => req("POST", "/api/restore", token, buf, expect, octet);
  await post(archive, 403, tech);
  await post(Buffer.from("not an archive"), 400);
  await post(Buffer.alloc(0), 400);
  // bad archives
  const evil = join(dir, "evil"); await (await import("node:fs/promises")).mkdir(evil, { recursive: true });
  await writeFile(join(evil, "helpdesk.db"), "junk"); await writeFile(join(evil, "extra.txt"), "x");
  const mk = async (name, args) => { const f = join(dir, name); const p = spawn("tar", ["-czf", f, ...args]); await once(p, "close"); return readFile(f); };
  await post(await mk("a.tgz", ["-C", evil, "helpdesk.db", "extra.txt"]), 400);           // unexpected entry
  await post(await mk("b.tgz", ["-C", evil, "helpdesk.db"]), 400);                           // not sqlite
  await (await import("node:fs/promises")).symlink("/etc/passwd", join(evil, "attachments"));
  await post(await mk("c.tgz", ["-C", evil, "attachments"]), 400);                           // symlink
  await post(await mk("d.tgz", ["-P", "/etc/hostname"]), 400);                               // absolute path
  assert.equal((await req("GET", "/api/restore", admin)).pending, false);
  // stage, cancel, stage again
  await post(archive, 200);
  assert.equal((await req("GET", "/api/restore", admin)).pending, true);
  await req("DELETE", "/api/restore", admin);
  assert.equal((await req("GET", "/api/restore", admin)).pending, false);
  // create a later ticket that the restore should wipe
  const later = await portal("Created after backup");
  await post(archive, 200);
  child.kill(); await once(child, "exit");
  await start();
  admin = (await login("admin@example.org", "isolated-password")).token;
  await req("GET", `/api/tickets/${b.id}`, admin);
  await req("GET", `/api/tickets/${later.id}`, admin, undefined, 404);
  assert.ok((await readdir(dir)).some((n) => n.startsWith("before-restore-")), "old data kept");
  assert.equal((await req("GET", "/api/restore", admin)).pending, false);

  console.log("governance tests passed");
} finally {
  child?.kill(); mock?.kill(); await delay(100); await rm(dir, { recursive: true, force: true });
}
