// npm run build && node dev/test-identity-config.mjs
// Covers identity settings saved in the app: validation, encrypted secrets, live effect, agent links, tests against a mock Microsoft, reset.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15290, MS = 15291, base = `http://127.0.0.1:${PORT}`, path = "/api/settings/identity-config";
const T = "11111111-1111-4111-8111-111111111111", C = "22222222-2222-4222-8222-222222222222", OID = "33333333-3333-4333-8333-333333333333";
const dir = await mkdtemp(join(tmpdir(), "identity-config-"));
let child, token, deviceStatus = 200;
const ms = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.includes("/oauth2/v2.0/token")) {
      const p = new URLSearchParams(b);
      if (p.get("client_secret") === "good-secret") return res.end(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
      res.statusCode = 401; return res.end(JSON.stringify({ error_description: "AADSTS7000215: Invalid client secret" }));
    }
    if (req.url.includes("managedDevices")) { res.statusCode = deviceStatus; return res.end(JSON.stringify({ value: [] })); }
    res.statusCode = 404; res.end("{}");
  });
});
await new Promise((r) => ms.listen(MS, "127.0.0.1", r));

async function start() {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password", PUBLIC_URL: "https://help.example.org", MS_LOGIN_BASE: `http://127.0.0.1:${MS}`, MS_GRAPH_BASE: `http://127.0.0.1:${MS}` } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).body.token;
}
async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const d = once(child, "exit"); child.kill(); await d; } }
async function call(method, url, body, tok = token) {
  const r = await fetch(base + url, { method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
}
const form = (o = {}) => ({ entraTenant: T, entraClient: C, entraSecret: "good-secret", entraRedirect: "https://help.example.org/api/auth/entra/callback", intuneTenant: "", intuneClient: "", supportUrl: "", links: {}, ...o });

try {
  await start();
  let r = await call("GET", path);
  assert.equal(r.status, 200); assert.equal(r.body.source, "environment"); assert.equal(r.body.entraSecretSet, false);
  assert.notEqual((await call("GET", path, undefined, "bad")).status, 200, "needs a sign-in");
  assert.equal((await call("GET", "/api/integrations/status")).body.entra, false);

  // validation
  assert.equal((await call("PUT", path, form({ entraTenant: "nope" }))).status, 400, "bad GUID");
  assert.equal((await call("PUT", path, form({ entraSecret: "" }))).status, 400, "secret required first time");
  assert.equal((await call("PUT", path, form({ entraRedirect: "http://help.example.org/api/auth/entra/callback" }))).status, 400, "redirect must be https");
  assert.equal((await call("PUT", path, form({ entraRedirect: "https://help.example.org/wrong" }))).status, 400, "redirect path");
  assert.equal((await call("PUT", path, form({ supportUrl: "https://u:p@x.org/" }))).status, 400, "support url credentials");
  assert.equal((await call("PUT", path, form({ links: { "1": "not-a-guid" } }))).status, 400, "bad object id");
  assert.equal((await call("PUT", path, form({ links: { "999": OID } }))).status, 400, "unknown agent");

  // tests against the mock Microsoft
  r = await call("POST", path + "/test", { section: "entra", form: form() });
  assert.equal(r.body.ok, true, r.body.message);
  r = await call("POST", path + "/test", { section: "entra", form: form({ entraSecret: "wrong" }) });
  assert.equal(r.body.ok, false); assert.match(r.body.message, /secret is wrong or expired/);
  r = await call("POST", path + "/test", { section: "intune", form: form({ intuneTenant: T, intuneClient: C, intuneSecret: "good-secret" }) });
  assert.equal(r.body.ok, true, r.body.message);
  deviceStatus = 403;
  r = await call("POST", path + "/test", { section: "intune", form: form({ intuneTenant: T, intuneClient: C, intuneSecret: "good-secret" }) });
  assert.equal(r.body.ok, false); assert.match(r.body.message, /DeviceManagementManagedDevices/);
  r = await call("POST", path + "/test", { section: "support", form: form({ supportUrl: "http://x.org" }) });
  assert.equal(r.status, 400);

  // save: live effect, secrets hidden and encrypted, links
  r = await call("PUT", path, form({ intuneTenant: T, intuneClient: C, intuneSecret: "good-secret", supportUrl: "https://support.example.org/", links: { "1": OID.toUpperCase() } }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.source, "app"); assert.equal(r.body.entraSecretSet, true); assert.equal(r.body.intuneSecretSet, true);
  assert.equal(JSON.stringify(r.body).includes("good-secret"), false, "secret never returned");
  assert.equal(r.body.agents.find((a) => a.id === 1).oid, OID);
  let st = (await call("GET", "/api/integrations/status")).body;
  assert.deepEqual(st, { entra: true, intune: true, support: true });
  assert.equal((await call("GET", "/api/public/config", undefined, null)).body.entra, true);
  // start redirects to the configured tenant
  const s = await fetch(base + "/api/auth/entra/start", { redirect: "manual" });
  assert.equal(s.status, 302); assert.match(s.headers.get("location"), new RegExp(T));
  // blank secret keeps the old one
  r = await call("PUT", path, form({ entraSecret: "", intuneSecret: "", supportUrl: "https://support.example.org/", intuneTenant: T, intuneClient: C, links: { "1": OID } }));
  assert.equal(r.status, 200); assert.equal(r.body.entraSecretSet, true);
  const db = new Database(join(dir, "helpdesk.db"), { readonly: true });
  const rows = db.prepare("SELECT key,value FROM identity_config").all(); db.close();
  assert.ok(rows.length >= 3 && rows.every((x) => !x.value.includes("good-secret")), "secrets encrypted at rest");
  const audits = (await call("GET", "/api/audit")).body;
  assert.ok(JSON.stringify(audits).includes("identity.config") && !JSON.stringify(audits).includes("good-secret"), "audited without secrets");

  // survives restart
  await stop(); await start();
  r = await call("GET", path);
  assert.equal(r.body.source, "app"); assert.equal(r.body.entraSecretSet, true);
  assert.deepEqual((await call("GET", "/api/integrations/status")).body, { entra: true, intune: true, support: true });

  // reset
  r = await call("DELETE", path);
  assert.equal(r.body.source, "environment");
  assert.deepEqual((await call("GET", "/api/integrations/status")).body, { entra: false, intune: false, support: false });
  console.log("identity config tests passed");
} finally { await stop(); ms.close(); }
