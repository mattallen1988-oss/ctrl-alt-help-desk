// npm run build && node dev/test-alerts.mjs
// Alert receiver (Uptime Kuma, Alertmanager, generic) and the n8n example workflows, against a local server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15371, HOOK = 15372, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "al-"));
let child, rx; const got = [];
const call = async (token, method, url, body, expect = 200, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
try {
  rx = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push({ headers: req.headers, raw: b }); res.end("ok"); }); }).listen(HOOK, "127.0.0.1");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", WEBHOOK_BACKOFF_MS: "0" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  await call(tech, "GET", "/api/settings/alert-sources", null, 403);
  await call(admin, "POST", "/api/settings/alert-sources", { name: "x", kind: "nope" }, 400);
  await call(null, "POST", "/api/alerts/alrt_doesnotexist", {}, 404);

  const svc = await call(admin, "POST", "/api/tech-services", { name: "Public website" }, 201);
  const kuma = await call(admin, "POST", "/api/settings/alert-sources", { name: "Uptime Kuma", kind: "uptimekuma", priority: "high", serviceId: svc.id, autoResolve: true }, 201);
  assert.match(kuma.token, /^alrt_/);
  assert.equal(JSON.stringify(await call(admin, "GET", "/api/settings/alert-sources")).includes(kuma.token), false, "token must not be listed");
  const K = `/api/alerts/${kuma.token}`;
  const down = (status) => ({ msg: "x", monitor: { id: 7, name: "Town Website", url: "https://example.org" }, heartbeat: { status, time: "2026-12-12 21:00:00", msg: "Request timed out" } });

  // Pending and maintenance are ignored
  assert.equal((await call(null, "POST", K, down(2))).received, 0);
  assert.equal((await call(null, "POST", K, down(3))).received, 0);
  // Down opens one ticket
  const a = await call(null, "POST", K, down(0));
  assert.equal(a.results[0].action, "created");
  const id = a.results[0].ticketId;
  let t = await call(admin, "GET", `/api/tickets/${id}`);
  assert.equal(t.ticket?.subject ?? t.subject, "Town Website is down");
  assert.equal((t.ticket ?? t).priority, "high");
  assert.equal((t.ticket ?? t).source, "alert");
  // Repeats do not open more
  for (let i = 0; i < 3; i++) assert.deepEqual([(await call(null, "POST", K, down(0))).results[0].action, (await call(null, "POST", K, down(0))).results[0].ticketId], ["updated", id]);
  const list = await call(admin, "GET", "/api/tickets?view=all");
  assert.equal(list.filter((x) => x.subject === "Town Website is down").length, 1);
  // Linked to the technical service and tagged
  const link = await call(admin, "GET", `/api/tickets/${id}/service`);
  assert.equal(link.service?.id ?? link.id, svc.id, "linked to the technical service");
  const tg = await call(admin, "GET", `/api/tickets/${id}/tags`);
  assert.ok(JSON.stringify(tg).includes('"alert"'), "tagged alert: " + JSON.stringify(tg));
  // Recovery resolves it
  const up = await call(null, "POST", K, down(1));
  assert.equal(up.results[0].action, "resolved");
  t = await call(admin, "GET", `/api/tickets/${id}`);
  assert.equal((t.ticket ?? t).status, "resolved");
  // Recovery with nothing open is ignored; a second outage opens a new ticket
  assert.equal((await call(null, "POST", K, down(1))).results[0].action, "ignored");
  const again = await call(null, "POST", K, down(0));
  assert.equal(again.results[0].action, "created"); assert.notEqual(again.results[0].ticketId, id);

  // Alertmanager: two alerts, severity mapping, and "leave open" mode
  const am = await call(admin, "POST", "/api/settings/alert-sources", { name: "Alertmanager", kind: "alertmanager", priority: "normal", autoResolve: false }, 201);
  const A = `/api/alerts/${am.token}`;
  const mk = (status) => ({ alerts: [
    { status, fingerprint: "aaa", labels: { alertname: "HostDown", severity: "critical", instance: "srv1:9100" }, annotations: { summary: "srv1 is down", description: "No data for 5 minutes" } },
    { status, fingerprint: "bbb", labels: { alertname: "DiskFull", severity: "warning", instance: "srv2:9100" }, annotations: { summary: "srv2 disk almost full" } },
    { status: "weird", labels: { alertname: "Ignored" } },
  ] });
  const f = await call(null, "POST", A, mk("firing"));
  assert.equal(f.received, 2); assert.deepEqual(f.results.map((r) => r.action), ["created", "created"]);
  const [c1, c2] = f.results.map((r) => r.ticketId);
  assert.equal((await call(admin, "GET", `/api/tickets/${c1}`)).ticket?.priority ?? (await call(admin, "GET", `/api/tickets/${c1}`)).priority, "critical");
  assert.equal((await call(admin, "GET", `/api/tickets/${c2}`)).ticket?.priority ?? (await call(admin, "GET", `/api/tickets/${c2}`)).priority, "normal");
  const r = await call(null, "POST", A, mk("resolved"));
  assert.deepEqual(r.results.map((x) => x.action), ["noted", "noted"]);
  const after = await call(admin, "GET", `/api/tickets/${c1}`);
  assert.notEqual((after.ticket ?? after).status, "resolved", "left open for a person");

  // Generic
  const gen = await call(admin, "POST", "/api/settings/alert-sources", { name: "n8n", kind: "generic" }, 201);
  const G = `/api/alerts/${gen.token}`;
  const g1 = await call(null, "POST", G, { key: "job1", status: "firing", subject: "<b>Backup</b> failed", description: "Exit 2", priority: "critical" });
  assert.equal(g1.results[0].action, "created");
  assert.equal((await call(null, "POST", G, { status: "firing" })).received, 0, "no subject means nothing to do");
  assert.equal((await call(null, "POST", G, [1, 2])).received, 0);
  assert.equal((await call(null, "POST", G, { key: "job1", status: "ok", subject: "Backup" })).results[0].action, "resolved");

  // Dry run test creates nothing
  const before = (await call(admin, "GET", "/api/tickets?view=all")).length;
  const tr = await call(admin, "POST", `/api/settings/alert-sources/${gen.source.id}/test`, {});
  assert.equal(tr.parsed.length, 1);
  assert.equal((await call(admin, "GET", "/api/tickets?view=all")).length, before);

  // Pause, rotate, delete
  await call(admin, "PUT", `/api/settings/alert-sources/${gen.source.id}`, { active: false });
  await call(null, "POST", G, { subject: "x" }, 404);
  await call(admin, "PUT", `/api/settings/alert-sources/${gen.source.id}`, { active: true });
  const rot = await call(admin, "POST", `/api/settings/alert-sources/${gen.source.id}/rotate`, {});
  await call(null, "POST", G, { subject: "x" }, 404);
  await call(null, "POST", `/api/alerts/${rot.token}`, { subject: "y" }, 200);
  await call(admin, "DELETE", `/api/settings/alert-sources/${gen.source.id}`);
  await call(null, "POST", `/api/alerts/${rot.token}`, { subject: "y" }, 404);
  const log = (await call(admin, "GET", "/api/settings/alert-sources")).log;
  assert.ok(log.length >= 8);

  // n8n example files: valid JSON, and the signature check code accepts a real signed webhook and rejects a forged one
  const dirN = new URL("../docs/n8n/", import.meta.url);
  for (const f of ["ticket-alerts-to-ntfy.json", "weekday-open-ticket-digest.json", "open-ticket-from-any-trigger.json"]) {
    const w = JSON.parse(readFileSync(new URL(f, dirN), "utf8"));
    assert.ok(w.name && w.nodes.length >= 3 && w.connections);
    for (const n of w.nodes) assert.ok(n.id && n.name && n.type && n.position);
    for (const from of Object.keys(w.connections)) assert.ok(w.nodes.some((n) => n.name === from));
  }
  const wf1 = JSON.parse(readFileSync(new URL("ticket-alerts-to-ntfy.json", dirN), "utf8"));
  const code = wf1.nodes.find((n) => n.name === "Check signature").parameters.jsCode;
  const hook = await call(admin, "POST", "/api/settings/webhooks", { name: "n8n", url: `http://127.0.0.1:${HOOK}/h`, events: ["ticket.created"] }, 201);
  await call(null, "POST", G.replace(G.split("/").pop(), (await call(admin, "POST", "/api/settings/alert-sources", { name: "n8n2", kind: "generic" }, 201)).token), { subject: "Hook me" });
  for (let i = 0; i < 60 && !got.length; i++) await delay(100);
  assert.ok(got.length, "webhook delivered");
  const run = async (headers, raw, secret) => {
    const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFn("require", "$input", code.replace("PASTE_THE_WEBHOOK_SECRET_HERE", secret));
    return fn.call({ helpers: { getBinaryDataBuffer: async () => Buffer.from(raw) } }, (await import("node:module")).createRequire(import.meta.url), { first: () => ({ json: { headers } }) });
  };
  const d = got[0];
  const ok = await run(d.headers, d.raw, hook.secret);
  assert.equal(ok[0].json.event, "ticket.created");
  await assert.rejects(run(d.headers, d.raw, "whsec_wrong"), /signature/);
  await assert.rejects(run(d.headers, d.raw + " ", hook.secret), /signature/);
  await assert.rejects(run({ ...d.headers, "x-helpdesk-timestamp": "1000" }, d.raw, hook.secret), /signature/);
  console.log("alerts: all checks passed");
} finally { child?.kill(); rx?.close(); }
