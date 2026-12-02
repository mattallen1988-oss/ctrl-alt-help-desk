// npm run build && node dev/test-imap.mjs
// Uses a local test IMAP server and a local test SMTP server. No real mailbox or Microsoft 365 is involved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
const require = createRequire(import.meta.url);
const hoodiecrow = require("hoodiecrow-imap");
const { SMTPServer } = require("smtp-server");
const { simpleParser } = require("mailparser");

const PORT = 15260, IMAP = 11430, SMTP = 11250, base = `http://127.0.0.1:${PORT}`, path = "/api/settings/email-intake";
const dir = await mkdtemp(join(tmpdir(), "imap-intake-"));
let child, db, token, goodPass = "testpass";
const sent = [];

const imapServer = hoodiecrow({ storage: { INBOX: { messages: [{ raw: msg({ from: "Old Sender <old@example.org>", subject: "Before activation", body: "Already in the inbox", id: "old@x" }), internaldate: new Date("2020-01-01") }] } } });
await new Promise((r) => imapServer.listen(IMAP, "127.0.0.1", r));
const smtpServer = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS"], allowInsecureAuth: true,
  onAuth(a, _s, cb) { a.username === "desk@example.org" && a.password === "smtp-pass" ? cb(null, { user: 1 }) : cb(new Error("bad login")); },
  async onData(stream, _s, cb) { sent.push(await simpleParser(stream)); cb(); },
});
await new Promise((r) => smtpServer.listen(SMTP, "127.0.0.1", r));

function msg({ from, subject, body, id, headers = "", html = false, attach = false, to = "desk@example.org" }) {
  const b = "BOUND";
  const head = `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <${id}>\r\nDate: ${new Date().toUTCString()}\r\n${headers}MIME-Version: 1.0\r\n`;
  if (attach) return head + `Content-Type: multipart/mixed; boundary=${b}\r\n\r\n--${b}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n--${b}\r\nContent-Type: text/plain; name="notes.txt"\r\nContent-Disposition: attachment; filename="notes.txt"\r\n\r\nattached text\r\n--${b}--\r\n`;
  return head + `Content-Type: text/${html ? "html" : "plain"}; charset=utf-8\r\n\r\n${body}\r\n`;
}
const add = (m) => imapServer.appendMessage("INBOX", [], false, m);
async function start() {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org",
    EMAIL_INTAKE_ENABLED: "true", EMAIL_SEND_ENABLED: "true", EMAIL_MAILBOX: "desk@example.org",
    IMAP_HOST: "127.0.0.1", IMAP_PORT: String(IMAP), IMAP_SECURE: "false", IMAP_USER: "testuser", IMAP_PASSWORD: goodPass,
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(SMTP), SMTP_SECURE: "false", SMTP_REQUIRE_TLS: "false", SMTP_USER: "desk@example.org", SMTP_PASSWORD: "smtp-pass", SMTP_FROM: "Help Desk <desk@example.org>" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await api("/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
}
async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const d = once(child, "exit"); child.kill(); await d; } }
async function api(url, body) { const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); assert.equal(r.status, 200, url); return r.json(); }
const check = () => api(path + "/check", {});
const tickets = () => db.prepare("SELECT * FROM tickets ORDER BY id").all();

try {
  await start();
  let s = await api(path);
  assert.equal(s.provider, "imap"); assert.ok(s.ready); assert.ok(!JSON.stringify(s).includes("testpass"));
  db = new Database(join(dir, "helpdesk.db"), { readonly: true });
  await delay(1500); s = await check();
  assert.equal(s.error, ""); assert.ok(s.lastSuccess); assert.equal(tickets().length, 0, "mail already in the inbox is not imported");

  add(msg({ from: "Staff Member <STAFF@example.org>", subject: "Battery request", body: "Please send two AA batteries.", id: "m1@x", attach: true }));
  s = await check();
  let rows = tickets();
  assert.equal(rows.length, 1); assert.equal(rows[0].requester_email, "staff@example.org"); assert.equal(rows[0].source, "email"); assert.match(rows[0].description, /two AA batteries/);
  assert.equal(s.imported, 1);
  const att = db.prepare("SELECT name FROM attachments WHERE ticket_id=?").all(rows[0].id);
  assert.deepEqual(att.map((a) => a.name), ["notes.txt"]);

  await check(); assert.equal(tickets().length, 1, "a second check does not duplicate");

  add(msg({ from: "Out of Office <staff2@example.org>", subject: "Automatic reply", body: "away", id: "a1@x", headers: "Auto-Submitted: auto-replied\r\n" }));
  add(msg({ from: "desk@example.org", subject: "From the desk itself", body: "loop", id: "a2@x" }));
  add(msg({ from: "List <news@example.org>", subject: "Newsletter", body: "bulk", id: "a3@x", headers: "Precedence: bulk\r\n" }));
  add(msg({ from: "Mail Delivery <mailer-daemon@example.org>", subject: "Undeliverable", body: "bounce", id: "a4@x" }));
  await check(); assert.equal(tickets().length, 1, "automatic and loop mail is ignored");

  add(msg({ from: "staff@example.org", subject: `Re: [Ticket #${rows[0].id}] Battery request`, body: "Thanks, also one 9 volt.\r\n\r\nOn Mon, someone wrote:\r\n> quoted", id: "m2@x" }));
  await check();
  assert.equal(tickets().length, 1, "a tagged reply joins its ticket");
  const reply = db.prepare("SELECT body FROM comments WHERE ticket_id=? AND kind='reply'").all(rows[0].id);
  assert.ok(reply.some((c) => /9 volt/.test(c.body) && !/quoted/.test(c.body)));

  add(msg({ from: "Other Person <other@example.org>", subject: "", body: "<p>Another &amp; different request</p>", id: "m3@x", html: true }));
  await check();
  rows = tickets(); assert.equal(rows.length, 2); assert.equal(rows[1].subject, "(No subject)"); assert.match(rows[1].description, /Another & different/);

  // Outbound mail goes through SMTP with the configured sender
  await delay(500);
  assert.ok(sent.length >= 1, "an acknowledgement was sent through SMTP");
  assert.ok(sent.some((m) => /staff@example\.org/.test(m.to?.text || "") && /Ticket #/.test(m.subject || "")));
  assert.ok(sent.every((m) => /desk@example\.org/.test(m.from?.text || "")));
  const ml = await api("/api/settings/mail"); assert.ok(ml.ready); assert.equal(ml.mailbox, "desk@example.org"); assert.ok(ml.log.some((l) => l.status === "sent"));

  // Restart: no duplicates, and mail that arrived during the downtime is imported
  await stop(); add(msg({ from: "Late Sender <late@example.org>", subject: "Sent while down", body: "hello", id: "m4@x" }));
  await start(); await delay(1500); s = await check();
  assert.equal(tickets().length, 3); assert.equal(s.imported, 4);

  // A wrong password is reported in plain words and retried later
  await stop(); goodPass = "wrong"; await start(); await delay(1500); s = await check();
  assert.match(s.error, /user name or password/); assert.ok(s.retryAt);
  console.log("PASS: IMAP baseline, parsing, attachment, deduplication, loop filtering, tagged replies, HTML mail, SMTP sending, restart recovery and sign-in errors.");
} finally {
  await stop(); db?.close(); imapServer.close?.(); smtpServer.close(); await rm(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(), 200).unref();
}
