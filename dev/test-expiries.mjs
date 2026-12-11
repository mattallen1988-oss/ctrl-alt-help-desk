// npm run build && node dev/test-expiries.mjs
// Domain and certificate expiry tracking: automatic reads (local TLS server, mock RDAP), manual dates, permissions.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import http from "node:http";
import tls from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15330, TLS_PORT = 15332, RDAP_PORT = 15331, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "expiry-"));
let child, rdap, tlsServer;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
};
const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "20", "-subj", "/CN=localhost"], { stdio: "ignore" });
  tlsServer = tls.createServer({ key: await readFile(join(dir, "k.pem")), cert: await readFile(join(dir, "c.pem")) }, (s) => s.end()).listen(TLS_PORT, "127.0.0.1");
  rdap = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/rdap+json");
    if (req.url === "/domain/example.org") return res.end(JSON.stringify({ events: [{ eventAction: "registration", eventDate: "2010-01-01T00:00:00Z" }, { eventAction: "expiration", eventDate: inDays(120) + "T00:00:00Z" }] }));
    res.statusCode = 404; res.end("{}");
  }).listen(RDAP_PORT, "127.0.0.1");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", RDAP_URL: `http://127.0.0.1:${RDAP_PORT}`, ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  const svc = await call(admin, "POST", "/api/tech-services", { name: "Public website" }, 201);

  assert.deepEqual(await call(tech, "GET", "/api/tech-expiries"), []);
  await call(tech, "POST", "/api/tech-expiries", { kind: "domain", name: "example.org" }, 403);
  await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "not a host" }, 400);
  await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "example.org", auto: false }, 400); // manual needs a date
  await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "example.org", auto: false, expires: "2027-02-30x" }, 400);
  await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "example.org", serviceId: 9999 }, 400);

  // Automatic domain read
  const dom = await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "Example.ORG", serviceId: svc.id }, 201);
  assert.equal(dom.name, "example.org");
  assert.equal(dom.expires, inDays(120));
  assert.equal(dom.level, "ok");
  assert.equal(dom.serviceName, "Public website");
  await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "example.org" }, 409);

  // Automatic certificate read, even though it is self signed
  const cert = await call(admin, "POST", "/api/tech-expiries", { kind: "certificate", name: `127.0.0.1:${TLS_PORT}` }, 201);
  assert.ok(cert.daysLeft >= 19 && cert.daysLeft <= 21, `cert days left ${cert.daysLeft}`);
  assert.equal(cert.level, "soon");

  // A failed check keeps the item and says why
  const bad = await call(admin, "POST", "/api/tech-expiries", { kind: "certificate", name: "127.0.0.1:15399" }, 201);
  assert.equal(bad.level, "unknown");
  assert.ok(bad.lastError);
  const missing = await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "nope.example" }, 201);
  assert.match(missing.lastError, /no record/);

  // Manual date, edit, and levels
  const man = await call(admin, "POST", "/api/tech-expiries", { kind: "domain", name: "town.example", auto: false, expires: inDays(3) }, 201);
  assert.equal(man.level, "urgent");
  const old = await call(admin, "PUT", `/api/tech-expiries/${man.id}`, { kind: "domain", name: "town.example", auto: false, expires: inDays(-2) });
  assert.equal(old.level, "expired");
  assert.ok(old.daysLeft < 0);

  // Sorted soonest first, readable by agents
  const list = await call(tech, "GET", "/api/tech-expiries");
  assert.equal(list[0].name, "town.example");
  await call(tech, "POST", `/api/tech-expiries/${dom.id}/check`, undefined, 403);
  assert.equal((await call(admin, "POST", `/api/tech-expiries/${dom.id}/check`)).expires, inDays(120));

  // Deleting a service unlinks its items
  await call(admin, "DELETE", `/api/tech-services/${svc.id}`);
  assert.equal((await call(admin, "GET", "/api/tech-expiries")).find((e) => e.id === dom.id).serviceId, null);
  await call(tech, "DELETE", `/api/tech-expiries/${dom.id}`, undefined, 403);
  await call(admin, "DELETE", `/api/tech-expiries/${dom.id}`);
  await call(admin, "DELETE", `/api/tech-expiries/${dom.id}`, undefined, 404);
  console.log("Expiry tracking tests passed");
} finally {
  child?.kill(); rdap?.close(); tlsServer?.close();
  if (child) await once(child, "exit").catch(() => {});
}
