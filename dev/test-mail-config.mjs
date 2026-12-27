// npm run build && node dev/test-mail-config.mjs
// Covers email settings saved in the app: validation, encrypted password, live reload, login-name fallback, reset.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
const require = createRequire(import.meta.url);
const hoodiecrow = require("hoodiecrow-imap");
const { SMTPServer } = require("smtp-server");
const { simpleParser } = require("mailparser");

const PORT = 15280, IMAP = 11440, SMTP = 11260, base = `http://127.0.0.1:${PORT}`, path = "/api/settings/email-config";
const dir = await mkdtemp(join(tmpdir(), "mail-config-"));
let child, token;
const sent = [];
const imapServer = hoodiecrow({ storage: { INBOX: { messages: [] } } });
await new Promise((r) => imapServer.listen(IMAP, "127.0.0.1", r));
const smtpServer = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS"], allowInsecureAuth: true,
  onAuth(a, _s, cb) { a.username === "desk@example.org" && a.password === "testpass" ? cb(null, { user: 1 }) : cb(new Error("bad login")); },
  async onData(stream, _s, cb) { sent.push(await simpleParser(stream)); cb(); } });
await new Promise((r) => smtpServer.listen(SMTP, "127.0.0.1", r));

async function start() {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org", SMTP_REQUIRE_TLS: "false" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).body.token;
}
async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const d = once(child, "exit"); child.kill(); await d; } }
async function call(method, url, body, tok = token) {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
}
const form = (o = {}) => ({ provider: "imap", preset: "other", address: "desk@example.org", receive: true, send: true, login: "testuser", password: "testpass", folder: "INBOX",
  imapHost: "127.0.0.1", imapPort: IMAP, imapSecure: false, smtpHost: "127.0.0.1", smtpPort: SMTP, smtpSecure: false, smtpLogin: "desk@example.org", fromName: "Help Desk", tenant: "", client: "", ...o });

try {
  await start();
  let r = await call("GET", path);
  assert.equal(r.status, 200); assert.equal(r.body.source, "environment"); assert.equal(r.body.passwordSet, false);
  assert.equal((await call("GET", path, undefined, "bad")).status === 200, false, "needs a sign-in");

  // validation
  assert.equal((await call("PUT", path, form({ address: "nope" }))).status, 400);
  assert.equal((await call("PUT", path, form({ password: "" }))).status, 400, "password required the first time");
  assert.equal((await call("PUT", path, form({ imapPort: 99999 }))).status, 400);

  // tests: good, wrong password and a login name that needs the fallback
  r = await call("POST", path + "/test", form());
  assert.equal(r.status, 200); assert.ok(r.body.imap.ok, JSON.stringify(r.body)); assert.ok(r.body.smtp.ok, JSON.stringify(r.body));
  r = await call("POST", path + "/test", form({ password: "wrong", smtpLogin: "" }));
  assert.equal(r.body.smtp.ok, false); assert.ok(!JSON.stringify(r.body).includes("wrong"));
  r = await call("POST", path + "/test", form({ imapHost: "127.0.0.1", imapPort: 9 }));
  assert.equal(r.body.imap.ok, false); assert.match(r.body.imap.message, /Cannot connect/);

  r = await call("POST", path + "/test", form({ login: "testuser@example.org", send: false }));
  assert.ok(r.body.imap.ok, JSON.stringify(r.body)); assert.equal(r.body.imap.user, "testuser", "falls back to the name part");

  // save and live reload
  r = await call("PUT", path, form());
  assert.equal(r.status, 200); assert.equal(r.body.source, "app"); assert.equal(r.body.passwordSet, true);
  assert.ok(!JSON.stringify(r.body).includes("testpass"), "password is never returned");
  r = await call("GET", "/api/settings/email-intake"); assert.equal(r.body.provider, "imap"); assert.ok(r.body.ready);
  r = await call("POST", "/api/settings/mail".replace("mail", "email-config/send-test"), {});
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result, "sent"); assert.equal(sent.length, 1);
  assert.match(sent[0].from.text, /Help Desk/);
  // Every message has a plain text part next to the HTML one
  assert.match(sent[0].text, /This message confirms the help desk can send email\./); assert.ok(sent[0].html);
  assert.equal(sent[0].headers.get("auto-submitted"), "auto-generated");

  // password is encrypted at rest, and a blank password on a later save keeps it
  const db = new Database(join(dir, "helpdesk.db"), { readonly: true });
  const stored = JSON.stringify(db.prepare("SELECT * FROM mail_config").all());
  assert.ok(!stored.includes("testpass") && stored.includes("v1:"), "encrypted");
  r = await call("PUT", path, form({ password: "", folder: "INBOX" })); assert.equal(r.status, 200); assert.equal(r.body.passwordSet, true);
  assert.equal((await call("POST", path + "/send-test", {})).body.result, "sent");
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='mail.config'").get());
  assert.ok(!JSON.stringify(db.prepare("SELECT detail FROM audit_log").all()).includes("testpass"), "audit has no secret");

  // Without a sender name, the name of the help desk is used. The link in a sign-in email is readable without HTML.
  assert.equal((await call("PUT", "/api/settings", { appName: "Desk, Inc. <1>" })).status, 200);
  assert.equal((await call("PUT", path, form({ password: "", fromName: "" }))).status, 200);
  assert.equal((await call("POST", "/api/my/link", { email: "admin@example.org" })).status, 200);
  for (let i = 0; i < 40 && sent.length < 3; i++) await delay(50);
  const link = sent.at(-1);
  assert.deepEqual(link.from.value, [{ address: "desk@example.org", name: "Desk, Inc. <1>" }]);
  assert.match(link.text, /Open my requests:\nhttps:\/\/help\.example\.org\/#\/my\/signin\/[\w-]+\n/);
  assert.ok(!/<\/?(p|div|a|h1)\b/.test(link.text));

  // saved settings survive a restart
  await stop(); await start();
  r = await call("GET", path); assert.equal(r.body.source, "app"); assert.equal(r.body.passwordSet, true);
  assert.equal((await call("POST", path + "/send-test", {})).body.result, "sent");

  // reset to the server environment
  r = await call("DELETE", path); assert.equal(r.body.source, "environment");
  assert.equal((await call("GET", "/api/settings/email-intake")).body.ready, false);
  console.log("mail config tests passed");
} finally { await stop(); imapServer.close?.(); smtpServer.close(); }
process.exit(0);
