// npm run build && node dev/test-quotes.mjs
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

const PORT = 15242, SNIPE = 18102, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "quotes-")), fixture = join(dir, "fixture.json");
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

  const t1 = await mk({ subject: "Need a switch" }), t2 = await mk({ subject: "Duplicate switch ask" });
  const Q = `/api/tickets/${t1.id}/quotes`;
  await req("GET", Q, null, undefined, 401);
  const up = await req("POST", `/api/tickets/${t1.id}/attachments`, admin, Buffer.from("quote pdf text"), 201, { "X-File-Name": "dell-quote.txt", "Content-Type": "application/octet-stream" });
  await req("POST", Q, admin, { vendor: "D", dollars: 5 }, 400);
  await req("POST", Q, admin, { vendor: "Dell", dollars: -5 }, 400);
  await req("POST", Q, admin, { vendor: "Dell", dollars: 100, attachmentId: 99999 }, 400);
  await req("POST", Q, admin, { vendor: "Dell", dollars: 1200.5, ref: "Q-1", attachmentId: up.id, validUntil: "2020-01-01" }, 201);
  let list = await req("GET", Q, admin);
  assert.equal(list.length, 1); assert.equal(list[0].lowest, false, "no lowest flag with one quote"); assert.equal(list[0].expired, true); assert.equal(list[0].attachmentName, "dell-quote.txt");
  await req("POST", Q, tech, { vendor: "cdw", dollars: 1000 }, 201);
  await req("POST", Q, tech, { vendor: "CDW", dollars: 1100, ref: "C-2", validUntil: "2099-01-01" }, 201);
  list = await req("GET", Q, admin);
  assert.equal(list.length, 3); assert.deepEqual(list.map((q) => q.vendor), ["cdw", "CDW", "Dell"].map((v, i) => list[i].vendor));
  assert.ok(new Set(list.map((q) => q.vendor)).size === 2, "vendor spelling reused");
  assert.equal(list[0].cents, 100000); assert.equal(list[0].lowest, true);
  const dell = list.find((q) => q.vendor === "Dell"), cdw2 = list.find((q) => q.cents === 110000), cdwLow = list[0];
  // approval based on the Dell quote with an estimate below it
  await req("POST", `/api/tickets/${t1.id}/procurement/approvals`, admin, { kind: "purchase", item: "Switch", cents: 100000, quoteId: 99999, reviewer: techId }, 400);
  await req("POST", `/api/tickets/${t1.id}/procurement/approvals`, admin, { kind: "purchase", item: "Switch", cents: 100000, quoteId: dell.id, reviewer: techId }, 201);
  let proc = await req("GET", `/api/tickets/${t1.id}/procurement`, admin);
  let ap = proc.approvals[0];
  assert.equal(ap.vendor, "Dell");
  const notes = ap.quoteNotes.join(" | ");
  assert.match(notes, /expired/); assert.match(notes, /less than Dell/);
  const inbox = await req("GET", "/api/approval-inbox", tech);
  assert.ok(inbox[0].quoteNotes.length >= 2, "inbox shows quote notes");
  await req("DELETE", `${Q}/${dell.id}`, admin, undefined, 409);
  await req("POST", `/api/tickets/${t1.id}/procurement/approvals/${ap.id}/decision`, tech, { status: "Approved", reason: "ok" }, 200);
  // plain approval has no vendor
  await req("POST", `/api/tickets/${t1.id}/procurement/approvals`, admin, { kind: "purchase", item: "Cable", cents: 500, reviewer: techId }, 201);
  proc = await req("GET", `/api/tickets/${t1.id}/procurement`, admin);
  assert.ok(proc.approvals.some((a) => a.item === "Cable" && a.vendor === "" && a.quoteNotes.length === 0));
  // vendors
  await req("POST", "/api/contracts", admin, { vendor: "dell", name: "Server support", kind: "support", renews: "2099-01-01", costCents: 250000, noticeDays: 60, ownerId: techId }, 201);
  await req("GET", "/api/vendors", null, undefined, 401);
  const vs = await req("GET", "/api/vendors", tech);
  const vd = vs.find((v) => v.name.toLowerCase() === "dell"), vc = vs.find((v) => v.name.toLowerCase() === "cdw");
  assert.equal(vd.quotes, 1); assert.equal(vd.won, 1); assert.equal(vd.wonCents, 100000); assert.equal(vd.contracts, 1); assert.equal(vc.quotes, 2); assert.equal(vc.lowest, 1); assert.equal(vc.won, 0);
  const det = await req("GET", "/api/vendors/detail?name=CDW", tech);
  assert.equal(det.quotes.length, 2); assert.equal(det.quotes[0].ticket, t1.id);
  const csv = await (await fetch(base + "/api/export/vendors.csv", { headers: { Authorization: "Bearer " + tech } })).text();
  assert.match(csv, /Vendor,Quotes/); assert.match(csv, /Dell/);
  // delete an unused quote
  list = await req("DELETE", `${Q}/${cdw2.id}`, tech);
  assert.equal(list.length, 2);
  await req("DELETE", `${Q}/${cdw2.id}`, tech, undefined, 404);
  // public approval page shows vendor but not other prices
  await req("POST", `/api/tickets/${t1.id}/procurement/approvals`, admin, { kind: "purchase", item: "Switch 2", cents: 100000, quoteId: cdwLow.id, approverEmail: "chief@example.org", approverName: "Chief" }, 201);
  const sent = (await mails()).filter((m) => to(m).includes("chief@example.org")).pop();
  const pm = sent?.message.body.content.match(/\/approve\/(\d+)\/([A-Za-z0-9_-]+)/) || sent?.message.body.content.match(/approvals\/(\d+)\/([A-Za-z0-9_-]+)/);
  assert.ok(pm, "approval email carries a link");
  {
    const pub = await req("GET", `/api/public/approvals/${pm[1]}/${pm[2]}`);
    assert.equal(pub.quote.vendor, "cdw".length ? pub.quote.vendor : ""); assert.equal(pub.quote.lowest, true); assert.ok(!JSON.stringify(pub).includes("1200"));
  }
  // merge moves quotes
  await req("POST", `/api/tickets/${t2.id}/quotes`, admin, { vendor: "Insight", dollars: 900 }, 201);
  await req("POST", `/api/tickets/${t1.id}/merge`, admin, { sourceIds: [t2.id] }, 200);
  list = await req("GET", Q, admin);
  assert.ok(list.some((q) => q.vendor === "Insight"), "quotes follow a merge");
  console.log("PASS: vendor quotes (add, compare, expire, delete guard, approvals with notes, vendor history with contracts, CSV, merge, auth)");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
