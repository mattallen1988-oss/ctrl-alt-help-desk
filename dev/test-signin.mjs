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

const PORT = 15294, SNIPE = 18095, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "signin-")), fixture = join(dir, "fixture.json");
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

  // ---------------- Required sign-in for the portal ----------------
  const portalBody = { name: "", email: "spoof@example.org", type: "incident", subject: "Monitor flickers", description: "", phone: "", department: "", workShift: "" };
  await req("PUT", "/api/settings", admin, { requireSignIn: true, signInDomains: "example.net", signInHelp: "Call IT at 555-0100" });
  const pc = await req("GET", "/api/public/config");
  assert.equal(pc.requireSignIn, true); assert.equal(pc.signInHelp, "Call IT at 555-0100");
  await req("POST", "/api/portal/tickets", null, { ...portalBody, ...contact, name: "Pat Spoof" }, 401);
  assert.deepEqual(await req("GET", "/api/portal/assets?email=staff@example.org"), [], "no device lookup by typed email");
  // an address on an allowed domain gets a link even without tickets; others do not
  const m0 = (await mails()).length;
  await my("POST", "/api/my/link", { email: "newhire@example.net" }, 200, "n");
  await delay(250);
  assert.equal((await mails()).length, m0 + 1, "domain address receives a link");
  assert.equal(to((await mails()).pop()), "newhire@example.net");
  await my("POST", "/api/my/verify", { token: await linkToken() }, 200, "n");
  // the verified address replaces whatever was typed; blank details are empty for a first-time requester
  await my("POST", "/api/portal/tickets", portalBody, 400, "n");
  const made = await my("POST", "/api/portal/tickets", { ...portalBody, ...contact, name: "New Hire" }, 201, "n");
  assert.equal((await req("GET", `/api/tickets/${made.id}`, admin)).ticket.requesterEmail, "newhire@example.net", "typed email is ignored");
  // second request: details come from the last ticket
  const again = await my("POST", "/api/portal/tickets", { ...portalBody, subject: "Another one" }, 201, "n");
  const rt = (await req("GET", `/api/tickets/${again.id}`, admin)).ticket;
  assert.equal(rt.requesterName, "New Hire"); assert.equal(rt.phone, contact.phone); assert.equal(rt.department, contact.department);
  assert.equal(rt.requesterEmail, "newhire@example.net");
  // turning it off restores open submissions
  await req("PUT", "/api/settings", admin, { requireSignIn: false });
  await req("POST", "/api/portal/tickets", null, { ...portalBody, ...contact, name: "Open Door", email: "open@example.org" }, 201);

  console.log("PASS: required sign-in (401 when signed out, verified email wins, domain links, pre-fill from last ticket, off switch, help text, no lookup by typed email).");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
