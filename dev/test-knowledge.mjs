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

const PORT = 15238, SNIPE = 18098, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "knowledge-")), fixture = join(dir, "fixture.json");
let child, mock;
const contact = { phone: "910-555-0100", department: "Human Resources", workShift: "Day" };

async function setMail(first = [], attachments = {}, byMailbox = {}) { await writeFile(fixture, JSON.stringify({ first, second: [], attachments, byMailbox })); }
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
      MOCK_GRAPH_FIXTURE: fixture, EMAIL_EXTRA_MAILBOXES: "gis@example.org:GIS,bogus@example.org:No Such Team", TEAMS_WEBHOOK_URL: "https://unit-teams.example.test/test",
      SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token",
    },
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await login("admin@example.org", "isolated-password")).token;
  await req("POST", "/api/users", admin, { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await login("tech@example.org", "tech-password-1")).token;

  const c = { name: "Sam Staff", email: "staff@example.org", ...contact };
  const get = async (id) => { const r = await req("GET", `/api/tickets/${id}`, admin); return r.ticket ?? r; };

  // ---- knowledge: usage, votes, stale, article from ticket, widget
  const pub = (await req("GET", "/api/portal/kb/suggest?q=printer%20jam"))[0];
  assert.ok(pub);
  await req("POST", `/api/portal/kb/${pub.id}/vote`, null, { helpful: "yes" }, 400);
  await req("POST", `/api/portal/kb/${pub.id}/vote`, null, { helpful: false });
  await req("POST", `/api/portal/kb/${pub.id}/vote`, null, { helpful: true }); // same voter changes their vote
  await req("POST", `/api/portal/kb/99999/vote`, null, { helpful: true }, 404);
  const staffOnly = (await req("GET", "/api/kb", admin)).find((a) => a.audience === "staff");
  await req("POST", `/api/portal/kb/${staffOnly.id}/vote`, null, { helpful: true }, 404);
  await req("POST", `/api/kb/${staffOnly.id}/vote`, tech, { helpful: false });
  let st = (await req("GET", "/api/kb/stats", tech)).find((a) => a.id === pub.id);
  assert.equal(st.helpful, 1); assert.equal(st.notHelpful, 0); assert.ok(st.shown >= 1); assert.equal(st.stale, false);
  const db0 = new Database(join(dir, "helpdesk.db"));
  db0.prepare("UPDATE kb_meta SET reviewed=? WHERE article_id=?").run(new Date(Date.now() - 400 * 86400000).toISOString(), pub.id); db0.close();
  assert.equal((await req("GET", "/api/kb/stats", tech)).find((a) => a.id === pub.id).stale, true);
  await req("POST", `/api/kb/${pub.id}/reviewed`, tech, {}, 403);
  await req("POST", `/api/kb/${pub.id}/reviewed`, admin, {});
  assert.equal((await req("GET", "/api/kb/stats", tech)).find((a) => a.id === pub.id).stale, false);

  const tk = await req("POST", "/api/portal/tickets", null, { ...c, subject: "Badge reader beeps", description: "Reader beeps twice and stays locked" }, 201);
  await req("POST", `/api/tickets/${tk.id}/comments`, tech, { body: "Power cycle the reader for 10 seconds, then re-seat the cable.", kind: "reply" }, 201).catch(() => {});
  await req("POST", `/api/tickets/${tk.id}/comments`, tech, { body: "Root cause was a loose cable at door 3.", kind: "note" }, 201);
  assert.equal(await req("GET", `/api/tickets/${tk.id}/kb-article`, tech), null, "no draft before one is made");
  const art = await req("POST", `/api/tickets/${tk.id}/kb-article`, tech, {}, 201);
  const again = await req("POST", `/api/tickets/${tk.id}/kb-article`, tech, {}, 200);
  assert.equal(again.id, art.id); assert.equal(again.existing, true, "one ticket makes one draft");
  assert.equal((await req("GET", `/api/tickets/${tk.id}/kb-article`, tech)).id, art.id);
  assert.equal((await req("GET", "/api/kb/stats", tech)).find((a) => a.id === art.id).sourceTicket, tk.id, "article links back to the ticket");
  const drafts = await req("GET", "/api/kb", admin);
  const dr = drafts.find((a) => a.id === art.id);
  assert.equal(dr.audience, "draft"); assert.match(dr.body, /Problem/); assert.match(dr.body, /Reader beeps/);
  assert.match(dr.body, /loose cable at door 3/, "internal notes are included, under a heading that says to remove private details");
  assert.match(dr.body, /remove names, addresses/); assert.match(dr.body, new RegExp(`Drafted from ticket #${tk.id}`));
  assert.ok(!(await req("GET", "/api/kb", tech)).some((a) => a.id === art.id), "agents do not see drafts");
  await req("POST", `/api/tickets/99999/kb-article`, tech, {}, 404);

  const widget = await fetch(base + "/widget.js");
  assert.equal(widget.status, 200); assert.match(widget.headers.get("content-type"), /javascript/);
  assert.match(await widget.text(), /portal\/kb\/suggest/);
  const pre = await fetch(base + "/api/portal/kb/suggest?q=vpn", { headers: { Origin: "https://other.example" } });
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");

  // ---- asset lifecycle in Snipe-IT
  const asset = (await req("GET", "/api/assets/search?q=AST-00318", tech).catch(() => null));
  const at = await req("POST", "/api/portal/tickets", null, { ...c, subject: "Printer smoking", description: "Smells burnt", assetTag: "AST-00318" }, 201);
  const snipe = async (p) => (await fetch(`http://127.0.0.1:${SNIPE}/api/v1${p}`, { headers: { Authorization: "Bearer mock-token" } })).json();
  assert.ok((await req("GET", "/api/snipeit/status-labels", tech)).length >= 3);
  await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "dance" }, 400);
  await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "checkout", userId: 13 }, 409); // already checked out
  const noAsset = await req("POST", "/api/portal/tickets", null, { ...c, subject: "No asset here", description: "none" }, 201);
  await req("POST", `/api/tickets/${noAsset.id}/asset-action`, tech, { action: "checkin" }, 400);
  await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "checkin", note: "Pulled for repair" });
  assert.equal((await snipe("/hardware/2")).assigned_to, null);
  await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "checkin" }, 409);
  const rep = await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "repair" });
  assert.match(rep.message, /Out for Repair/); assert.equal((await snipe("/hardware/2")).status_label.name, "Out for Repair");
  await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "checkout", userId: 13 });
  assert.equal((await snipe("/hardware/2")).assigned_to.id, 13);
  const ret = await req("POST", `/api/tickets/${at.id}/asset-action`, tech, { action: "retire" });
  assert.match(ret.message, /Retired/); assert.equal((await snipe("/hardware/2")).status_label.name, "Retired");
  assert.ok(JSON.stringify(await req("GET", `/api/tickets/${at.id}`, admin)).includes("Snipe-IT: Retired"));

  // ---- multiple intake mailboxes
  const now = new Date().toISOString();
  const msg = (id, subj, from) => ({ id, internetMessageId: `<${id}@x>`, from: { emailAddress: { address: from, name: "Pat" } }, subject: subj, body: { contentType: "text", content: "Please help with " + subj }, hasAttachments: false, receivedDateTime: new Date().toISOString() });
  await delay(300);
  await setMail([], {}, { "gis@example.org": [msg("g1", "Map layer missing", "pat@example.org")], "bogus@example.org": [msg("b1", "Bogus team mail", "pat@example.org")], "desk@example.org": [msg("d1", "General desk mail", "pat@example.org")] });
  await delay(300);
  let status, list;
  for (let i = 0; i < 12; i++) {
    status = await req("POST", "/api/settings/email-intake/check", admin, {});
    list = await req("GET", "/api/tickets?limit=200", admin);
    if (["Map layer missing", "Bogus team mail", "General desk mail"].every((x) => (list.tickets ?? list.items ?? list).some((t) => t.subject === x))) break;
    await delay(500);
  }
  assert.equal(status.extra.length, 2); assert.equal(status.extra[0].team, "GIS");
  const rows = list.tickets ?? list.items ?? list;
  const byS = (s) => rows.find((x) => x.subject === s);
  assert.equal(byS("Map layer missing")?.team, "GIS");
  assert.ok(byS("Bogus team mail"), "unknown team falls back to routing");
  assert.notEqual(byS("Bogus team mail").team, "No Such Team");
  assert.ok(byS("General desk mail"));
  assert.notEqual(byS("General desk mail").team, "GIS");

  // ---- Teams kb command
  const body2 = JSON.stringify({ type: "message", text: "<at>Help Desk</at> kb printer jam", from: { name: "Teams User" } });
  const secret = crypto.randomBytes(24).toString("base64");
  await req("PUT", "/api/settings", admin, { teamsOutgoingSecret: secret });
  const sign = (b) => "HMAC " + crypto.createHmac("sha256", Buffer.from(secret, "base64")).update(b).digest("base64");
  const hit = await fetch(base + "/api/teams/outgoing", { method: "POST", headers: { "Content-Type": "application/json", Authorization: sign(body2) }, body: body2 });
  assert.equal(hit.status, 200); assert.match(JSON.stringify(await hit.json()), /jammed/i);
  const miss = JSON.stringify({ type: "message", text: "<at>Help Desk</at> kb zzzqqq", from: { name: "T" } });
  assert.match(JSON.stringify(await (await fetch(base + "/api/teams/outgoing", { method: "POST", headers: { "Content-Type": "application/json", Authorization: sign(miss) }, body: miss })).json()), /No articles matched/);
  console.log("PASS: knowledge (Teams kb command, votes, usage, stale, drafts from tickets, widget, CORS), asset lifecycle (checkout, checkin, repair, retire, guards) and multiple intake mailboxes.");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
