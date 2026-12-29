// npm run build && node dev/test-clients.mjs
// Separate clients: nothing a visitor or requester of one client can reach may name or show another.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const Database = createRequire(import.meta.url)("better-sqlite3");
const PORT = 15398, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "clients-"));
let child;
const raw = (method, url, { token, cookie, body } = {}) => fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(cookie ? { Cookie: cookie } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const call = async (method, url, opts = {}, expect = 200) => { const r = await raw(method, url, opts), t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`); return JSON.parse(t); };
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const token = (await call("POST", "/api/auth/login", { body: { email: "admin@example.org", password: "isolated-password" } })).token;
  const A = "Acme Beads", B = "Borealis Cranes";
  const adm = (method, url, body, expect) => call(method, url, { token, body }, expect);
  await adm("PUT", "/api/settings", { departments: [A, B] });

  // Off: the list works as before
  assert.deepEqual((await call("GET", "/api/public/config")).departments, [A, B]);
  assert.deepEqual(await adm("GET", "/api/settings/clients"), []);
  const who = { phone: "555-010-0000", workShift: "Day", subject: "Printer is broken", description: "It will not print" };
  await call("POST", "/api/portal/tickets", { body: { ...who, name: "Old Olga", email: "olga@acme.example", department: A } }, 201);

  await adm("PUT", "/api/settings", { separateClients: true });
  const links = await adm("GET", "/api/settings/clients");
  const ka = links.find((c) => c.name === A).key, kb = links.find((c) => c.name === B).key;
  assert.match(ka, /^acme-beads-[0-9a-f]{16}$/);
  assert.equal((await adm("GET", "/api/settings/clients"))[0].key, links[0].key, "links stay the same");
  assert.equal((await raw("GET", "/api/settings/clients")).status, 401);
  assert.deepEqual((await call("GET", "/api/public/config")).departments, []);
  assert.deepEqual((await adm("GET", "/api/public/config")).departments, [A, B], "staff still get the list");
  assert.deepEqual(await call("GET", `/api/public/client/${ka}`), { name: A });
  for (const bad of ["acme-beads", encodeURIComponent(B), "x"]) await call("GET", `/api/public/client/${bad}`, {}, 404);

  // The link decides the client. Naming another one gives nothing away.
  const send = (body, expect = 201) => call("POST", "/api/portal/tickets", { body: { ...who, ...body } }, expect);
  const e1 = await send({ name: "Pat", email: "pat@acme.example", department: B }, 400), e2 = await send({ name: "Pat", email: "pat@acme.example", department: "Nobody Inc" }, 400);
  assert.deepEqual(e1, e2, "same answer for a real and a made up client");
  const ta = await send({ name: "Pat Acme", email: "pat@acme.example", client: ka, department: B });
  const tb = await send({ name: "Bo Borealis", email: "bo@borealis.example", client: kb });
  assert.equal((await adm("GET", `/api/tickets/${ta.id}`)).ticket?.department ?? (await adm("GET", `/api/tickets/${ta.id}`)).department, A);
  assert.equal((await call("GET", `/api/portal/tickets/${ta.id}/${ta.accessKey}`)).clientKey, ka);
  await call("GET", `/api/portal/tickets/${tb.id}/${ta.accessKey}`, {}, 404);

  // Notices, known issues, maintenance and articles
  await adm("POST", "/api/outages", { title: "No client chosen", impact: "outage", body: "Which client?" }, 400);
  await adm("POST", "/api/outages", { title: "Bad client", impact: "outage", body: "Which client?", client: "Nobody" }, 400);
  const mark = {};
  for (const [k, client] of [["a", A], ["b", B], ["all", ""]]) {
    const w = (mark[k] = `marker${k}zz`);
    await adm("POST", "/api/outages", { title: `Open ${w}`, impact: "degraded", body: "Working on it", client }, 201);
    const done = await adm("POST", "/api/outages", { title: `Done ${w}`, impact: "degraded", body: "Working on it", client }, 201);
    await adm("POST", `/api/outages/${done.id}/updates`, { state: "resolved", body: "Fixed now" });
    await adm("POST", "/api/maintenance", { title: `Upgrade ${w}`, startsAt: new Date(Date.now() + 36e5).toISOString(), endsAt: new Date(Date.now() + 72e5).toISOString(), client }, 201);
    await adm("POST", "/api/kb", { title: `Gizmo ${w}`, keywords: "gizmo", body: "How to fix the gizmo", audience: "public", client });
  }
  await adm("POST", "/api/maintenance", { title: "None", startsAt: new Date(Date.now() + 36e5).toISOString(), endsAt: new Date(Date.now() + 72e5).toISOString() }, 400);
  const hidden = await adm("POST", "/api/outages", { title: "Staff secret", impact: "degraded", body: "Staff only", portal: false, client: "" }, 201);
  await adm("POST", `/api/outages/${hidden.id}/updates`, { state: "resolved", body: "Fixed now" });
  await adm("POST", `/api/tickets/${ta.id}/major`, { note: "Known markera2zz" });
  await adm("POST", `/api/tickets/${tb.id}/major`, { note: "Known markerb2zz" });
  const pages = async (key, opts) => {
    const q = key === undefined ? "" : `client=${encodeURIComponent(key)}`;
    let all = "";
    for (const u of ["/api/public/config", "/api/public/status", "/api/public/known-issues", "/api/public/maintenance", "/api/portal/templates", "/api/portal/workflows", "/api/portal/kb/suggest?q=gizmo", "/manifest.webmanifest", "/"]) all += await (await raw("GET", u + (u.includes("?") ? "&" : "?") + q, opts)).text();
    return all;
  };
  const check = (text, yes, no, label) => { for (const y of yes) assert.ok(text.includes(y), `${label}: ${y} missing`); for (const n of no) assert.ok(!text.toLowerCase().includes(n.toLowerCase()), `${label}: ${n} leaked`); };
  const isA = ["Open markerazz", "Done markerazz", "Upgrade markerazz", "Gizmo markerazz", "markera2zz"], isB = isA.map((x) => x.replace("markera", "markerb")), all = ["Open markerallzz", "Done markerallzz", "Upgrade markerallzz", "Gizmo markerallzz"];
  const never = ["pat@", "bo@", "Pat Acme", "Bo Borealis", "Staff secret"];
  check(await pages(ka), [...isA, ...all], [...isB, B, "borealis", ...never], "client A");
  check(await pages(kb), [...isB, ...all], [...isA, A, "acme", ...never], "client B");
  check(await pages(), all, [...isA, ...isB, A, B, ...never], "no link");
  check(await pages("wrong"), all, [...isA, ...isB, A, B, ...never], "bad link");

  // Joining a known issue works only inside the same client
  const j1 = await send({ name: "Bea", email: "bea@borealis.example", client: kb, majorId: ta.id }), j2 = await send({ name: "Bea", email: "bea@borealis.example", client: kb, majorId: tb.id });
  const linked = async (id) => (await adm("GET", `/api/tickets/${id}/major`)).linked.map((x) => x.id);
  assert.deepEqual(await linked(ta.id), []); assert.deepEqual(await linked(tb.id), [j2.id]);

  // Staff cannot mix clients by mistake
  await adm("POST", `/api/tickets/${ta.id}/merge`, { sourceIds: [j1.id] }, 409);
  await adm("POST", `/api/tickets/${j1.id}/link-major`, { majorId: ta.id }, 409);
  await adm("POST", `/api/tickets/${ta.id}/watchers`, { email: "bo@borealis.example" }, 409);
  await adm("POST", `/api/tickets/${ta.id}/watchers`, { email: "boss@acme.example" }, 201);
  await adm("POST", `/api/tickets/${j2.id}/merge`, { sourceIds: [j1.id] });

  // My tickets: own requests only, and the right link to send another
  const db = new Database(join(dir, "helpdesk.db"));
  const session = (email) => { const t = crypto.randomBytes(32).toString("base64url"); db.prepare("INSERT INTO requester_sessions(hash,email,expires,created) VALUES(?,?,?,?)").run(crypto.createHash("sha256").update(t).digest("hex"), email, Date.now() + 36e5, new Date().toISOString()); return "hd_req=" + t; };
  const pat = session("pat@acme.example");
  assert.deepEqual((await call("GET", "/api/my/tickets", { cookie: pat })).map((t) => t.id), [ta.id]);
  assert.equal((await call("GET", "/api/my/session", { cookie: pat })).clientKey, ka);
  await call("GET", `/api/my/tickets/${tb.id}`, { cookie: pat }, 404);
  // Somebody at B types Pat's address by mistake: Pat must not be handed B's link
  await send({ name: "Typo", email: "pat@acme.example", client: kb });
  assert.equal((await call("GET", "/api/my/session", { cookie: pat })).clientKey, null);

  // A new link replaces the old one, and a client taken off the list loses its link
  const next = await adm("POST", "/api/settings/clients/new-link", { name: A });
  assert.notEqual(next.key, ka);
  await call("GET", `/api/public/client/${ka}`, {}, 404); await call("GET", `/api/public/client/${next.key}`);
  await adm("PUT", "/api/settings", { departments: [B] });
  await call("GET", `/api/public/client/${next.key}`, {}, 404);
  db.close();
  console.log("PASS: separate clients");
} finally {
  child?.kill();
}
