// npm run build && node dev/test-branding.mjs
// Custom name and logo: upload rules, public images, page title, manifest and going back to the built-in logo.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15397, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "brand-"));
let child;
const start = async () => {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", APP_NAME: "", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) return; } catch {} await delay(80); }
  throw new Error("The server did not start");
};
const stop = () => new Promise((ok) => { child.once("exit", ok); child.kill(); });
const req = (method, url, token, body, type = "application/json") => fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body ? { "Content-Type": type } : {}) }, body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined });
const json = async (r, status = 200) => { const t = await r.text(); assert.equal(r.status, status, t.slice(0, 300)); return JSON.parse(t); };
const config = async () => json(await req("GET", "/api/public/config"));
try {
  await start();
  const login = async (email, password) => (await json(await req("POST", "/api/auth/login", null, { email, password }))).token;
  const admin = await login("admin@example.org", "isolated-password");
  await json(await req("POST", "/api/users", admin, { email: "agent@example.org", name: "Agent", password: "agent-password-1", role: "agent" }), 201);
  const agent = await login("agent@example.org", "agent-password-1");
  const icon512 = await readFile("client/public/icon-512.png"), icon192 = await readFile("client/public/icon-192.png");
  const put = (kind, token, body) => req("PUT", `/api/settings/branding/${kind}`, token, body, "image/png");

  // Built-in look
  assert.equal((await config()).logoUrl, null);
  assert.equal((await req("GET", "/api/public/logo")).status, 404);
  assert.deepEqual(Buffer.from(await (await req("GET", "/icon-192.png")).arrayBuffer()), icon192);
  assert.equal((await json(await req("GET", "/manifest.webmanifest"))).icons.length, 2);

  // Only admins, only sensible PNG files
  assert.equal((await put("logo", null, icon192)).status, 401);
  assert.equal((await put("logo", agent, icon192)).status, 403);
  assert.equal((await req("DELETE", "/api/settings/branding", agent)).status, 403);
  assert.equal((await put("logo", admin, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"))).status, 400);
  const huge = Buffer.from(icon192); huge.writeUInt32BE(50000, 16);
  assert.equal((await put("logo", admin, huge)).status, 400);
  assert.equal((await put("logo", admin, Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await put("icon", admin, icon192)).status, 400);
  assert.equal((await config()).logoUrl, null);

  // Upload, rename
  await json(await put("logo", admin, icon192));
  const { iconUrl } = await json(await put("icon", admin, icon512));
  await json(await req("PUT", "/api/settings", admin, { appName: 'Smith & Sons <IT> $& "desk"' }));
  const check = async () => {
    const cfg = await config();
    assert.equal(cfg.iconUrl, iconUrl);
    const logo = await req("GET", cfg.logoUrl);
    assert.equal(logo.headers.get("content-type"), "image/png");
    assert.match(logo.headers.get("cache-control"), /immutable/);
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()), icon192);
    assert.deepEqual(Buffer.from(await (await req("GET", "/icon-192.png")).arrayBuffer()), icon512);
    for (const url of ["/", "/index.html", "/some/deep/link"]) {
      const html = await (await req("GET", url)).text();
      assert.ok(html.includes("<title>Smith &amp; Sons &lt;IT&gt; $&amp; &quot;desk&quot;</title>"), url);
      assert.equal(html.split(`href="${iconUrl}"`).length, 3, "tab and phone icons on " + url);
    }
    const m = await json(await req("GET", "/manifest.webmanifest"));
    assert.equal(m.name, 'Smith & Sons <IT> $& "desk"');
    assert.deepEqual(m.icons.map((i) => i.src), [iconUrl]);
  };
  await check();
  await stop(); await start(); await check(); // survives a restart

  // A new logo drops the old icon until its own arrives
  assert.equal((await json(await put("logo", admin, icon512))).iconUrl, null);
  // Back to the built-in logo
  assert.deepEqual(await json(await req("DELETE", "/api/settings/branding", admin)), { logoUrl: null, iconUrl: null });
  assert.equal((await req("GET", "/api/public/logo")).status, 404);
  console.log("PASS: custom name and logo");
} finally {
  child?.kill();
}
