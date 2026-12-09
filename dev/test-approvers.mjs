// npm run build && node dev/test-approvers.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15322, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "approvers-"));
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
try {
  await start();
  const admin = token;
  const mk = (n, role = "agent") => call("POST", "/api/users", { name: n, email: n + "@example.org", password: "long-enough-pass-1", role });
  const sam = await mk("sam"), lee = await mk("lee"), kim = await mk("kim");
  const login = async (n) => (await call("POST", "/api/auth/login", { email: n + "@example.org", password: "long-enough-pass-1" }, null)).token;
  const kimT = await login("kim");
  const tk = (await call("POST", "/api/tickets", t)).id;
  const buy = (tok, who, dollars = 500) => call("POST", `/api/tickets/${tk}/procurement/approvals`, { kind: "purchase", item: "Switch", cents: dollars * 100, ...who }, tok, 200);
  const buyBad = (tok, who, dollars = 500) => call("POST", `/api/tickets/${tk}/procurement/approvals`, { kind: "purchase", item: "Switch", cents: dollars * 100, ...who }, tok, 400);
  const perm = (tok, who) => call("POST", `/api/tickets/${tk}/procurement/approvals`, { kind: "permission", item: "Fileshare", level: "Read", forUser: "Pat", ...who }, tok, 200);

  // open mode: any other agent works
  let l = await call("GET", "/api/approvers"); assert.equal(l.restricted, false);
  await buy(admin, { reviewer: sam.id });
  await call("POST", "/api/approvers", { userId: sam.id }, kimT, 403);

  // add approvers
  const a1 = await call("POST", "/api/approvers", { userId: sam.id, scope: "purchase", maxDollars: 1000 }, admin, 201);
  const a2 = await call("POST", "/api/approvers", { name: "Chief Smith", email: "Chief@Example.org", scope: "both" }, admin, 201);
  await call("POST", "/api/approvers", { userId: sam.id }, admin, 409);
  await call("POST", "/api/approvers", { email: "chief@example.org" }, admin, 409);
  await call("POST", "/api/approvers", { name: "No email" }, admin, 400);
  assert.equal(a2.email, "chief@example.org");
  l = await call("GET", "/api/approvers", undefined, kimT); assert.equal(l.restricted, true); assert.equal(l.approvers.length, 2);

  // enforcement
  await buy(admin, { reviewer: sam.id }, 1000);                         // at the limit: ok
  await buyBad(admin, { reviewer: sam.id }, 1001);                      // over the limit
  await buyBad(admin, { reviewer: lee.id });                            // not listed
  await buyBad(admin, { approverEmail: "someone@example.org" });        // not listed
  await buy(admin, { approverEmail: "chief@example.org", approverName: "Chief Smith" }, 50000); // no limit
  await call("POST", `/api/tickets/${tk}/procurement/approvals`, { kind: "permission", item: "Fileshare", level: "Read", forUser: "Pat", reviewer: sam.id }, admin, 400); // purchase only
  await perm(admin, { approverEmail: "CHIEF@example.org" });

  // edit and remove
  await call("PATCH", `/api/approvers/${a1.id}`, { scope: "both", maxDollars: null }, admin);
  await perm(admin, { reviewer: sam.id });
  await buy(admin, { reviewer: sam.id }, 99999);
  await call("DELETE", `/api/approvers/${a1.id}`, undefined, admin);
  await buyBad(admin, { reviewer: sam.id });
  await call("DELETE", `/api/approvers/${a2.id}`, undefined, admin);
  await buy(admin, { reviewer: lee.id });                               // open mode again
  await call("DELETE", `/api/approvers/${a2.id}`, undefined, admin, 404);

  // vendors without quotes or contracts
  let v = await call("GET", "/api/vendors"); assert.equal(v.length, 0);
  const nv = await call("POST", "/api/vendors", { name: "Dell Technologies", contact: "Ann", email: "ann@dell.example", phone: "800-555-0100" }, admin, 201);
  assert.equal(nv.name, "Dell Technologies"); assert.equal(nv.quotes, 0); assert.equal(nv.contact, "Ann");
  await call("POST", "/api/vendors", { name: "x" }, admin, 400);
  await call("POST", "/api/vendors", { name: "Good Vendor", email: "nope" }, admin, 400);
  await call("POST", "/api/vendors", { name: "dell technologies", contact: "Bob" }, admin, 201); // same vendor, updated
  v = await call("GET", "/api/vendors"); assert.equal(v.length, 1); assert.equal(v[0].contact, "Bob"); assert.equal(v[0].email, "");
  // a quote joins the same entry
  await call("POST", `/api/tickets/${tk}/quotes`, { vendor: "DELL Technologies", dollars: 900 });
  v = await call("GET", "/api/vendors"); assert.equal(v.length, 1); assert.equal(v[0].quotes, 1); assert.equal(v[0].contact, "Bob");
  const csv = await (await fetch(base + "/api/export/vendors.csv", { headers: { Authorization: "Bearer " + admin } })).text();
  assert.ok(csv.includes("Contact") && csv.includes("Bob"));
  await call("DELETE", `/api/vendors/${v[0].id}`, undefined, admin);
  v = await call("GET", "/api/vendors"); assert.equal(v.length, 1); assert.equal(v[0].id, null); assert.equal(v[0].contact, ""); // history stays

  await stop(); await start();
  await call("POST", "/api/approvers", { userId: kim.id }, token, 201);
  console.log("PASS: approvers (open mode, add, duplicates, scope, limit, email, edit, remove, admin only) and vendors without quotes (add, update, merge with quotes, csv, remove)");
} finally { try { await stop(); } catch {} }
