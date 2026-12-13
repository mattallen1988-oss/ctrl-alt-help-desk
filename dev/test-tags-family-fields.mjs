// npm run build && node dev/test-tags-family-fields.mjs
// Tags, parent and child tickets, custom fields and the REST API additions.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15363, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "tff-"));
let child;
const call = async (token, method, url, body, expect = 200, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  const mk = (s, extra = {}) => call(tech, "POST", "/api/tickets", { subject: s, description: "d", requesterName: "Pat Jones", requesterEmail: "pat.jones@example.org", phone: "910-555-0188", department: "Finance", workShift: "Day", ...extra }, 201);
  const a = await mk("Onboard new hire"), b = await mk("Other ticket");

  // Tags
  let r = await call(tech, "PUT", `/api/tickets/${a.id}/tags`, { tags: ["Onboarding", " New Hire ", "onboarding", "bad!chars"] });
  assert.deepEqual(r.tags, ["badchars", "new-hire", "onboarding"]);
  await call(tech, "PUT", `/api/tickets/${a.id}/tags`, { tags: Array.from({ length: 11 }, (_, i) => "t" + i) }, 400);
  await call(tech, "PUT", `/api/tickets/${b.id}/tags`, { tags: ["onboarding"] });
  assert.equal((await call(tech, "GET", "/api/tags")).find((t) => t.tag === "onboarding").count, 2);
  const filtered = await call(tech, "GET", "/api/tickets?view=all&tag=Onboarding");
  assert.equal(filtered.length, 2); assert.ok(filtered[0].tags.includes("onboarding"));
  assert.equal((await call(tech, "GET", "/api/tickets?view=all&tag=nope")).length, 0);
  await call(tech, "DELETE", "/api/tags/badchars", null, 403);
  await call(admin, "DELETE", "/api/tags/badchars", null);

  // Parent and child
  const kid = await call(tech, "POST", `/api/tickets/${a.id}/children`, { subject: "Order laptop" }, 201);
  const kid2 = await call(tech, "POST", `/api/tickets/${a.id}/children`, { subject: "Create accounts" }, 201);
  let fam = await call(tech, "GET", `/api/tickets/${a.id}/family`);
  assert.equal(fam.children.length, 2); assert.equal(fam.open, 2);
  assert.equal((await call(tech, "GET", `/api/tickets/${kid.id}/family`)).parent.id, a.id);
  await call(tech, "POST", `/api/tickets/${kid.id}/children`, { subject: "grandchild" }, 409);
  await call(tech, "PUT", `/api/tickets/${a.id}/parent`, { parentId: kid.id }, 409);
  await call(tech, "PUT", `/api/tickets/${a.id}/parent`, { parentId: a.id }, 400);
  await call(tech, "PUT", `/api/tickets/${b.id}/parent`, { parentId: a.id });
  assert.equal((await call(tech, "GET", `/api/tickets/${a.id}/family`)).children.length, 3);
  await call(tech, "PUT", `/api/tickets/${b.id}/parent`, { parentId: null });
  const rows = await call(tech, "GET", "/api/tickets?view=all");
  assert.equal(rows.find((t) => t.id === a.id).childCount, 2); assert.equal(rows.find((t) => t.id === kid.id).parentId, a.id);
  // child resolution note
  await call(tech, "PATCH", `/api/tickets/${kid.id}`, { status: "resolved" });
  await call(tech, "PATCH", `/api/tickets/${kid2.id}`, { status: "resolved" });
  const notes = await call(tech, "GET", `/api/tickets/${a.id}`);
  assert.ok(JSON.stringify(notes).includes("child tickets are resolved"), "parent note");
  // Guard
  await call(tech, "PATCH", `/api/tickets/${kid.id}`, { status: "open" });
  await call(tech, "PUT", "/api/settings/family", { blockClose: true }, 403);
  await call(admin, "PUT", "/api/settings/family", { blockClose: true });
  await call(tech, "PATCH", `/api/tickets/${a.id}`, { status: "resolved" }, 409);
  await call(tech, "PATCH", `/api/tickets/${kid.id}`, { status: "resolved" });
  await call(tech, "PATCH", `/api/tickets/${a.id}`, { status: "resolved" });
  await call(admin, "PUT", "/api/settings/family", { blockClose: false });

  // Custom fields
  await call(tech, "POST", "/api/settings/custom-fields", { label: "Start date", type: "date" }, 403);
  const fDate = await call(admin, "POST", "/api/settings/custom-fields", { label: "Start date", type: "date", onForm: true }, 201);
  const fDrop = await call(admin, "POST", "/api/settings/custom-fields", { label: "Badge type", type: "dropdown", options: ["Staff", "Contractor"] }, 201);
  await call(admin, "POST", "/api/settings/custom-fields", { label: "Empty drop", type: "dropdown" }, 400);
  await call(admin, "POST", "/api/settings/custom-fields", { label: "Need laptop", type: "checkbox" }, 201);
  await call(admin, "POST", "/api/settings/custom-fields", { label: "Cost", type: "number" }, 201);
  assert.equal(fDate.key, "start_date");
  await call(tech, "PUT", `/api/tickets/${b.id}/fields`, { values: { start_date: "2026-13-45" } }, 400);
  await call(tech, "PUT", `/api/tickets/${b.id}/fields`, { values: { badge_type: "Alien" } }, 400);
  await call(tech, "PUT", `/api/tickets/${b.id}/fields`, { values: { nope: "x" } }, 400);
  r = await call(tech, "PUT", `/api/tickets/${b.id}/fields`, { values: { start_date: "2027-01-05", badge_type: "Staff", need_laptop: true, cost: "12.5" } });
  assert.equal(r.fields.find((f) => f.key === "start_date").value, "2027-01-05");
  assert.equal(r.fields.find((f) => f.key === "need_laptop").value, "true");
  await call(tech, "PUT", `/api/tickets/${b.id}/fields`, { values: { badge_type: null } });
  assert.equal((await call(tech, "GET", `/api/tickets/${b.id}/fields`)).fields.find((f) => f.key === "badge_type").value, null);
  const withCf = await mk("With fields", { customFields: { start_date: "2027-02-01" } });
  assert.equal((await call(tech, "GET", `/api/tickets/${withCf.id}/fields`)).fields.find((f) => f.key === "start_date").value, "2027-02-01");
  await call(tech, "POST", "/api/tickets", { subject: "Bad field", description: "d", requesterName: "P", requesterEmail: "p@example.org", phone: "910-555-0188", department: "Finance", workShift: "Day", customFields: { cost: "abc" } }, 400);

  // REST API
  const KEY = "test-api-key-123456";
  await call(admin, "PUT", "/api/settings", { apiKey: KEY });
  const h = { "X-API-Key": KEY };
  const spec = await call(null, "GET", "/api/v1/openapi.json");
  assert.equal(spec.openapi.startsWith("3."), true); assert.ok(spec.paths["/api/v1/tickets/{id}"].patch);
  await call(null, "GET", "/api/v1/tickets", null, 401);
  const made = await call(null, "POST", "/api/v1/tickets", { subject: "From monitor", requesterEmail: "m@example.org", tags: ["Monitoring"], customFields: { cost: 5 } }, 201, h);
  const det = await call(null, "GET", `/api/v1/tickets/${made.id}/details`, null, 200, h);
  assert.deepEqual(det.tags, ["monitoring"]); assert.equal(det.customFields.cost, 5);
  const upd = await call(null, "PATCH", `/api/v1/tickets/${made.id}`, { status: "pending", tags: ["monitoring", "ups"], customFields: { cost: 9 } }, 200, h);
  assert.equal(upd.status, "pending"); assert.deepEqual(upd.tags, ["monitoring", "ups"]); assert.equal(upd.customFields.cost, 9);
  await call(null, "PATCH", `/api/v1/tickets/${made.id}`, { status: "weird" }, 400, h);
  await call(null, "PATCH", `/api/v1/tickets/99999`, { status: "open" }, 404, h);
  const l = await call(null, "GET", "/api/v1/tickets?tag=ups&status=pending&limit=5", null, 200, h);
  assert.equal(l.total, 1); assert.equal(l.tickets[0].id, made.id);
  // CJIS tickets are left out of the list
  await call(admin, "PUT", `/api/tickets/${made.id}/cjis`, { flagged: true, system: "CAD" });
  assert.equal((await call(null, "GET", "/api/v1/tickets?tag=ups", null, 200, h)).total, 0);
  console.log("tags, family, fields, api: all checks passed");
} finally { child?.kill(); }
