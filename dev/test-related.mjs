// npm run build && node dev/test-related.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15301, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "related-"));
let child, token;
const call = async (method, url, body, tok = token, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.ok(expect === 200 ? r.ok : r.status === expect, `${url} ${r.status} ${t.slice(0, 160)}`); return t ? JSON.parse(t) : null;
};
const start = async () => {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" }, null)).token;
};
const stop = async () => { child.kill(); await once(child, "exit"); };
const mk = (subject, name, email) => call("POST", "/api/tickets", { subject, description: "Test", requesterName: name, requesterEmail: email, phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "normal" });
const reasons = (r, id) => r.related.find((x) => x.id === id)?.reasons ?? null;
try {
  await start();
  const admin = token;
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const view = (await call("POST", "/api/auth/login", { email: "view@example.org", password: "long-enough-pass-1" }, null)).token;
  const db = new Database(join(dir, "helpdesk.db"));

  const t1 = await mk("Cannot connect to VPN from home", "Pat", "pat@example.org");
  const t2 = await mk("VPN will not connect", "Lee", "lee@example.org");
  const t3 = await mk("Printer jam on second floor", "Kim", "kim@example.org");
  await call("GET", `/api/related/${t2.id}`, undefined, null, 401);
  let r = await call("GET", `/api/related/${t2.id}`);
  assert.deepEqual(reasons(r, t1.id), ["Similar subject"]);
  assert.equal(reasons(r, t3.id), null, "unrelated ticket is not listed");
  assert.equal(r.related.find((x) => x.id === t2.id), undefined, "never lists itself");
  await call("GET", `/api/related/99999`, undefined, admin, 404);
  r = await call("GET", `/api/related/${t2.id}`, undefined, view);

  // typing a new ticket
  r = await call("GET", "/api/related?subject=" + encodeURIComponent("vpn connect problem"));
  assert.ok(reasons(r, t1.id) && reasons(r, t2.id));
  r = await call("GET", "/api/related?subject=a");
  assert.equal(r.related.length, 0);

  // same requester still open and same asset
  const t4 = await mk("Keyboard keys stick", "Pat", "pat@example.org");
  db.prepare("UPDATE tickets SET asset_tag=? WHERE id IN (?,?)").run("LT-100", t3.id, t4.id);
  r = await call("GET", `/api/related/${t4.id}`);
  assert.ok(reasons(r, t1.id).some((x) => x.startsWith("Same requester")));
  assert.ok(reasons(r, t3.id).includes("Same asset"));

  // merged and old resolved tickets are left out
  db.prepare("UPDATE tickets SET merged_into=? WHERE id=?").run(t2.id, t1.id);
  r = await call("GET", `/api/related/${t2.id}`);
  assert.equal(reasons(r, t1.id), null, "merged tickets are hidden");
  db.prepare("UPDATE tickets SET merged_into=NULL WHERE id=?").run(t1.id);
  const old = new Date(Date.now() - 10 * 86400000).toISOString();
  db.prepare("UPDATE tickets SET status='resolved', resolved_at=? WHERE id=?").run(old, t1.id);
  r = await call("GET", `/api/related/${t2.id}`);
  assert.equal(reasons(r, t1.id), null, "tickets resolved over 7 days ago are left out");
  db.prepare("UPDATE tickets SET status='open', resolved_at=NULL WHERE id=?").run(t1.id);

  // surge: three different people, same problem, within two hours
  assert.equal(r.surge, 0);
  const t5 = await mk("VPN connect fails again", "Sam", "sam@example.org");
  r = await call("GET", `/api/related/${t5.id}`);
  assert.equal(r.surge, 3, "three reports from different people");
  db.prepare("UPDATE tickets SET created_at=? WHERE id IN (?,?)").run(old, t1.id, t2.id);
  r = await call("GET", `/api/related/${t5.id}`);
  assert.equal(r.surge, 0, "old reports do not count");
  db.close();

  // knowledge base suggestions
  await call("POST", "/api/kb", { title: "Replace a toner cartridge", keywords: "printer", body: "Open the front cover, remove the old cartridge and fit the new toner.", audience: "staff" }, admin, 200).catch(async () => {});
  const sug = (q) => call("GET", "/api/kb/suggest?q=" + encodeURIComponent(q));
  const has = async (q) => (await sug(q)).some((a) => a.title === "Replace a toner cartridge");
  assert.ok(await has("printer is broken"), "keyword match");
  assert.ok(await has("front cover opens"), "two words found in the body");
  assert.ok(!(await has("cover")), "one body word alone is too weak");
  await call("GET", "/api/kb/suggest?q=printer", undefined, null, 401);

  // help link
  assert.match((await call("GET", "/api/public/config", undefined, null)).helpUrl, /^https:\/\/github\.com\//);
  const st = await call("GET", "/api/settings");
  await call("PUT", "/api/settings", { ...st, helpUrl: "javascript:alert(1)" }, admin, 400);
  await call("PUT", "/api/settings", { ...st, helpUrl: "https://wiki.example.org/help" }, admin);
  assert.equal((await call("GET", "/api/public/config", undefined, null)).helpUrl, "https://wiki.example.org/help");
  await call("PUT", "/api/settings", { ...st, helpUrl: "" }, admin);
  assert.equal((await call("GET", "/api/public/config", undefined, null)).helpUrl, "");
  console.log("related tickets, suggestions and help link: ok");
} finally { await stop().catch(() => {}); }
