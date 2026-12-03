// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15291, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "maint-"));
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
const H = 3600e3, iso = (ms) => new Date(Date.now() + ms).toISOString();
try {
  await start();
  const win = { title: "Switch upgrade", message: "Brief drops", startsAt: iso(2 * H), endsAt: iso(4 * H), pauseSla: true, showBanner: true };
  await call("POST", "/api/maintenance", { ...win, endsAt: iso(H) }, token, 400);
  await call("POST", "/api/maintenance", { ...win, endsAt: iso(20 * 24 * H) }, token, 400);
  await call("POST", "/api/maintenance", { ...win, title: "" }, token, 400);
  await call("POST", "/api/maintenance", win, null, 401);
  const a = await call("POST", "/api/maintenance", win);
  assert.equal(a.state, "upcoming");
  const far = await call("POST", "/api/maintenance", { ...win, title: "Far away", startsAt: iso(30 * 24 * H), endsAt: iso(30 * 24 * H + H) });
  const hidden = await call("POST", "/api/maintenance", { ...win, title: "No banner", showBanner: false });
  let pub = await call("GET", "/api/public/maintenance", undefined, null);
  assert.deepEqual(pub.map((w) => w.title), ["Switch upgrade"], "only banner windows within 14 days");
  assert.deepEqual(Object.keys(pub[0]).sort(), ["endsAt", "id", "message", "startsAt", "state", "title"], "nothing private is exposed");
  await call("PUT", `/api/maintenance/${a.id}`, { ...win, title: "Switch upgrade v2" });
  await call("DELETE", `/api/maintenance/${hidden.id}`);
  assert.equal((await call("GET", "/api/maintenance")).find((w) => w.id === hidden.id).state, "cancelled");
  await call("DELETE", `/api/maintenance/${far.id}`);
  await call("DELETE", "/api/maintenance/9999", undefined, token, 404);
  await call("DELETE", `/api/maintenance/${a.id}`);
  pub = await call("GET", "/api/public/maintenance", undefined, null);
  assert.equal(pub.length, 0, "cancelled windows disappear");

  // Active window shows on the wallboard
  const act = await call("POST", "/api/maintenance", { ...win, title: "Active now", startsAt: iso(-H), endsAt: iso(H), pauseSla: false });
  assert.equal(act.state, "active");
  assert.deepEqual((await call("GET", "/api/wallboard")).maintenance, ["Active now"]);
  await call("DELETE", `/api/maintenance/${act.id}`);

  // A window that ended: targets move once, after a restart too
  const tk = await call("POST", "/api/tickets", { subject: "Printer", description: "", priority: "critical", type: "incident", category: "Other", requesterName: "R", requesterEmail: "r@example.org", requesterPhone: "910-555-0100", phone: "910-555-0100", department: "Human Resources", workShift: "Day" });
  const tk2 = await call("POST", "/api/tickets", { subject: "Already answered", description: "", priority: "critical", type: "incident", category: "Other", requesterName: "R", requesterEmail: "r@example.org", requesterPhone: "910-555-0100", phone: "910-555-0100", department: "Human Resources", workShift: "Day" });
  await stop();
  const db = new Database(join(dir, "helpdesk.db"));
  const t0 = Date.now() - 6 * H;
  db.prepare("UPDATE tickets SET created_at=?, first_response_due=?, resolution_due=? WHERE id IN (?,?)").run(new Date(t0).toISOString(), iso(30 * 60e3), iso(24 * H), tk.id, tk2.id);
  db.prepare("UPDATE tickets SET first_response_at=? WHERE id=?").run(new Date(t0 + H).toISOString(), tk2.id);
  const before2 = db.prepare("SELECT first_response_due f FROM tickets WHERE id=?").get(tk2.id);
  const before = db.prepare("SELECT first_response_due f, resolution_due r FROM tickets WHERE id=?").get(tk.id);
  // 24x7 hours so the arithmetic is simple
  const bh = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='businessHours'").get()?.value ?? "null");
  db.prepare("INSERT INTO maintenance_windows(title,message,starts_at,ends_at,pause_sla,show_banner,created_by,created_at) VALUES(?,?,?,?,1,1,'test',?)").run("Done window", "", new Date(Date.now() - 2 * H).toISOString(), new Date(Date.now() - H).toISOString(), new Date().toISOString());
  db.close();
  await start();
  await delay(8000);
  const db2 = new Database(join(dir, "helpdesk.db"));
  const after = db2.prepare("SELECT first_response_due f, resolution_due r FROM tickets WHERE id=?").get(tk.id);
  const after2 = db2.prepare("SELECT first_response_due f, resolution_due r FROM tickets WHERE id=?").get(tk2.id);
  const applied = db2.prepare("SELECT applied FROM maintenance_windows WHERE title='Done window'").get().applied;
  const notes = db2.prepare("SELECT count(*) n FROM comments WHERE ticket_id=? AND body LIKE 'SLA targets extended%'").get(tk.id).n;
  db2.close();
  assert.equal(applied, 1, "window marked applied");
  if (bh && Object.values(bh).length) console.log("business hours configured:", JSON.stringify(bh).slice(0, 80));
  assert.ok(after.r > before.r, "resolution target moved later");
  assert.equal(after2.f, before2.f, "answered ticket keeps its response target");
  assert.ok(after.f > before.f, "unanswered response target moved later");
  assert.equal(notes, 1, "one note on the ticket");
  await stop(); await start(); await delay(8000);
  const db3 = new Database(join(dir, "helpdesk.db"));
  assert.equal(db3.prepare("SELECT resolution_due r FROM tickets WHERE id=?").get(tk.id).r, after.r, "not applied twice");
  db3.close();
  console.log("maintenance tests passed");
} finally { child?.kill(); }
