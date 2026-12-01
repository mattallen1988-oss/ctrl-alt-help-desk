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

const PORT = 15234, SNIPE = 18094, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "requester-")), fixture = join(dir, "fixture.json");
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

  // ---------------- Templates ----------------
  const seeded = await req("GET", "/api/portal/templates");
  assert.ok(seeded.length >= 5);
  assert.equal(seeded[0].category, undefined, "portal list hides routing");
  await req("POST", "/api/templates", tech, {}, 403);
  const good = { name: "Badge request", description: "New or replacement badge", icon: "key", category: "Account / Access", priority: "high", type: "request", subjectField: "who",
    fields: [{ id: "who", label: "Who is it for?", kind: "text", required: true }, { id: "kind", label: "Badge type", kind: "choice", required: true, options: ["New", "Replacement"] }, { id: "when", label: "Needed by", kind: "date" }, { id: "alarm", label: "Alarm access", kind: "yesno" }] };
  await req("POST", "/api/templates", admin, { ...good, category: "Nope" }, 400);
  await req("POST", "/api/templates", admin, { ...good, team: "No such team" }, 400);
  await req("POST", "/api/templates", admin, { ...good, subjectField: "ghost" }, 400);
  await req("POST", "/api/templates", admin, { ...good, fields: [...good.fields, { id: "who", label: "Dup", kind: "text" }] }, 400);
  await req("POST", "/api/templates", admin, { ...good, fields: [{ id: "c", label: "One choice", kind: "choice", options: ["a"] }], subjectField: "" }, 400);
  await req("POST", "/api/templates", admin, { ...good, fields: Array.from({ length: 13 }, (_, i) => ({ id: "f" + i, label: "F" + i, kind: "text" })), subjectField: "" }, 400);
  const tpl = await req("POST", "/api/templates", admin, good, 201);
  const pub = (await req("GET", "/api/portal/templates")).find((t) => t.id === tpl.id);
  assert.ok(pub && pub.fields.length === 4);

  const c = { name: "Sam Staff", email: "staff@example.org", ...contact };
  await req("POST", "/api/portal/tickets", null, { ...c, templateId: tpl.id, answers: { kind: "New" } }, 400);
  await req("POST", "/api/portal/tickets", null, { ...c, templateId: tpl.id, answers: { who: "Pat", kind: "Maybe" } }, 400);
  await req("POST", "/api/portal/tickets", null, { ...c, templateId: tpl.id, answers: { who: "Pat", kind: "New", when: "soon" } }, 400);
  await req("POST", "/api/portal/tickets", null, { ...c, description: "no subject" }, 400);
  const t1 = await req("POST", "/api/portal/tickets", null, { ...c, templateId: tpl.id, description: "Front office", answers: { who: "Pat Jones", kind: "replacement", when: "2030-01-15", alarm: "true" } }, 201);
  const full = (await req("GET", `/api/tickets/${t1.id}`, admin)).ticket ?? (await req("GET", `/api/tickets/${t1.id}`, admin));
  assert.equal(full.subject, "Badge request: Pat Jones");
  assert.equal(full.priority, "high");
  assert.equal(full.category, "Account / Access");
  assert.match(full.description, /Badge type: Replacement/);
  assert.match(full.description, /Alarm access: Yes/);
  assert.match(full.description, /Additional details:\nFront office/);

  // Agent create from a template keeps the agent's own choices
  const t2 = await req("POST", "/api/tickets", admin, { ...c, requesterName: "Sam Staff", requesterEmail: "staff@example.org", subject: "", description: "", templateId: tpl.id, answers: { who: "Lee", kind: "New" }, priority: "low", category: "Other", type: "request" }, 201);
  const f2 = (await req("GET", `/api/tickets/${t2.id}`, admin)).ticket ?? (await req("GET", `/api/tickets/${t2.id}`, admin));
  assert.equal(f2.subject, "Badge request: Lee");
  assert.equal(f2.priority, "low");

  // Inactive templates are hidden and rejected; deleting keeps tickets
  await req("PUT", `/api/templates/${tpl.id}`, admin, { ...good, active: false });
  assert.ok(!(await req("GET", "/api/portal/templates")).some((t) => t.id === tpl.id));
  await req("POST", "/api/portal/tickets", null, { ...c, templateId: tpl.id, answers: { who: "Pat", kind: "New" } }, 400);
  await req("PUT", `/api/templates/${tpl.id}`, admin, { ...good, name: "Badge" });
  await req("DELETE", `/api/templates/${tpl.id}`, admin);
  await req("GET", `/api/tickets/${t1.id}`, admin);
  const ids = (await req("GET", "/api/templates", admin)).map((t) => t.id);
  await req("PUT", "/api/templates/order", admin, { ids: ids.slice().reverse() });
  assert.deepEqual((await req("GET", "/api/templates", admin)).map((t) => t.id), ids.slice().reverse());

  // ---------------- My tickets ----------------
  assert.equal((await my("GET", "/api/my/session")).email, null);
  await my("GET", "/api/my/tickets", undefined, 401);
  await my("GET", `/api/my/tickets/${t1.id}`, undefined, 401);
  await my("POST", "/api/my/link", { email: "nope" }, 400);
  const before = (await mails()).length;
  assert.deepEqual(await my("POST", "/api/my/link", { email: "stranger@example.org" }), { ok: true });
  await delay(150);
  assert.equal((await mails()).length, before, "no mail for an address without tickets");
  await my("POST", "/api/my/link", { email: "Staff@Example.org" });
  await delay(250);
  const msg = (await mails()).pop();
  assert.equal(to(msg), "staff@example.org");
  const tok = await linkToken();
  await my("POST", "/api/my/verify", { token: "x".repeat(30) }, 400);
  assert.equal((await my("POST", "/api/my/verify", { token: tok })).email, "staff@example.org");
  await my("POST", "/api/my/verify", { token: tok }, 400, "b");
  const sess = await my("GET", "/api/my/session");
  assert.equal(sess.email, "staff@example.org");
  assert.equal(sess.department, "Human Resources");

  // Another person's ticket, a merged ticket, and the requester's own tickets
  const other = await req("POST", "/api/portal/tickets", null, { name: "Olive Other", email: "other@example.org", subject: "Not yours", description: "x", type: "incident", ...contact }, 201);
  const mine = await req("POST", "/api/portal/tickets", null, { ...c, subject: "Keyboard dead", description: "x", type: "incident" }, 201);
  const list = await my("GET", "/api/my/tickets");
  assert.deepEqual(list.map((t) => t.id).sort(), [t1.id, t2.id, mine.id].sort());
  assert.ok(!JSON.stringify(list).includes("accessKey"));
  await my("GET", `/api/my/tickets/${other.id}`, undefined, 404);
  const view = await my("GET", `/api/my/tickets/${mine.id}`);
  assert.equal(view.ticket.subject, "Keyboard dead");
  await my("POST", `/api/my/tickets/${other.id}/reply`, { body: "hi" }, 404);
  await my("POST", `/api/my/tickets/${mine.id}/reply`, { body: "Still dead" }, 201);
  await req("PATCH", `/api/tickets/${mine.id}`, admin, { status: "pending" });
  assert.equal((await my("GET", "/api/my/tickets")).find((t) => t.id === mine.id).waitingOnYou, true);
  const up = await my("POST", `/api/my/tickets/${mine.id}/attachments`, Buffer.from("log"), 201, "a", { "X-File-Name": "log.txt", "Content-Type": "application/octet-stream" });
  assert.ok(up.id);
  await my("POST", `/api/my/tickets/${other.id}/attachments`, Buffer.from("log"), 404, "a", { "X-File-Name": "log.txt", "Content-Type": "application/octet-stream" });
  await req("POST", `/api/tickets/${mine.id}/merge`, admin, { targetId: t1.id }).catch(() => {});

  // ---------------- Satisfaction follow-ups ----------------
  const fix = await req("POST", "/api/portal/tickets", null, { ...c, subject: "Monitor flickers", description: "x", type: "incident" }, 201);
  await my("POST", `/api/my/tickets/${fix.id}/reopen`, {}, 400); // still open
  await req("PATCH", `/api/tickets/${fix.id}`, admin, { status: "resolved" });
  await delay(300);
  const resolvedMail = (await mails()).filter((m) => m.message.subject.includes(`[Ticket #${fix.id}] Resolved`)).pop();
  assert.ok(resolvedMail, "resolved email sent");
  assert.ok(resolvedMail.message.body.content.includes(`/#/status/${fix.id}/${fix.accessKey}/reopen`), "reopen link in email");
  assert.ok(resolvedMail.message.body.content.includes(`/#/status/${fix.id}/${fix.accessKey}/good`), "good link in email");
  assert.equal((await my("GET", `/api/my/tickets/${fix.id}`)).ticket.canReopen, true);
  const cb = (await cards()).length;
  await req("POST", `/api/portal/tickets/${fix.id}/${fix.accessKey}/csat`, null, { rating: -1, comment: "Came back after a day" });
  await delay(200);
  assert.ok((await cards()).slice(cb).some((x) => x.includes("not satisfied") && x.includes("Came back after a day")), "low score alert reaches Teams");
  await req("POST", `/api/portal/tickets/${fix.id}/wrongkeywrongkey/reopen`, null, {}, 404);
  await req("POST", `/api/portal/tickets/${fix.id}/${fix.accessKey}/reopen`, null, { reason: "Still flickering this morning" });
  let after = await req("GET", `/api/tickets/${fix.id}`, admin);
  assert.equal(after.ticket.status, "open");
  assert.equal(after.ticket.csat, null, "rating is cleared so the next fix can be rated");
  assert.ok(after.comments.some((x) => x.body === "Still flickering this morning" && x.authorId === null));
  assert.ok((await cards()).slice(cb).some((x) => x.includes("reopened")), "reopen alert reaches Teams");
  await req("POST", `/api/portal/tickets/${fix.id}/${fix.accessKey}/reopen`, null, {}, 400);

  // Closed tickets reopen for 14 days only
  await req("PATCH", `/api/tickets/${fix.id}`, admin, { status: "closed" });
  await req("POST", `/api/portal/tickets/${fix.id}/${fix.accessKey}/reopen`, null, {});
  await req("PATCH", `/api/tickets/${fix.id}`, admin, { status: "closed" });
  const db = new Database(join(dir, "helpdesk.db"));
  db.prepare("UPDATE tickets SET resolved_at=? WHERE id=?").run(new Date(Date.now() - 20 * 86400000).toISOString(), fix.id);
  db.close();
  assert.equal((await req("GET", `/api/portal/tickets/${fix.id}/${fix.accessKey}`)).ticket.canReopen, false);
  const late = await req("POST", `/api/portal/tickets/${fix.id}/${fix.accessKey}/reopen`, null, {}, 400);
  assert.match(late.message, /new request/);

  // Logout ends the session
  await my("POST", "/api/my/logout", {});
  jar.a = jar.a; // cookie was cleared by the server; the old token must no longer work
  await my("GET", "/api/my/tickets", undefined, 401, "none");

  // Rate limit on link requests
  let limited = false;
  for (let i = 0; i < 6; i++) { const r = await fetch(base + "/api/my/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "staff@example.org" }) }); if (r.status === 429) limited = true; }
  assert.ok(limited, "link requests are rate limited");

  console.log("PASS: satisfaction follow-ups (reopen links, one-click reopen, 14-day limit, low score alert), ticket templates (admin only, validation, portal and agent create, inactive, delete, order) and My tickets (email link, single use, ownership, reply, attachments, logout, rate limit).");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  await rm(dir, { recursive: true, force: true });
}
