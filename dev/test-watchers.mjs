// npm run build && node dev/test-watchers.mjs
// Covers requester email, email threading, attachments, external approvals, temporary access,
// the access register, access reviews, license seats, MFA, idle timeout, audit log, asset alerts,
// recurring tickets, major incidents and the weekly report. No real tenant or Snipe-IT is used.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import crypto from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15325, SNIPE = 18095, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "watchers-")), fixture = join(dir, "fixture.json");
let child, mock, db;
const contact = { phone: "555-0100", department: "Human Resources", workShift: "Day" };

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

// RFC 6238 code, same as an authenticator app
function totp(secret, offset = 0) {
  const B = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const bytes = [];
  for (const c of secret) { value = (value << 5) | B.indexOf(c); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac("sha1", Buffer.from(bytes)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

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
      MOCK_GRAPH_FIXTURE: fixture, SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token",
    },
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  db = new Database(join(dir, "helpdesk.db"));
  const admin = (await login("admin@example.org", "isolated-password")).token;
  const tech = await req("POST", "/api/users", admin, { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const techT = (await login("tech@example.org", "tech-password-1")).token;
  const sam = await req("POST", "/api/users", admin, { email: "sam@example.org", name: "Sam Watcher", password: "sam-password-12", role: "agent" }, 201);
  const samT = (await login("sam@example.org", "sam-password-12")).token;
  await req("POST", "/api/users", admin, { email: "view@example.org", name: "Vic Viewer", password: "view-password-1", role: "viewer" }, 201);
  const viewT = (await login("view@example.org", "view-password-1")).token;

  const p = await req("POST", "/api/portal/tickets", null, { name: "Pat Requester", email: "pat@example.org", subject: "Radio dead", description: "No audio", type: "incident", ...contact }, 201);
  await delay(150);
  const W = `/api/tickets/${p.id}/watchers`;

  // empty, then watch yourself
  let w = await req("GET", W, samT); assert.equal(w.watchers.length, 0); assert.equal(w.watching, false);
  w = await req("POST", W, samT, { userId: sam.id }, 201); assert.equal(w.watching, true); assert.equal(w.watchers[0].kind, "agent");
  await req("POST", W, samT, { userId: sam.id }, 409);
  // watching queue and stats
  const q = await req("GET", "/api/tickets?view=watching", samT); assert.ok(q.some((t) => t.id === p.id));
  assert.equal((await req("GET", "/api/tickets?view=watching", techT)).length, 0);
  assert.equal((await req("GET", "/api/stats", samT)).watching, 1);

  // validation
  await req("POST", W, admin, {}, 400);
  await req("POST", W, admin, { email: "not-an-email" }, 400);
  await req("POST", W, admin, { userId: 9999 }, 400);
  await req("POST", W, admin, { email: "PAT@example.org" }, 409);
  await req("POST", `/api/tickets/9999/watchers`, admin, { userId: sam.id }, 404);
  await req("POST", W, viewT, { userId: sam.id }, 403);

  // add CC by email
  w = await req("POST", W, admin, { email: "Chief@Example.org", name: "Chief Smith" }, 201);
  const cc = w.watchers.find((x) => x.kind === "email"); assert.equal(cc.email, "chief@example.org");
  await req("POST", W, admin, { email: "chief@example.org" }, 409);
  let detail = await req("GET", `/api/tickets/${p.id}`, admin);
  assert.ok(detail.comments.some((c) => /added Chief Smith/.test(c.body)));

  // technician reply goes to requester and CC, with no status link for the CC
  await setMail(); const before = (await mails()).length;
  await req("POST", `/api/tickets/${p.id}/comments`, admin, { kind: "reply", body: "Swapping the radio today", minutes: 0 }, 201);
  await delay(300);
  let m = (await mails()).slice(before);
  const toPat = m.find((x) => to(x) === "pat@example.org"), toChief = m.find((x) => to(x) === "chief@example.org");
  assert.ok(toPat && toChief, "requester and CC both emailed");
  assert.ok(toPat.message.body.content.includes(p.accessKey), "requester has the status link");
  assert.ok(!toChief.message.body.content.includes(p.accessKey), "CC never gets the status link");
  assert.ok(toChief.message.body.content.includes("Swapping the radio today"));
  assert.match(toChief.message.subject, new RegExp(`\\[Ticket #${p.id}\\]`));
  // internal notes do not email the CC
  const n0 = (await mails()).length;
  await req("POST", `/api/tickets/${p.id}/comments`, admin, { kind: "note", body: "internal", minutes: 0 }, 201);
  await delay(250); assert.equal((await mails()).length, n0);

  // CC replies by email and it threads into the ticket
  const now = new Date().toISOString();
  await setMail([
    { id: "c1", internetMessageId: "<c1@x>", receivedDateTime: now, subject: `RE: [Ticket #${p.id}] Radio dead`, from: { emailAddress: { address: "Chief@example.org", name: "Chief Smith" } }, body: { contentType: "text", content: "Please prioritize this one." } },
    { id: "c2", internetMessageId: "<c2@x>", receivedDateTime: now, subject: `[Ticket #${p.id}] Radio dead`, from: { emailAddress: { address: "random@example.org", name: "Random" } }, body: { contentType: "text", content: "Hello" } },
  ]);
  await delay(5);
  await req("POST", "/api/settings/email-intake/check", admin, {});
  detail = await req("GET", `/api/tickets/${p.id}`, admin);
  const ccReply = detail.comments.find((c) => c.body === "Please prioritize this one.");
  assert.ok(ccReply, "CC reply threads into the ticket"); assert.match(ccReply.authorName, /Chief Smith \(CC\)/);
  assert.ok(!detail.comments.some((c) => c.body === "Hello"), "unknown sender does not thread");

  // resolve emails the CC without links to act
  const r0 = (await mails()).length;
  await req("PATCH", `/api/tickets/${p.id}`, admin, { status: "resolved" });
  await delay(300);
  m = (await mails()).slice(r0);
  const resChief = m.find((x) => to(x) === "chief@example.org"); assert.ok(resChief, "CC told about resolution");
  assert.ok(!resChief.message.body.content.includes(p.accessKey));

  // remove
  w = await req("DELETE", `${W}/${cc.id}`, admin); assert.ok(!w.watchers.some((x) => x.kind === "email"));
  await req("DELETE", `${W}/${cc.id}`, admin, undefined, 404);
  const mine = w.watchers.find((x) => x.userId === sam.id);
  w = await req("DELETE", `${W}/${mine.id}`, samT); assert.equal(w.watching, false);
  assert.equal((await req("GET", "/api/stats", samT)).watching, 0);

  // limit
  for (let i = 0; i < 15; i++) await req("POST", W, admin, { email: `p${i}@example.org` }, 201);
  await req("POST", W, admin, { email: "extra@example.org" }, 409);

  // audit
  const log = await req("GET", "/api/audit", admin);
  assert.ok(log.some((x) => x.action === "watcher.add") && log.some((x) => x.action === "watcher.remove"));
  console.log("watchers: all checks passed");
} finally { child?.kill(); mock?.kill(); }
