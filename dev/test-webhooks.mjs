// npm run build && node dev/test-webhooks.mjs
// Webhooks against a stand-in receiver: signature, event types, retries, minimal payload, CJIS tickets never sent.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15361, HOOK = 15362, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "wh-"));
let child, rx; const got = []; let failNext = 0;
const call = async (token, method, url, body, expect = 200, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
const waitFor = async (fn, ms = 4000) => { for (let i = 0; i < ms / 50; i++) { if (fn()) return; await delay(50); } assert.ok(fn(), "timed out waiting"); };
try {
  rx = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      got.push({ headers: req.headers, raw: b });
      if (failNext > 0) { failNext--; res.statusCode = 500; return res.end("no"); }
      res.end("ok");
    });
  }).listen(HOOK, "127.0.0.1");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", WEBHOOK_BACKOFF_MS: "0,300,300" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  await call(tech, "GET", "/api/settings/webhooks", null, 403);
  await call(admin, "POST", "/api/settings/webhooks", { name: "x", url: "ftp://a.b/c", events: ["ticket.created"] }, 400);
  await call(admin, "POST", "/api/settings/webhooks", { name: "x", url: "http://169.254.169.254/latest", events: ["ticket.created"] }, 400);
  await call(admin, "POST", "/api/settings/webhooks", { name: "x", url: `http://u:p@127.0.0.1:${HOOK}/`, events: ["ticket.created"] }, 400);
  await call(admin, "POST", "/api/settings/webhooks", { name: "x", url: `http://127.0.0.1:${HOOK}/`, events: [] }, 400);
  const made = await call(admin, "POST", "/api/settings/webhooks", { name: "Receiver", url: `http://127.0.0.1:${HOOK}/hook`, events: ["ticket.created", "ticket.status_changed", "ticket.assigned", "ticket.commented"] }, 201);
  assert.match(made.secret, /^whsec_/);
  const list = await call(admin, "GET", "/api/settings/webhooks");
  assert.equal(JSON.stringify(list).includes(made.secret), false, "secret must not be listed");

  // Test button
  const t0 = await call(admin, "POST", `/api/settings/webhooks/${made.hook.id}/test`, {});
  assert.equal(t0.ok, true);
  const verify = (g, secret) => {
    const ts = g.headers["x-helpdesk-timestamp"];
    const want = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${g.raw}`).digest("hex");
    return g.headers["x-helpdesk-signature"] === want;
  };
  assert.equal(got.at(-1).headers["x-helpdesk-event"], "webhook.test");
  assert.ok(verify(got.at(-1), made.secret), "test signature");
  got.length = 0;

  // Create: payload is minimal
  const mk = (s) => call(admin, "POST", "/api/tickets", { subject: s, description: "Secret detail about the case", requesterName: "Pat Jones", requesterEmail: "pat.jones@example.org", phone: "910-555-0188", department: "Finance", workShift: "Day" }, 201);
  const t1 = await mk("Printer jam");
  await waitFor(() => got.some((g) => g.headers["x-helpdesk-event"] === "ticket.created"));
  const created = got.find((g) => g.headers["x-helpdesk-event"] === "ticket.created");
  assert.ok(verify(created, made.secret), "created signature");
  assert.equal(verify(created, "wrong"), false);
  const p = JSON.parse(created.raw);
  assert.equal(p.ticket.id, t1.id); assert.equal(p.ticket.subject, "Printer jam");
  for (const bad of ["Secret detail", "pat.jones", "910-555", "accessKey"]) assert.equal(created.raw.includes(bad), false, `payload leaked ${bad}`);
  await call(admin, "PUT", `/api/tickets/${t1.id}/tags`, { tags: ["Printer Jam", "floor-2"] });

  // Status change and comment
  got.length = 0;
  await call(admin, "PATCH", `/api/tickets/${t1.id}`, { status: "pending" });
  await waitFor(() => got.some((g) => g.headers["x-helpdesk-event"] === "ticket.status_changed"));
  const sc = JSON.parse(got.find((g) => g.headers["x-helpdesk-event"] === "ticket.status_changed").raw);
  assert.equal(sc.change.to, "pending"); assert.deepEqual(sc.ticket.tags, ["floor-2", "printer-jam"]);
  await call(admin, "POST", `/api/tickets/${t1.id}/comments`, { body: "Private reply text", kind: "note" }, 201);
  await waitFor(() => got.some((g) => g.headers["x-helpdesk-event"] === "ticket.commented"));
  const cm = got.find((g) => g.headers["x-helpdesk-event"] === "ticket.commented");
  assert.equal(JSON.parse(cm.raw).comment.kind, "note"); assert.equal(cm.raw.includes("Private reply"), false);

  // Priority change is not subscribed
  got.length = 0;
  await call(admin, "PATCH", `/api/tickets/${t1.id}`, { priority: "high" });
  await delay(700);
  assert.equal(got.some((g) => g.headers["x-helpdesk-event"] === "ticket.priority_changed"), false);

  // Retry: first answer fails, second works
  got.length = 0; failNext = 1;
  const t2 = await mk("Retry me");
  await waitFor(() => got.filter((g) => g.headers["x-helpdesk-event"] === "ticket.created").length >= 2);
  const log = (await call(admin, "GET", "/api/settings/webhooks")).deliveries.filter((d) => d.ticketId === t2.id);
  assert.deepEqual(log.map((d) => [d.attempt, !!d.ok]).sort(), [[1, false], [2, true]]);

  // CJIS ticket is never sent
  got.length = 0;
  const t3 = await mk("CJIS thing");
  await call(admin, "PUT", `/api/tickets/${t3.id}/cjis`, { flagged: true, system: "CAD" });
  got.length = 0;
  await call(admin, "PATCH", `/api/tickets/${t3.id}`, { status: "pending" });
  await call(admin, "POST", `/api/tickets/${t3.id}/comments`, { body: "x", kind: "reply" }, 201);
  await delay(900);
  assert.equal(got.some((g) => g.raw.includes("CJIS thing")), false, "CJIS ticket must not be sent");

  // Disabled hooks send nothing; rotate changes the secret; delete
  await call(admin, "PUT", `/api/settings/webhooks/${made.hook.id}`, { active: false });
  got.length = 0; await mk("Quiet"); await delay(700);
  assert.equal(got.length, 0);
  await call(admin, "PUT", `/api/settings/webhooks/${made.hook.id}`, { active: true });
  const rot = await call(admin, "POST", `/api/settings/webhooks/${made.hook.id}/rotate`, {});
  assert.notEqual(rot.secret, made.secret);
  await call(admin, "POST", `/api/settings/webhooks/${made.hook.id}/test`, {});
  assert.ok(verify(got.at(-1), rot.secret) && !verify(got.at(-1), made.secret));
  await call(admin, "DELETE", `/api/settings/webhooks/${made.hook.id}`, null);
  assert.equal((await call(admin, "GET", "/api/settings/webhooks")).hooks.length, 0);
  console.log("webhooks: all checks passed");
} finally { child?.kill(); rx?.close(); }
