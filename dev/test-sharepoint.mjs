// npm run build && node dev/test-sharepoint.mjs
// SharePoint import (against a stand-in for Microsoft Graph) and knowledge base version history.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15333, GRAPH_PORT = 15334, base = `http://127.0.0.1:${PORT}`, gbase = `http://127.0.0.1:${GRAPH_PORT}`;
const dir = await mkdtemp(join(tmpdir(), "sp-"));
const docx = await readFile("dev/fixtures/vpn-guide.docx");
const TENANT = "11111111-2222-3333-4444-555555555555", CLIENT = "66666666-7777-8888-9999-000000000000";
let notes = "Reboot the router first.\n\nThen call the vendor.", goodSecret = "right-secret", child, graph, sentAuthToDownload = false;
const file = (id, name, size = 100) => ({ id, name, size, file: {}, webUrl: `https://tenant.sharepoint.com/sites/IT/Shared%20Documents/${name}`, lastModifiedDateTime: "2026-12-01T10:00:00Z", "@microsoft.graph.downloadUrl": `${gbase}/dl/${id}` });
const items = { i1: file("i1", "VPN guide.docx"), i2: file("i2", "network_notes.txt"), i3: file("i3", "photo.png"), i4: file("i4", "Switch config.html"), i5: file("i5", "Empty.txt") };
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`); return t ? JSON.parse(t) : null;
};
try {
  graph = http.createServer(async (req, res) => {
    const u = new URL(req.url, gbase), json = (o, s = 200) => { res.statusCode = s; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    if (u.pathname.startsWith("/dl/")) {
      if (req.headers.authorization) sentAuthToDownload = true;
      const id = u.pathname.slice(4);
      return res.end(id === "i1" ? docx : id === "i2" ? notes : id === "i4" ? "<html><style>p{}</style><h1>Switch</h1><p>VLAN 10 &amp; 20</p></html>" : "");
    }
    if (u.pathname.endsWith("/oauth2/v2.0/token")) {
      const body = new URLSearchParams(await new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); }));
      return body.get("client_secret") === goodSecret ? json({ access_token: "sp-token", expires_in: 3600 }) : json({ error_description: "AADSTS7000215: Invalid client secret" }, 401);
    }
    if (req.headers.authorization !== "Bearer sp-token") return json({}, 401);
    if (u.pathname === "/v1.0/sites/tenant.sharepoint.com:/sites/IT") return json({ id: "site1", displayName: "IT Department" });
    if (u.pathname.startsWith("/v1.0/sites/tenant.sharepoint.com")) return json({}, 404);
    if (u.pathname === "/v1.0/sites/site1/drives") return json({ value: [{ id: "d1", name: "Documents" }] });
    if (u.pathname === "/v1.0/drives/d1/root/children") return json({ value: [file("i3", "photo.png"), { id: "f1", name: "Runbooks", size: 0, folder: { childCount: 1 } }, items.i1, items.i2, items.i4] });
    if (u.pathname === "/v1.0/drives/d1/items/f1/children") return json({ value: [items.i5] });
    const m = /^\/v1.0\/drives\/d1\/items\/([^/]+)$/.exec(u.pathname);
    if (m && items[m[1]]) return json(items[m[1]]);
    return json({}, 404);
  }).listen(GRAPH_PORT, "127.0.0.1");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", MS_GRAPH_BASE: gbase, MS_LOGIN_BASE: gbase, ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;

  // Setup and permissions
  for (const [m, u, b] of [["GET", "/api/sharepoint/config"], ["PUT", "/api/sharepoint/config", {}], ["POST", "/api/sharepoint/test"], ["POST", "/api/sharepoint/site", { url: "https://tenant.sharepoint.com/sites/IT" }], ["GET", "/api/sharepoint/browse?drive=d1"], ["POST", "/api/sharepoint/import", { driveId: "d1", itemIds: ["i1"] }]]) await call(tech, m, u, b, 403);
  assert.equal((await call(admin, "GET", "/api/sharepoint/config")).configured, false);
  await call(admin, "POST", "/api/sharepoint/site", { url: "https://tenant.sharepoint.com/sites/IT" }, 409);
  await call(admin, "PUT", "/api/sharepoint/config", { tenant: "nope", client: CLIENT, secret: "x" }, 400);
  await call(admin, "PUT", "/api/sharepoint/config", { tenant: TENANT, client: CLIENT, secret: "wrong-secret" });
  const cfg = await call(admin, "GET", "/api/sharepoint/config");
  assert.equal(cfg.configured, true); assert.equal(JSON.stringify(cfg).includes("wrong-secret"), false, "secret is never returned");
  assert.match((await call(admin, "POST", "/api/sharepoint/test", undefined, 400)).message, /secret is wrong/);
  await call(admin, "PUT", "/api/sharepoint/config", { tenant: TENANT, client: CLIENT, secret: goodSecret });
  await call(admin, "POST", "/api/sharepoint/test");

  // Site and browsing
  await call(admin, "POST", "/api/sharepoint/site", { url: "http://tenant.sharepoint.com/sites/IT" }, 400);
  await call(admin, "POST", "/api/sharepoint/site", { url: "https://evil.example.com/sites/IT" }, 400);
  await call(admin, "POST", "/api/sharepoint/site", { url: "https://tenant.sharepoint.com/sites/Nope" }, 404);
  const site = await call(admin, "POST", "/api/sharepoint/site", { url: "https://tenant.sharepoint.com/sites/IT/Shared%20Documents/Forms/AllItems.aspx" });
  assert.equal(site.name, "IT Department"); assert.deepEqual(site.libraries, [{ id: "d1", name: "Documents" }]);
  const root = await call(admin, "GET", "/api/sharepoint/browse?drive=d1");
  assert.equal(root.items[0].name, "Runbooks"); assert.equal(root.items[0].folder, true, "folders first");
  assert.equal(root.items.find((x) => x.name === "photo.png").supported, false);
  assert.equal(root.items.find((x) => x.name === "VPN guide.docx").supported, true);
  assert.equal((await call(admin, "GET", "/api/sharepoint/browse?drive=d1&item=f1")).items[0].name, "Empty.txt");
  await call(admin, "GET", "/api/sharepoint/browse?drive=" + encodeURIComponent("../x"), undefined, 400);

  // Import
  await call(admin, "POST", "/api/sharepoint/import", { driveId: "d1", itemIds: [] }, 400);
  const imp = (await call(admin, "POST", "/api/sharepoint/import", { driveId: "d1", itemIds: ["i1", "i2", "i3", "i4", "i5"] })).results;
  const by = Object.fromEntries(imp.map((r) => [r.itemId, r]));
  assert.equal(by.i1.status, "created"); assert.equal(by.i2.status, "created"); assert.equal(by.i4.status, "created");
  assert.equal(by.i3.status, "failed"); assert.match(by.i3.message, /not supported/);
  assert.equal(by.i5.status, "failed"); assert.match(by.i5.message, /no readable text/);
  assert.equal(sentAuthToDownload, false, "the download address is fetched without the Graph token");
  const kb = await call(admin, "GET", "/api/kb");
  const vpn = kb.find((a) => a.title === "VPN guide"), nn = kb.find((a) => a.title === "network notes"), sw = kb.find((a) => a.title === "Switch config");
  assert.ok(vpn && nn && sw);
  assert.equal(vpn.audience, "draft"); assert.match(vpn.body, /Open the VPN client/); assert.match(vpn.body, /VPN setup guide/);
  assert.match(sw.body, /VLAN 10 & 20/); assert.equal(sw.body.includes("p{}"), false, "style blocks are removed");
  assert.equal((await call(tech, "GET", "/api/kb")).some((a) => a.id === vpn.id), false, "drafts stay hidden from agents");
  const src = await call(tech, "GET", "/api/sharepoint/sources");
  assert.equal(src.length, 3); assert.match(src.find((s) => s.articleId === vpn.id).webUrl, /sharepoint\.com/);

  // Re-import: unchanged, then changed with history kept
  assert.equal((await call(admin, "POST", "/api/sharepoint/import", { driveId: "d1", itemIds: ["i2"] })).results[0].status, "unchanged");
  assert.equal((await call(admin, "GET", "/api/kb")).filter((a) => a.title === "network notes").length, 1, "no duplicate article");
  await call(admin, "PUT", `/api/kb/${nn.id}`, { title: "Network notes (edited)", keywords: "net", body: "Local edit of the article text.", audience: "staff" });
  notes = "Reboot the router, then the switch.\n\nThen call the vendor.";
  assert.equal((await call(admin, "POST", `/api/sharepoint/resync/${nn.id}`)).status, "updated");
  const after = (await call(admin, "GET", "/api/kb")).find((a) => a.id === nn.id);
  assert.match(after.body, /then the switch/); assert.equal(after.title, "Network notes (edited)", "title and visibility stay as edited"); assert.equal(after.audience, "staff");
  await call(admin, "POST", "/api/sharepoint/resync/99999", undefined, 404);

  // Version history
  const vers = await call(admin, "GET", `/api/kb/${nn.id}/versions`);
  assert.equal(vers.length, 2, "one before the local edit, one before the re-import");
  assert.equal(vers[0].changedBy, "SharePoint import"); assert.ok(vers[1].changedBy);
  const first = await call(admin, "GET", `/api/kb/${nn.id}/versions/${vers[1].id}`);
  assert.match(first.snapshot.body, /Reboot the router first/);
  await call(tech, "GET", `/api/kb/${nn.id}/versions`, undefined, 403);
  await call(tech, "POST", `/api/kb/${nn.id}/versions/${vers[1].id}/restore`, undefined, 403);
  await call(admin, "POST", `/api/kb/${nn.id}/versions/${vers[1].id}/restore`);
  const restored = (await call(admin, "GET", "/api/kb")).find((a) => a.id === nn.id);
  assert.match(restored.body, /Reboot the router first/); assert.equal(restored.title, "network notes");
  const vers2 = await call(admin, "GET", `/api/kb/${nn.id}/versions`);
  assert.ok(vers2.some((v) => v.note === "Before a restore"), "restoring keeps the state it replaced, so it can be undone");
  await call(admin, "GET", `/api/kb/${nn.id}/versions/99999`, undefined, 404);
  await call(admin, "GET", "/api/kb/99999/versions", undefined, 404);
  console.log("SharePoint import and version history tests passed");
} finally {
  child?.kill(); graph?.close();
  if (child) await once(child, "exit").catch(() => {});
}
