// npm run build && node dev/test-documents.mjs
// Structured documents: types with fields, validation, permissions, service links and version history.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15335, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "docs-"));
let child;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`); return t ? JSON.parse(t) : null;
};
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;

  // Starter types
  const starters = await call(tech, "GET", "/api/doc-types");
  assert.deepEqual(starters.map((t) => t.name), ["Network configuration", "Procedure", "Server", "Vendor record"]);
  assert.ok(starters.every((t) => t.fields.every((f) => f.id)), "fields have stable ids");

  // Types: admin only, validation
  const spec = { name: "Radio site", description: "A tower or repeater site.", fields: [
    { label: "Site name", kind: "text", required: true }, { label: "Power", kind: "choice", options: ["Commercial", "Generator", "Battery"] },
    { label: "Install date", kind: "date" }, { label: "Antenna height (ft)", kind: "number" }, { label: "Has backup power", kind: "yesno" }, { label: "Landlord portal", kind: "link" }, { label: "Notes", kind: "longtext" }] };
  await call(tech, "POST", "/api/doc-types", spec, 403);
  await call(admin, "POST", "/api/doc-types", { ...spec, name: "x" }, 400);
  await call(admin, "POST", "/api/doc-types", { ...spec, fields: [{ label: "A", kind: "text" }, { label: "a", kind: "text" }] }, 400);
  await call(admin, "POST", "/api/doc-types", { ...spec, fields: [{ label: "Pick", kind: "choice", options: ["Only one"] }] }, 400);
  await call(admin, "POST", "/api/doc-types", { ...spec, name: "server" }, 409);
  const type = await call(admin, "POST", "/api/doc-types", spec, 201);
  const f = Object.fromEntries(type.fields.map((x) => [x.label, x.id]));

  // Documents: validation
  const doc = { typeId: type.id, title: "Hickory Hill tower", data: { [f["Site name"]]: "Hickory Hill", [f.Power]: "Generator", [f["Install date"]]: "2024-05-01", [f["Antenna height (ft)"]]: 180, [f["Has backup power"]]: true, [f["Landlord portal"]]: "https://example.org/portal" } };
  await call(tech, "POST", "/api/documents", { ...doc, data: { ...doc.data, [f["Site name"]]: "" } }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, data: { ...doc.data, [f.Power]: "Solar" } }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, data: { ...doc.data, [f["Install date"]]: "May 1" } }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, data: { ...doc.data, [f["Antenna height (ft)"]]: "tall" } }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, data: { ...doc.data, [f["Landlord portal"]]: "javascript:alert(1)" } }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, typeId: 9999 }, 400);
  await call(tech, "POST", "/api/documents", { ...doc, serviceId: 9999 }, 400);
  const svc = await call(admin, "POST", "/api/tech-services", { name: "Radio system" }, 201);
  const made = await call(tech, "POST", "/api/documents", { ...doc, serviceId: svc.id }, 201);
  assert.equal(made.data[f["Antenna height (ft)"]], 180); assert.equal(made.serviceName, "Radio system"); assert.equal(made.createdBy, "Terry Tech");

  // Listing and search
  assert.equal((await call(tech, "GET", "/api/documents?q=generator")).length, 1);
  assert.equal((await call(tech, "GET", "/api/documents?q=nothing")).length, 0);
  assert.equal((await call(tech, "GET", `/api/documents?type=${type.id}`))[0].summary.includes("Site name: Hickory Hill"), true);
  assert.equal((await call(tech, "GET", `/api/documents?service=${svc.id}`)).length, 1);

  // Editing keeps history, and renaming a label keeps the answers
  await call(tech, "PUT", `/api/documents/${made.id}`, { title: "Hickory Hill tower", serviceId: svc.id, data: { ...doc.data, [f.Power]: "Battery" } });
  const renamed = await call(admin, "PUT", `/api/doc-types/${type.id}`, { ...spec, fields: type.fields.map((x) => (x.label === "Power" ? { ...x, label: "Power source" } : x)) });
  assert.equal(renamed.fields.find((x) => x.label === "Power source").id, f.Power, "field id is stable");
  assert.equal((await call(tech, "GET", `/api/documents/${made.id}`)).data[f.Power], "Battery");
  await call(tech, "PUT", `/api/documents/${made.id}`, { title: "Hickory Hill tower (north)", serviceId: null, data: { ...doc.data, [f.Power]: "Commercial" } });
  const vers = await call(tech, "GET", `/api/documents/${made.id}/versions`);
  assert.equal(vers.length, 2); assert.equal(vers[1].changedBy, "Terry Tech");
  const oldest = await call(tech, "GET", `/api/documents/${made.id}/versions/${vers[1].id}`);
  assert.equal(oldest.snapshot.data[f.Power], "Generator"); assert.equal(oldest.snapshot.serviceId, svc.id);
  const back = await call(tech, "POST", `/api/documents/${made.id}/versions/${vers[1].id}/restore`);
  assert.equal(back.data[f.Power], "Generator"); assert.equal(back.title, "Hickory Hill tower"); assert.equal(back.serviceId, svc.id);
  assert.ok((await call(tech, "GET", `/api/documents/${made.id}/versions`)).some((v) => v.note === "Before a restore"));
  await call(tech, "GET", `/api/documents/${made.id}/versions/99999`, undefined, 404);

  // Deleting
  await call(admin, "DELETE", `/api/doc-types/${type.id}`, undefined, 409);
  await call(tech, "DELETE", `/api/documents/${made.id}`, undefined, 403);
  await call(admin, "DELETE", `/api/tech-services/${svc.id}`);
  assert.equal((await call(tech, "GET", `/api/documents/${made.id}`)).serviceId, null, "deleting a service unlinks documents");
  await call(admin, "DELETE", `/api/documents/${made.id}`);
  await call(admin, "DELETE", `/api/documents/${made.id}`, undefined, 404);
  await call(admin, "GET", `/api/documents/${made.id}/versions`, undefined, 404);
  await call(admin, "DELETE", `/api/doc-types/${type.id}`);
  console.log("Structured document tests passed");
} finally {
  child?.kill();
  if (child) await once(child, "exit").catch(() => {});
}
