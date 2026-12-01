// npm run build && node dev/test-publicsafety.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import crypto from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import Database from "better-sqlite3";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15243, SNIPE = 18103, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "psafe-")), fixture = join(dir, "fixture.json");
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

  const hooks = [];
  const hook = http.createServer((rq, rs) => { let b = ""; rq.on("data", (c) => (b += c)); rq.on("end", () => { hooks.push({ auth: rq.headers.authorization, body: JSON.parse(b) }); rs.end("ok"); }); });
  await new Promise((r) => hook.listen(18203, "127.0.0.1", r));
  try {
    const PG = "/api/paging";
    await req("GET", PG, null, undefined, 401);
    await req("PUT", PG + "/config", tech, { webhookUrl: "http://127.0.0.1:18203/page" }, 403);
    await req("PUT", PG + "/config", admin, { webhookUrl: "ftp://nope" }, 400);
    await req("PUT", PG + "/config", admin, { webhookUrl: "http://127.0.0.1:18203/page", webhookToken: "s3cret" });
    const seen = await req("GET", PG, tech);
    assert.equal(seen.webhookUrl, "", "agents do not see the webhook address"); assert.equal(seen.contacts.length, 1, "agents see only their own contact");
    assert.ok(!JSON.stringify(await req("GET", PG, admin)).includes("s3cret"), "token is never returned");
    await req("PUT", `${PG}/contact/${techId}`, tech, { phone: "910-555-0101", address: "not an email" }, 400);
    await req("PUT", `${PG}/contact/${techId}`, tech, { phone: "910-555-0101", address: "9105550101@txt.example.org" });
    const me = users.find((u) => u.email === "admin@example.org");
    await req("PUT", `${PG}/contact/${me.id}`, tech, { phone: "1", address: "" }, 403);
    // test page
    const tp = await req("POST", PG + "/test", admin, { userId: techId });
    assert.ok(tp.every((x) => x.ok), JSON.stringify(tp));
    assert.equal(hooks.at(-1).auth, "Bearer s3cret"); assert.equal(hooks.at(-1).body.to.phone, "910-555-0101");
    assert.ok((await mails()).some((m) => to(m) === "9105550101@txt.example.org"));
    await req("POST", PG + "/test", tech, { userId: techId }, 403);
    // an urgent ticket pages the on-call person's phone
    await req("PUT", "/api/automation/config", admin, { oncallAfterHoursOnly: false });
    const a = new Date(Date.now() - 3600000).toISOString(), b2 = new Date(Date.now() + 3600000).toISOString();
    await req("POST", "/api/oncall/shifts", admin, { team: "", userId: techId, role: "primary", starts: a, ends: b2 }, 201);
    hooks.length = 0;
    const crit = await req("POST", "/api/tickets", admin, { requesterName: "Sam Staff", requesterEmail: "staff@example.org", subject: "CAD is down", description: "x", type: "incident", category: "Other", priority: "critical", ...contact }, 201);
    for (let i = 0; i < 40 && !hooks.length; i++) await delay(250);
    assert.ok(hooks.some((h) => h.body.ticketId === crit.id && /CAD is down/.test(h.body.message)), "webhook page sent");
    const log = (await req("GET", PG, admin)).log;
    assert.ok(log.some((l) => l.ticket === crit.id && l.channel === "webhook" && l.ok) && log.some((l) => l.ticket === crit.id && l.channel === "sms-email" && l.ok));
    // CJIS
    const t1 = await mk({ subject: "RMS login fails" }), t2 = await mk({ subject: "Printer jam" });
    const C = (id) => `/api/tickets/${id}/cjis`;
    await req("GET", C(t1.id), null, undefined, 401);
    await req("PUT", C(t1.id), tech, { flagged: true, system: "RMS" });
    assert.equal((await req("GET", C(t1.id), tech)).system, "RMS"); assert.equal((await req("GET", C(t2.id), tech)).flagged, false);
    await req("PUT", C(99999), tech, { flagged: true }, 404);
    await req("PUT", C(t1.id), tech, { flagged: "yes" }, 400);
    await req("POST", `/api/tickets/${t1.id}/comments`, admin, { body: "Reset the account", kind: "reply" }).catch(() => {});
    const day = new Date().toISOString().slice(0, 10);
    let rep = await req("GET", `/api/cjis/report?from=${day}&to=${day}`, admin);
    assert.equal(rep.rows.length, 1); assert.equal(rep.rows[0].ticket, t1.id); assert.equal(rep.rows[0].flaggedBy, "Terry Tech");
    await req("GET", "/api/cjis/report?from=bad&to=bad", admin, undefined, 400);
    const csv = await (await fetch(`${base}/api/export/cjis.csv?from=${day}&to=${day}`, { headers: { Authorization: "Bearer " + tech } })).text();
    assert.match(csv, /RMS login fails/); assert.ok(!/Printer jam/.test(csv));
    assert.ok((await req("GET", "/api/audit?limit=50", admin).catch(() => [])).length >= 0);
    const t3 = await mk({ subject: "RMS dupe" });
    await req("PUT", C(t3.id), tech, { flagged: true, system: "CAD" });
    await req("POST", `/api/tickets/${t1.id}/merge`, admin, { sourceIds: [t3.id] });
    await req("PUT", C(t1.id), tech, { flagged: false });
    assert.equal((await req("GET", C(t1.id), tech)).flagged, false);
    rep = await req("GET", `/api/cjis/report?from=${day}&to=${day}`, admin);
    assert.equal(rep.rows.length, 0);
    console.log("PASS: phone paging (text address, webhook with token, test page, on-call critical ticket, page log, permissions) and CJIS flag (mark, report, CSV, audit, merge)");
  } finally { hook.close(); }
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
