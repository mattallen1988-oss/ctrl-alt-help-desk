// Run after npm run build. Departments drop-down and support team routing, on a disposable database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
const data = await mkdtemp(join(tmpdir(), "hd-teams-")), api = "http://127.0.0.1:15177";
const child = spawn(process.execPath, ["dist/index.cjs"], { env: { ...process.env, NODE_ENV: "production", PORT: "15177", DATA_DIR: data, ADMIN_EMAIL: "t-admin@example.org", ADMIN_PASSWORD: "test-password-admin", SEED_DEMO: "false", TEAMS_WEBHOOK_URL: "", SNIPEIT_URL: "" }, stdio: "ignore" });
async function req(method, path, token, body, expect = 200) {
  const r = await fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json(); assert.equal(r.status, expect, `${method} ${path}: ${JSON.stringify(j)}`); return j;
}
const contact = { phone: "555-0100", workShift: "Day" };
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(api + "/api/health")).ok) break; } catch {} await pause(100); }
  const a = (await req("POST", "/api/auth/login", null, { email: "t-admin@example.org", password: "test-password-admin" })).token;
  const cfg = await req("GET", "/api/public/config");
  assert.ok(cfg.departments.includes("Police"), "public config lists departments");
  // Portal: department must come from the list; case is normalized
  await req("POST", "/api/portal/tickets", null, { name: "Pat", email: "p@example.org", subject: "Broken mouse", ...contact, department: "Basket Weaving" }, 400);
  const p = await req("POST", "/api/portal/tickets", null, { name: "Pat", email: "p@example.org", subject: "Broken mouse", ...contact, department: "police" }, 201);
  let t = (await req("GET", `/api/tickets/${p.id}`, a)).ticket;
  assert.equal(t.department, "Police"); assert.equal(t.team, "Help Desk", "portal goes to default team");
  // Agent create: category routing and explicit team
  const gisAgent = await req("POST", "/api/users", a, { email: "gis@example.org", name: "GIS Analyst", password: "test-password-gis", role: "agent" }, 201);
  const s = await req("GET", "/api/settings", a);
  await req("PUT", "/api/settings", a, { assignmentMode: "load_balanced", supportTeams: s.supportTeams.map((x) => x.name === "GIS" ? { ...x, members: [gisAgent.id] } : x) });
  await req("PUT", "/api/settings", a, { defaultTeam: "Nope" }, 400);
  await req("PUT", "/api/settings", a, { categoryTeams: { Printer: "Nope" } }, 400);
  const routed = await req("POST", "/api/tickets", a, { subject: "MDT offline", category: "Radio / MDT", ...contact, department: "Fire / Rescue" }, 201);
  assert.equal(routed.team, "Public Safety Technology");
  const gis = await req("POST", "/api/tickets", a, { subject: "Parcel layer missing", category: "Software", team: "GIS", ...contact, department: "Planning and Inspections" }, 201);
  assert.equal(gis.team, "GIS"); assert.equal(gis.assigneeId, gisAgent.id, "load balancing stays inside the team");
  await req("POST", "/api/tickets", a, { subject: "Bad team", team: "Nope", ...contact, department: "Police" }, 400);
  // Re-route and department edit
  await req("PATCH", `/api/tickets/${p.id}`, a, { team: "GIS", department: "finance" });
  t = (await req("GET", `/api/tickets/${p.id}`, a)).ticket;
  assert.equal(t.team, "GIS"); assert.equal(t.department, "Finance");
  await req("PATCH", `/api/tickets/${p.id}`, a, { department: "Nope" }, 400);
  // My teams view and filter
  const g = (await req("POST", "/api/auth/login", null, { email: "gis@example.org", password: "test-password-gis" })).token;
  const mine = await req("GET", "/api/tickets?view=myteams", g);
  assert.deepEqual(mine.map((x) => x.id).sort(), [p.id, gis.id].sort());
  assert.equal((await req("GET", "/api/stats", g)).myTeams, 2);
  assert.ok((await req("GET", "/api/tickets?view=all&team=Public%20Safety%20Technology", a)).every((x) => x.team === "Public Safety Technology"));
  // API stays lenient
  const key = (await req("POST", "/api/settings/api-key", a)).apiKey;
  const r = await fetch(api + "/api/v1/tickets", { method: "POST", headers: { "Content-Type": "application/json", "X-API-Key": key }, body: JSON.stringify({ subject: "From script", department: "Some Other Dept" }) });
  assert.equal(r.status, 201);
  console.log("PASS: department list, normalization, rejection, default and category routing, explicit team, team-scoped load balancing, re-routing, My teams view, team filter, settings validation, lenient API.");
} finally { child.kill(); await rm(data, { recursive: true, force: true }); }
