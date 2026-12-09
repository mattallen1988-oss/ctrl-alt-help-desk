// npm run build && node dev/test-snooze.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15323, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "snooze-"));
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
const iso = (d) => new Date(Date.now() - d * 86400000).toISOString();
const t = { subject: "Ticket", description: "Test", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", priority: "normal" };
const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const ids = (r) => (r.tickets ?? r).map((x) => x.id);
try {
  await start();
  const admin = token;
  await call("POST", "/api/users", { name: "view", email: "view@example.org", password: "long-enough-pass-1", role: "viewer" });
  const viewT = (await call("POST", "/api/auth/login", { email: "view@example.org", password: "long-enough-pass-1" }, null)).token;
  const a = (await call("POST", "/api/tickets", { ...t, subject: "Alpha" })).id;
  const b = (await call("POST", "/api/tickets", { ...t, subject: "Bravo" })).id;
  const c = (await call("POST", "/api/tickets", { ...t, subject: "Charlie" })).id;
  const list = async (view) => ids(await call("GET", "/api/tickets?view=" + view));
  assert.ok((await list("open")).includes(a));
  let s0 = await call("GET", "/api/stats");

  // validation
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(-1) }, admin, 400);
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(0) }, admin, 400);
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(200) }, admin, 400);
  await call("POST", `/api/tickets/${a}/snooze`, { until: "soon" }, admin, 400);
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(2) }, viewT, 403);

  // date snooze hides from working queues, shows in snoozed, all and stats
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(2) });
  for (const v of ["open", "mine", "unassigned", "breaching"]) assert.ok(!(await list(v)).includes(a), v);
  assert.ok((await list("snoozed")).includes(a));
  assert.ok((await list("all")).includes(a));
  assert.ok(!(await list("snoozed")).includes(b));
  let d = await call("GET", `/api/tickets/${a}`); assert.equal(d.snooze.until, ymd(2));
  let s1 = await call("GET", "/api/stats"); assert.equal(s1.open, s0.open - 1); assert.equal(s1.snoozed, 1);
  assert.ok(d.comments.some((x) => /Snoozed/i.test(x.body)));

  // wake early
  await call("DELETE", `/api/tickets/${a}/snooze`);
  assert.ok((await list("open")).includes(a));
  assert.equal((await call("GET", `/api/tickets/${a}`)).snooze ?? null, null);

  // wake job: date in the past
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(2) });
  const db = new Database(join(dir, "helpdesk.db"));
  db.prepare("UPDATE ticket_snoozes SET until_date=? WHERE ticket_id=?").run(ymd(-1), a);
  db.close();
  for (let i = 0; i < 90; i++) { if ((await list("open")).includes(a)) break; await delay(1000); }
  assert.ok((await list("open")).includes(a), "woke by date");
  d = await call("GET", `/api/tickets/${a}`); assert.ok(d.comments.some((x) => /Snooze ended/.test(x.body)));

  // until requester replies
  await call("POST", `/api/tickets/${b}/snooze`, { until: null });
  assert.ok(!(await list("open")).includes(b));
  const link = (await call("GET", `/api/tickets/${b}`)).statusLink ?? "";
  const m = /status\/(\d+)\/([^/?#]+)/.exec(link);
  assert.ok(m, "status link " + link);
  await call("POST", `/api/portal/tickets/${m[1]}/${m[2]}/reply`, { body: "Still broken" });
  assert.ok((await list("open")).includes(b), "woke by reply");

  // resolve clears the snooze, resolved or merged cannot be snoozed
  await call("POST", `/api/tickets/${c}/snooze`, { until: ymd(3) });
  await call("PATCH", `/api/tickets/${c}`, { status: "resolved" });
  assert.ok(!(await list("snoozed")).includes(c));
  await call("POST", `/api/tickets/${c}/snooze`, { until: ymd(3) }, admin, 409);

  // survives restart
  await call("POST", `/api/tickets/${a}/snooze`, { until: ymd(4) });
  await stop(); await start();
  assert.ok((await list("snoozed")).includes(a));

  // weekly review leaves snoozed out of exceptions, flags it in all-open
  const rv = await call("GET", "/api/review?all=1");
  const row = (rv.tickets ?? []).find((x) => x.id === a);
  assert.ok(!row || row.flags.includes("Snoozed"));
  console.log("snooze: all checks passed");
} finally { if (child) child.kill(); }
