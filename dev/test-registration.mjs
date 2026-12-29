// npm run build && node dev/test-registration.mjs
// Registration: confirm the email, approve or block, and stay inside one client. No real mail is sent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15299, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "registration-")), fixture = join(dir, "fixture.json");
let child;

async function setMail(first = [], attachments = {}) { await writeFile(fixture, JSON.stringify({ first, second: [], attachments })); }
const mails = async () => (existsSync(fixture + ".mail") ? (await readFile(fixture + ".mail", "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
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
  await setMail();
  child = spawn(process.execPath, ["--require", "./dev/mock-graph.cjs", "dist/index.cjs"], {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false",
      ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org",
      EMAIL_INTAKE_ENABLED: "true", EMAIL_SEND_ENABLED: "true", EMAIL_MAILBOX: "desk@example.org",
      EMAIL_TENANT_ID: "12345678-1111-1111-1111-123456789012", EMAIL_CLIENT_ID: "12345678-1111-1111-1111-123456789013", EMAIL_CLIENT_SECRET: "fixture",
      MOCK_GRAPH_FIXTURE: fixture, TEAMS_WEBHOOK_URL: "https://unit-teams.example.test/test",
    },
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await login("admin@example.org", "isolated-password")).token;

  const A = "Acme Beads", B = "Borealis Cranes";
  await req("POST", "/api/my/register", null, { name: "Too Early", email: "early@acme.example" }, 403);
  await req("PUT", "/api/settings", admin, { departments: [A, B], separateClients: true });
  // A ticket from before registration, sent from B with Pat's address by mistake
  const links = await req("GET", "/api/settings/clients", admin);
  const ka = links.find((c) => c.name === A).key, kb = links.find((c) => c.name === B).key;
  const ticket = { type: "incident", subject: "Printer is broken", description: "It will not print", phone: "555-010-0000", workShift: "Day" };
  const typo = await req("POST", "/api/portal/tickets", null, { ...ticket, name: "Typo Tina", email: "pat@acme.example", client: kb }, 201);
  await req("PUT", "/api/settings", admin, { requireRegistration: true });
  const pc = await req("GET", "/api/public/config");
  assert.equal(pc.registration, true); assert.equal(pc.requireSignIn, true, "registering includes signing in");

  const signup = async (name, email, client, who) => {
    const n = (await mails()).length;
    const answer = await my("POST", "/api/my/register", { name, email, client }, 200, who);
    await delay(250);
    return { answer, sent: (await mails()).slice(n) };
  };
  const open = async (who, expect = 200) => my("POST", "/api/my/verify", { token: await linkToken() }, expect, who);
  const send = (who, body, expect = 201) => my("POST", "/api/portal/tickets", { ...ticket, name: "", ...body }, expect, who);
  const people = () => req("GET", "/api/requesters", admin);

  // Nobody gets in without registering, and only a real link lets you register
  await send("x", { name: "Stranger", email: "x@acme.example", client: ka }, 401);
  const bad = await my("POST", "/api/my/register", { name: "Pat Acme", email: "pat@acme.example", client: "made-up" }, 400, "x");
  assert.ok(!JSON.stringify(bad).match(/acme|borealis/i));
  await my("POST", "/api/my/register", { name: "Pat Acme", email: "pat@acme.example" }, 400, "x");

  // Pat registers through A's link. Nothing is stored as an account until the address is confirmed.
  const p = await signup("Pat Acme", "pat@acme.example", ka, "pat");
  assert.equal(p.sent.length, 1); assert.equal(to(p.sent[0]), "pat@acme.example");
  assert.ok(!p.sent[0].message.body.content.includes("Pat Acme"), "a typed name is not mailed to an unconfirmed address");
  assert.deepEqual(await people(), []);
  assert.equal((await open("pat")).registered, true);
  await open("pat2", 400);
  assert.deepEqual((await people()).map((x) => [x.name, x.email, x.client, x.status]), [["Pat Acme", "pat@acme.example", A, "active"]]);
  const s = await my("GET", "/api/my/session", undefined, 200, "pat");
  assert.equal(s.account, "active"); assert.equal(s.clientKey, ka); assert.equal(s.name, "Pat Acme", "not the name from B's ticket"); assert.equal(s.phone, "");

  // The account decides the client and the email, whatever is typed or whichever link is used
  const t = await send("pat", { email: "bo@borealis.example", client: kb, department: B });
  const full = (await req("GET", `/api/tickets/${t.id}`, admin)).ticket;
  assert.equal(full.department, A); assert.equal(full.requesterEmail, "pat@acme.example"); assert.equal(full.requesterName, "Pat Acme");
  assert.deepEqual((await my("GET", "/api/my/tickets", undefined, 200, "pat")).map((x) => x.id), [t.id], "B's mistyped ticket stays hidden");
  await my("GET", `/api/my/tickets/${typo.id}`, undefined, 404, "pat");

  // Registering again through B's link: same answer as for a new address, a sign-in link, no move to B
  const again = await signup("Pat Two", "pat@acme.example", kb, "z");
  assert.deepEqual(again.answer, p.answer); assert.equal(again.sent.length, 1);
  assert.ok(!JSON.stringify(again.sent).match(/Acme Beads|Borealis/));
  assert.equal((await open("z")).registered, undefined);
  assert.equal((await people())[0].client, A); assert.equal((await people())[0].name, "Pat Acme");

  // Approval
  await req("PUT", "/api/settings", admin, { approveRegistrations: true });
  await signup("Bo Borealis", "bo@borealis.example", kb, "bo");
  const m1 = (await mails()).length;
  await open("bo"); await delay(250);
  const notice = (await mails()).slice(m1);
  assert.equal(notice.length, 1); assert.equal(to(notice[0]), "admin@example.org"); assert.match(notice[0].message.body.content, /Bo Borealis/);
  assert.equal((await my("GET", "/api/my/session", undefined, 200, "bo")).account, "pending");
  await send("bo", { client: kb }, 403);
  const bo = (await people())[0]; assert.equal(bo.email, "bo@borealis.example", "waiting people come first");
  await req("PATCH", `/api/requesters/${bo.id}`, null, { status: "active" }, 401);
  await my("PATCH", `/api/requesters/${bo.id}`, { status: "active" }, 401, "bo"); await my("GET", "/api/requesters", undefined, 401, "bo");
  await req("PATCH", `/api/requesters/${bo.id}`, admin, { status: "active" }); await delay(250);
  const ok = (await mails()).pop();
  assert.equal(to(ok), "bo@borealis.example"); assert.ok(ok.message.body.content.includes(`/#/for/${kb}`));
  const tb = await send("bo", {});
  assert.equal((await req("GET", `/api/tickets/${tb.id}`, admin)).ticket.department, B);
  await my("GET", `/api/my/tickets/${t.id}`, undefined, 404, "bo");

  // Moving somebody to another client
  await req("PATCH", `/api/requesters/${bo.id}`, admin, { client: "Nobody Inc" }, 400);
  await req("PATCH", `/api/requesters/${bo.id}`, admin, { client: A });
  assert.equal((await my("GET", "/api/my/session", undefined, 200, "bo")).clientKey, ka);
  assert.deepEqual(await my("GET", "/api/my/tickets", undefined, 200, "bo"), []);
  await req("PATCH", `/api/requesters/${bo.id}`, admin, { client: B });

  // Blocking signs out, stops links, and gives the same answer to anybody asking
  await req("PATCH", `/api/requesters/${bo.id}`, admin, { status: "blocked" });
  assert.equal((await my("GET", "/api/my/session", undefined, 200, "bo")).email, null);
  await send("bo", {}, 401);
  const blocked = await signup("Bo Again", "bo@borealis.example", kb, "bo");
  assert.deepEqual(blocked.answer, p.answer); assert.equal(blocked.sent.length, 0);
  const m2 = (await mails()).length;
  await my("POST", "/api/my/link", { email: "bo@borealis.example" }, 200, "bo"); await delay(250);
  assert.equal((await mails()).length, m2, "no sign-in link for a blocked address");

  // Removing somebody ends their session; replacing the client's link cancels a registration in progress
  await req("DELETE", `/api/requesters/${bo.id}`, admin);
  assert.equal((await people()).length, 1);
  await signup("New Nora", "nora@borealis.example", kb, "nora");
  await req("POST", "/api/settings/clients/new-link", admin, { name: B });
  await open("nora", 400);
  assert.equal((await people()).length, 1);

  // Turning it off opens the form again
  await req("PUT", "/api/settings", admin, { requireRegistration: false });
  await req("POST", "/api/portal/tickets", null, { ...ticket, name: "Open Door", email: "open@acme.example", client: ka }, 201);
  console.log("PASS: registration");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
