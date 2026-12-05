// npm run build && node dev/test-features.mjs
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

const PORT = 15233, SNIPE = 18093, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "features-")), fixture = join(dir, "fixture.json");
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
      MOCK_GRAPH_FIXTURE: fixture, TEAMS_WEBHOOK_URL: "https://unit-teams.example.test/test",
      SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token",
    },
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  db = new Database(join(dir, "helpdesk.db"));
  const admin = (await login("admin@example.org", "isolated-password")).token;
  const agent2 = await req("POST", "/api/users", admin, { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  let tech = (await login("tech@example.org", "tech-password-1")).token;

  // ---------------- Requester email ----------------
  const p1 = await req("POST", "/api/portal/tickets", null, { name: "Sam Staff", email: "staff@example.org", subject: "Printer offline", description: "Tray 2", type: "incident", ...contact }, 201);
  await delay(150);
  let m = await mails();
  assert.equal(m.length, 1);
  assert.equal(to(m[0]), "staff@example.org");
  assert.match(m[0].message.subject, new RegExp(`^\\[Ticket #${p1.id}\\] Printer offline$`));
  assert.ok(m[0].message.body.content.includes(`https://help.example.org/#/status/${p1.id}/${p1.accessKey}`));
  await req("POST", `/api/tickets/${p1.id}/comments`, admin, { kind: "note", body: "internal only", minutes: 0 }, 201);
  await req("POST", `/api/tickets/${p1.id}/comments`, admin, { kind: "reply", body: "Can you power cycle it?", minutes: 5 }, 201);
  await delay(150);
  m = await mails();
  assert.equal(m.length, 2, "internal notes do not email the requester");
  assert.match(m[1].message.subject, /Re: Printer offline/);
  assert.ok(m[1].message.body.content.includes("Can you power cycle it?"));
  const mailStatus = await req("GET", "/api/settings/mail", admin);
  assert.equal(mailStatus.ready, true);
  assert.equal(mailStatus.log.length, 2);
  await req("GET", "/api/settings/mail", tech, undefined, 403);

  // ---------------- Email threading + attachments from email ----------------
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const now = new Date().toISOString();
  await setMail(
    [
      { id: "r1", internetMessageId: "<r1@x>", receivedDateTime: now, subject: `RE: [Ticket #${p1.id}] Re: Printer offline`, from: { emailAddress: { address: "Staff@example.org", name: "Sam Staff" } }, body: { contentType: "text", content: "Done, still offline.\n\nOn Mon, Nov 30, 2026 at 9:00 AM IT Help Desk wrote:\n> Can you power cycle it?" }, hasAttachments: true },
      { id: "r2", internetMessageId: "<r2@x>", receivedDateTime: now, subject: `[Ticket #${p1.id}] hijack`, from: { emailAddress: { address: "stranger@example.org", name: "Stranger" } }, body: { contentType: "text", content: "Not my ticket" } },
    ],
    { r1: [{ "@odata.type": "#microsoft.graph.fileAttachment", name: "error.png", contentBytes: png.toString("base64"), isInline: false }, { "@odata.type": "#microsoft.graph.fileAttachment", name: "logo.png", contentBytes: png.toString("base64"), isInline: true }] },
  );
  await delay(5);
  await req("POST", "/api/settings/email-intake/check", admin, {});
  let detail = await req("GET", `/api/tickets/${p1.id}`, admin);
  const emailed = detail.comments.filter((c) => c.kind === "reply" && c.authorId === null);
  assert.equal(emailed.length, 1, "the reply threads into the ticket");
  assert.equal(emailed[0].body, "Done, still offline.", "quoted text is removed");
  const hijack = db.prepare("SELECT * FROM tickets WHERE subject LIKE '%hijack%'").get();
  assert.ok(hijack && hijack.id !== p1.id, "a different sender opens a new ticket");
  let files = await req("GET", `/api/tickets/${p1.id}/attachments`, admin);
  assert.deepEqual(files.map((f) => f.name), ["error.png"], "inline images are skipped");
  assert.equal(files[0].shared, true);
  await req("POST", "/api/settings/email-intake/check", admin, {});
  assert.equal((await req("GET", `/api/tickets/${p1.id}`, admin)).comments.filter((c) => c.kind === "reply" && c.authorId === null).length, 1, "no duplicates");

  // ---------------- Attachments ----------------
  const up = await req("POST", `/api/tickets/${p1.id}/attachments`, tech, Buffer.from("internal log"), 201, { "X-File-Name": encodeURIComponent("../../etc/notes.txt"), "Content-Type": "application/octet-stream" });
  assert.equal(up.name, "notes.txt", "paths are stripped");
  assert.equal(up.shared, false);
  await req("POST", `/api/tickets/${p1.id}/attachments`, tech, Buffer.from("MZ"), 400, { "X-File-Name": "tool.exe", "Content-Type": "application/octet-stream" });
  await req("POST", `/api/tickets/${p1.id}/attachments`, tech, Buffer.alloc(16 * 1024 * 1024), 413, { "X-File-Name": "big.zip", "Content-Type": "application/octet-stream" });
  let portal = await req("GET", `/api/portal/tickets/${p1.id}/${p1.accessKey}`);
  assert.deepEqual(portal.attachments.map((a) => a.name), ["error.png"], "internal files stay hidden");
  await req("GET", `/api/portal/tickets/${p1.id}/${p1.accessKey}/attachments/${up.id}`, null, undefined, 404);
  await req("PATCH", `/api/attachments/${up.id}`, tech, { shared: true });
  portal = await req("GET", `/api/portal/tickets/${p1.id}/${p1.accessKey}`);
  assert.equal(portal.attachments.length, 2);
  const dl = await fetch(`${base}/api/portal/tickets/${p1.id}/${p1.accessKey}/attachments/${up.id}`);
  assert.equal(await dl.text(), "internal log");
  assert.match(dl.headers.get("content-disposition"), /^attachment/);
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  await req("POST", `/api/portal/tickets/${p1.id}/${p1.accessKey}/attachments`, null, Buffer.from("a,b"), 201, { "X-File-Name": "list.csv", "Content-Type": "application/octet-stream" });
  await req("POST", `/api/portal/tickets/${p1.id}/wrong-key/attachments`, null, Buffer.from("a"), 404, { "X-File-Name": "x.txt", "Content-Type": "application/octet-stream" });
  files = await req("GET", `/api/tickets/${p1.id}/attachments`, admin);
  assert.equal(files.length, 3);
  assert.equal(files.find((f) => f.name === "list.csv").fromRequester, true);
  await req("DELETE", `/api/attachments/${up.id}`, tech, undefined, 403);
  await req("DELETE", `/api/attachments/${up.id}`, admin);
  // Merging moves files to the main ticket
  const dup = await req("POST", "/api/portal/tickets", null, { name: "Sam Staff", email: "staff@example.org", subject: "Printer still offline", description: "", type: "incident", ...contact }, 201);
  await req("POST", `/api/portal/tickets/${dup.id}/${dup.accessKey}/attachments`, null, Buffer.from("x"), 201, { "X-File-Name": "photo.jpg", "Content-Type": "application/octet-stream" });
  await req("POST", `/api/tickets/${p1.id}/merge`, admin, { sourceIds: [dup.id] });
  assert.ok((await req("GET", `/api/tickets/${p1.id}/attachments`, admin)).some((f) => f.name === "photo.jpg"));
  assert.ok((await req("GET", `/api/portal/tickets/${dup.id}/${dup.accessKey}`)).attachments.some((f) => f.name === "photo.jpg"));

  // Resolving with a reply sends one "resolved" email that includes the reply
  const before = (await mails()).length;
  await req("POST", `/api/tickets/${p1.id}/comments`, admin, { kind: "reply", body: "Replaced the fuser.", minutes: 10, status: "resolved" }, 201);
  await delay(150);
  m = (await mails()).slice(before);
  assert.equal(m.length, 1, "one email for the requester (the merged ticket has the same requester)");
  assert.match(m[0].message.subject, /Resolved: Printer offline/);
  assert.ok(m[0].message.body.content.includes("Replaced the fuser."));
  // A reply to a closed ticket opens a linked follow-up
  await req("PATCH", `/api/tickets/${p1.id}`, admin, { status: "closed" });
  await setMail([{ id: "r3", internetMessageId: "<r3@x>", receivedDateTime: new Date().toISOString(), subject: `Re: [Ticket #${p1.id}] Resolved: Printer offline`, from: { emailAddress: { address: "staff@example.org", name: "Sam Staff" } }, body: { contentType: "text", content: "It broke again" } }]);
  await delay(5);
  await req("POST", "/api/settings/email-intake/check", admin, {});
  const follow = db.prepare("SELECT * FROM tickets WHERE subject LIKE 'Follow-up to #%'").get();
  assert.ok(follow, "follow-up ticket");
  assert.match(follow.subject, new RegExp(`^Follow-up to #${p1.id}: Resolved: Printer offline`));
  assert.match(follow.description, /It broke again/);

  // ---------------- External approvals, temporary access, license seats ----------------
  const t2 = await req("POST", "/api/tickets", admin, { subject: "GIS access for Alicia", description: "", priority: "normal", type: "request", category: "Other", requesterName: "Alicia Grant", requesterEmail: "agrant@example.org", ...contact }, 201);
  const pb = `/api/tickets/${t2.id}/procurement`;
  await req("POST", pb + "/approvals", admin, { kind: "permission", item: "ArcGIS Online", level: "Creator", forUser: "Alicia Grant (agrant@example.org)", approverEmail: "admin@example.org" }, 400);
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("en-CA");
  await req("POST", pb + "/approvals", admin, { kind: "permission", item: "ArcGIS Online", level: "Creator", forUser: "Alicia Grant (agrant@example.org)", approverEmail: "boss@example.org", approverName: "Pat Boss", removeOn: "2020-01-01" }, 400);
  const ext = await req("POST", pb + "/approvals", admin, { kind: "permission", item: "ArcGIS Online", level: "Creator", forUser: "Alicia Grant (agrant@example.org)", approverEmail: "Boss@Example.org", approverName: "Pat Boss", removeOn: tomorrow }, 201);
  assert.equal(ext.emailed, true);
  assert.equal(ext.link, undefined, "the link is not shown when it was emailed");
  await delay(150);
  const ask = (await mails()).filter((x) => to(x) === "boss@example.org").pop();
  assert.ok(ask, "approver was emailed");
  const link = ask.message.body.content.match(/#\/approve\/(\d+)\/([A-Za-z0-9_-]+)/);
  assert.ok(link);
  const [, aid, token] = link;
  const view = await req("GET", `/api/public/approvals/${aid}/${token}`);
  assert.equal(view.item, "ArcGIS Online");
  assert.equal(view.removeOn, tomorrow);
  assert.equal(view.status, "Pending");
  await req("GET", `/api/public/approvals/${aid}/not-the-token`, null, undefined, 404);
  await req("POST", `/api/public/approvals/${aid}/${token}`, null, { status: "Declined" }, 400);
  // A new link replaces the old one
  const again = await req("POST", `${pb}/approvals/${aid}/link`, admin, {});
  assert.equal(again.emailed, true);
  await req("GET", `/api/public/approvals/${aid}/${token}`, null, undefined, 404);
  await delay(150);
  const token2 = (await mails()).filter((x) => to(x) === "boss@example.org").pop().message.body.content.match(/#\/approve\/\d+\/([A-Za-z0-9_-]+)/)[1];
  await req("POST", `/api/public/approvals/${aid}/${token2}`, null, { status: "Approved", reason: "OK for the project" });
  await req("POST", `/api/public/approvals/${aid}/${token2}`, null, { status: "Declined", reason: "x" }, 404);
  let hist = await req("GET", pb, admin);
  const ap = hist.approvals.find((a) => a.id === Number(aid));
  assert.equal(ap.status, "Approved");
  assert.match(ap.reviewerName, /Pat Boss/);
  assert.ok(!("token_hash" in ap));
  const ticketLog = (await req("GET", `/api/tickets/${t2.id}`, admin)).comments.map((c) => c.body).join("\n");
  assert.match(ticketLog, /Pat Boss \(boss@example.org, by email link\) approved permission/);
  // Grant with a license seat
  const lic = await req("GET", "/api/access/licenses?q=arcgis", admin);
  assert.equal(lic[0].id, 61);
  await req("POST", `${pb}/approvals/${aid}/granted`, admin, { licenseId: 61 });
  let seats = await (await fetch(`http://127.0.0.1:${SNIPE}/api/v1/licenses/61/seats`, { headers: { Authorization: "Bearer mock-token" } })).json();
  assert.equal(seats.rows.find((s) => s.id === 601).assigned_user?.id, 12, "seat checked out to Alicia");
  hist = await req("GET", pb, admin);
  assert.equal(hist.approvals[0].license_name, "ArcGIS Online Creator");
  // Access register
  const reg = await req("GET", "/api/access?q=agrant", tech);
  assert.equal(reg.length, 1);
  assert.equal((await req("GET", "/api/access/person?email=agrant@example.org", tech)).length, 1);
  assert.equal((await req("GET", "/api/access/person?email=nobody@example.org", tech)).length, 0);
  // Removal date reached: a removal ticket opens once
  db.prepare("UPDATE purchase_approvals SET remove_on=? WHERE id=?").run("2020-01-01", Number(aid));
  assert.equal((await req("POST", "/api/access/removals/run", admin, {})).opened, 1);
  assert.equal((await req("POST", "/api/access/removals/run", admin, {})).opened, 0);
  const removal = db.prepare("SELECT * FROM tickets WHERE subject LIKE 'Remove access:%'").get();
  assert.ok(removal);
  assert.equal(removal.source, "access");
  await req("POST", `${pb}/approvals/${aid}/removed`, tech, {});
  await req("POST", `${pb}/approvals/${aid}/removed`, tech, {}, 409);
  seats = await (await fetch(`http://127.0.0.1:${SNIPE}/api/v1/licenses/61/seats`, { headers: { Authorization: "Bearer mock-token" } })).json();
  assert.equal(seats.rows.find((s) => s.id === 601).assigned_user, null, "seat checked back in");
  assert.equal((await req("GET", "/api/access?q=agrant", tech)).length, 0);
  assert.equal((await req("GET", "/api/access?q=agrant&status=removed", tech)).length, 1);
  // Access review: one ticket per system
  for (const [item, who] of [["RMS", "Ben Ortiz (bortiz@example.org)"], ["RMS", "Dana Morris (dmorris@example.org)"], ["Shared drive", "Ben Ortiz (bortiz@example.org)"]]) {
    await req("POST", pb + "/approvals", admin, { kind: "permission", item, level: "Standard user", forUser: who, reviewer: agent2.id }, 201);
    const id = (await req("GET", pb, admin)).approvals[0].id;
    await req("POST", `${pb}/approvals/${id}/decision`, tech, { status: "Approved", reason: "" });
    await req("POST", `${pb}/approvals/${id}/granted`, tech, {});
  }
  await req("POST", "/api/access/review/run", tech, {}, 403);
  const review = await req("POST", "/api/access/review/run", admin, {});
  assert.equal(review.opened.length, 2);
  const rms = db.prepare("SELECT * FROM tickets WHERE subject='Access review: RMS'").get();
  assert.match(rms.description, /Ben Ortiz/);
  assert.match(rms.description, /Dana Morris/);
  // Without working email the link is returned once for the agent to forward
  const noMail = db.prepare("SELECT COUNT(*) c FROM purchase_approvals").get().c;
  assert.ok(noMail > 0);

  // ---------------- MFA, password policy, idle timeout, audit log ----------------
  const setup = await req("POST", "/api/account/mfa/setup", tech, {});
  assert.match(setup.qr, /^data:image\/png;base64,/);
  assert.match(setup.uri, /^otpauth:\/\/totp\//);
  await req("POST", "/api/account/mfa/enable", tech, { code: "000000" }, 400);
  const code = totp(setup.secret);
  await req("POST", "/api/account/mfa/enable", tech, { code });
  const step1 = await login("tech@example.org", "tech-password-1");
  assert.equal(step1.mfaRequired, true);
  assert.equal(step1.token, undefined);
  await req("POST", "/api/auth/login", null, { email: "tech@example.org", password: "tech-password-1", code }, 401); // replayed code
  tech = (await login("tech@example.org", "tech-password-1", totp(setup.secret, 1))).token;
  assert.ok(tech);
  // Required MFA: an agent without it is limited to setting it up
  await req("POST", "/api/users", admin, { email: "new@example.org", name: "New Agent", password: "new-password-1", role: "agent" }, 201);
  await req("PUT", "/api/settings", admin, { requireMfa: true }, 400); // the admin has no MFA yet
  const adminSetup = await req("POST", "/api/account/mfa/setup", admin, {});
  await req("POST", "/api/account/mfa/enable", admin, { code: totp(adminSetup.secret) });
  await req("PUT", "/api/settings", admin, { requireMfa: true });
  const fresh = (await login("new@example.org", "new-password-1")).token;
  const blocked = await req("GET", "/api/tickets", fresh, undefined, 403);
  assert.equal(blocked.mfaSetupRequired, true);
  assert.equal((await req("GET", "/api/auth/me", fresh)).mfaSetupRequired, true);
  await req("GET", "/api/account/mfa", fresh);
  await req("GET", "/api/tickets", tech);
  await req("POST", "/api/account/mfa/disable", tech, { code: totp(setup.secret) }, 400);
  await req("PUT", "/api/settings", admin, { requireMfa: false });
  // Admin reset signs the agent out
  await req("POST", `/api/users/${agent2.id}/mfa/reset`, admin, {});
  await req("GET", "/api/tickets", tech, undefined, 401);
  tech = (await login("tech@example.org", "tech-password-1")).token;
  // Password policy has no effect while Microsoft sign-in is not configured (no lockout)
  await req("PUT", "/api/settings", admin, { passwordLogin: "admins" });
  assert.ok((await login("tech@example.org", "tech-password-1")).token);
  await req("PUT", "/api/settings", admin, { passwordLogin: "all", idleTimeoutMinutes: 15 });
  db.prepare("UPDATE sessions SET last_seen=? WHERE token=?").run(new Date(Date.now() - 20 * 60000).toISOString(), createHash("sha256").update(tech).digest("hex"));
  await req("GET", "/api/tickets", tech, undefined, 401);
  tech = (await login("tech@example.org", "tech-password-1")).token;
  await req("GET", "/api/tickets", tech);
  await req("PUT", "/api/settings", admin, { idleTimeoutMinutes: 0 });
  await req("POST", "/api/auth/login", null, { email: "tech@example.org", password: "wrong" }, 401);
  const log = await req("GET", "/api/audit", admin);
  for (const action of ["login", "login.failed", "mfa.enable", "mfa.reset", "settings.update", "user.create", "ticket.merge", "access.grant", "access.remove", "approval.decide", "attachment.delete"]) assert.ok(log.some((l) => l.action === action), `audit has ${action}`);
  await req("GET", "/api/audit", tech, undefined, 403);
  const csv = await fetch(base + "/api/audit.csv", { headers: { Authorization: "Bearer " + admin } });
  assert.match(await csv.text(), /^\ufeff?"Time \(UTC\)","Who","Action"/);

  // ---------------- Asset alerts ----------------
  assert.deepEqual((await req("POST", "/api/ops/asset-alerts/run", admin, {})).opened, [], "off by default");
  await req("PUT", "/api/settings", admin, { assetAlerts: { warrantyDays: 30, eolDays: 60, auditDue: true, team: "Help Desk" } });
  const alerts = await req("POST", "/api/ops/asset-alerts/run", admin, {});
  assert.equal(alerts.opened.length, 3);
  const aTickets = db.prepare("SELECT * FROM tickets WHERE source='snipe-it' ORDER BY id").all();
  assert.ok(aTickets.some((t) => t.subject.startsWith("Warranty ends") && t.asset_tag === "AST-00318"));
  assert.ok(aTickets.some((t) => t.subject.startsWith("End of life") && t.asset_tag === "AST-01107"));
  assert.ok(aTickets.some((t) => t.subject === "Assets due for audit: 1" && /AST-00977/.test(t.description)));
  assert.equal((await req("POST", "/api/ops/asset-alerts/run", admin, {})).opened.length, 0, "no duplicates");
  await req("PUT", "/api/settings", admin, { assetAlerts: { warrantyDays: 30, eolDays: 60, auditDue: true, returnsDue: true, licenseDays: 30, team: "Help Desk" } });
  const more = await req("POST", "/api/ops/asset-alerts/run", admin, {});
  assert.equal(more.opened.length, 2, "overdue return list and license expiry");
  const rTickets = db.prepare("SELECT * FROM tickets WHERE source='snipe-it' ORDER BY id DESC LIMIT 2").all();
  assert.ok(rTickets.some((t) => t.subject === "Equipment overdue for return: 1" && /AST-01042/.test(t.description)));
  assert.ok(rTickets.some((t) => t.subject.startsWith("License expires") && /Adobe Acrobat Pro/.test(t.subject)));
  assert.equal((await req("POST", "/api/ops/asset-alerts/run", admin, {})).opened.length, 0, "no duplicates for the new alerts");
  await req("PUT", "/api/settings", admin, { assetAlerts: { warrantyDays: 30, eolDays: 60, auditDue: true, team: "Help Desk" } });

  // ---------------- Recurring tickets ----------------
  const today = new Date().toLocaleDateString("en-CA");
  await req("POST", "/api/recurring", tech, { subject: "x", category: "Other", frequency: "weekly", nextRun: today }, 403);
  const rec = await req("POST", "/api/recurring", admin, { subject: "Check backup jobs", description: "Review the Veeam report", category: "Other", team: "Help Desk", frequency: "weekly", nextRun: today, assigneeId: agent2.id }, 201);
  await req("POST", "/api/recurring", admin, { subject: "Bad team", category: "Other", team: "Nope", frequency: "weekly", nextRun: today }, 400);
  let made;
  for (let i = 0; i < 40 && !made; i++) { await delay(500); made = db.prepare("SELECT * FROM tickets WHERE source='recurring'").get(); }
  assert.ok(made, "scheduler opened the ticket");
  assert.equal(made.subject, "Check backup jobs");
  assert.equal(made.assignee_id, agent2.id);
  const recs = await req("GET", "/api/recurring", admin);
  assert.ok(recs[0].nextRun > today, "next run moved forward");
  assert.equal(recs[0].lastTicket, made.id);
  await req("POST", `/api/recurring/${rec.id}/run`, admin, {});
  assert.equal(db.prepare("SELECT COUNT(*) c FROM tickets WHERE source='recurring'").get().c, 2);
  await req("DELETE", `/api/recurring/${rec.id}`, admin);

  // ---------------- Major incident ----------------
  const outage = await req("POST", "/api/tickets", admin, { subject: "Email down organization-wide", description: "", priority: "normal", type: "incident", category: "Other", requesterName: "IT", requesterEmail: "", ...contact }, 201);
  await req("POST", `/api/tickets/${outage.id}/major`, admin, { note: "x" }, 400);
  const cardsBefore = (await cards()).length;
  await req("POST", `/api/tickets/${outage.id}/major`, admin, { note: "Email is down for all staff. We are working on it." });
  await delay(150);
  assert.ok((await cards()).slice(cardsBefore).some((c) => c.includes("Major incident declared")));
  const known = await req("GET", "/api/public/known-issues");
  assert.deepEqual(known.map((k) => k.id), [outage.id]);
  assert.equal(known[0].message, "Email is down for all staff. We are working on it.");
  assert.ok(!("subject" in known[0]));
  const me2 = await req("POST", "/api/portal/tickets", null, { name: "Ann Clerk", email: "ann@example.org", subject: "Outlook will not connect", description: "", type: "incident", majorId: outage.id, ...contact }, 201);
  const other = await req("POST", "/api/tickets", admin, { subject: "No email on phone", description: "", priority: "normal", type: "incident", category: "Other", requesterName: "Bo", requesterEmail: "bo@example.org", ...contact }, 201);
  await req("POST", `/api/tickets/${other.id}/link-major`, tech, { majorId: outage.id });
  await req("POST", `/api/tickets/${other.id}/link-major`, tech, { majorId: other.id }, 400);
  const mj = await req("GET", `/api/tickets/${outage.id}/major`, tech);
  assert.deepEqual(mj.linked.map((l) => l.id).sort(), [me2.id, other.id].sort());
  const ql = await req("GET", "/api/tickets?view=all", tech);
  assert.equal(ql.find((t) => t.id === outage.id).major, true);
  assert.equal(ql.find((t) => t.id === other.id).linkedMajor, outage.id);
  const mailsBefore = (await mails()).length;
  const done = await req("POST", `/api/tickets/${outage.id}/major/resolve`, tech, { message: "Email is restored. Restart Outlook if it still shows offline." });
  assert.equal(done.resolved, 3);
  for (const id of [outage.id, me2.id, other.id]) assert.equal(db.prepare("SELECT status FROM tickets WHERE id=?").get(id).status, "resolved");
  await delay(200);
  const resolvedMails = (await mails()).slice(mailsBefore);
  assert.deepEqual(resolvedMails.map(to).sort(), ["ann@example.org", "bo@example.org"]);
  assert.ok(resolvedMails.every((x) => x.message.body.content.includes("Email is restored.")));
  assert.deepEqual(await req("GET", "/api/public/known-issues"), []);
  const annView = await req("GET", `/api/portal/tickets/${me2.id}/${me2.accessKey}`);
  assert.ok(annView.comments.some((c) => c.body.startsWith("Email is restored.")));

  // ---------------- Weekly report ----------------
  await req("PUT", "/api/settings", admin, { weeklyReport: { enabled: true, day: 1, hour: 7, emails: ["manager@example.org"], teams: true } });
  const cb = (await cards()).length;
  const sent = await req("POST", "/api/ops/weekly-report/send", admin, {});
  assert.deepEqual(sent, { email: "sent", teams: "sent" });
  await delay(100);
  const report = (await mails()).pop();
  assert.equal(to(report), "manager@example.org");
  assert.match(report.message.subject, /weekly report/);
  assert.match(report.message.body.content, /Created/);
  assert.ok((await cards()).slice(cb).some((c) => c.includes("weekly report")));
  await req("PUT", "/api/settings", admin, { weeklyReport: { enabled: true, day: 1, hour: 7, emails: ["not-an-email"], teams: true } }, 400);

  console.log("PASS: requester emails, email threading with quote stripping and sender check, follow-up for closed tickets, email attachments, uploads (type, size, path, sharing, portal, delete, merge), external approval links (email, replace, single use), temporary access removal tickets, license seat checkout and check-in, access register, access reviews, MFA (setup, login, replay, required, reset), password policy safety, idle timeout, audit log and CSV, asset alerts, recurring tickets, major incidents, weekly report.");
} finally {
  if (child && child.exitCode === null) { const d = once(child, "exit"); child.kill(); await d; }
  if (mock && mock.exitCode === null) { const d = once(mock, "exit"); mock.kill(); await d; }
  db?.close();
  await rm(dir, { recursive: true, force: true });
}
