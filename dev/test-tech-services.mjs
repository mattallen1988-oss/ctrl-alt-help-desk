// npm run build && node dev/test-tech-services.mjs
// Technical service catalog: records, dependencies, ticket links and outage impact.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15328, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "techsvc-"));
let child, mock;
const SNIPE = 15329;
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
};
try {
  mock = spawn(process.execPath, ["dev/mock-snipeit.mjs"], { stdio: "ignore", env: { ...process.env, MOCK_PORT: String(SNIPE) } });
  await delay(400);
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", SNIPEIT_URL: `http://127.0.0.1:${SNIPE}`, SNIPEIT_API_TOKEN: "mock-token", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;

  assert.deepEqual(await call(admin, "GET", "/api/tech-services"), [], "starts empty without demo data");
  await call(tech, "POST", "/api/tech-services", { name: "Network" }, 403);

  const net = await call(admin, "POST", "/api/tech-services", { name: "Network and internet", category: "Infrastructure", criticality: "critical", hours: "24x7", owner: "Network lead", recovery: "2 hours" }, 201);
  const ad = await call(admin, "POST", "/api/tech-services", { name: "Active Directory", category: "Infrastructure", criticality: "high", dependsOn: [net.id] }, 201);
  const mail = await call(admin, "POST", "/api/tech-services", { name: "Email", category: "Business apps", dependsOn: [ad.id], cjis: true }, 201);

  // Validation
  await call(admin, "POST", "/api/tech-services", { name: "network and internet" }, 409);
  await call(admin, "POST", "/api/tech-services", { name: "X" }, 400);
  await call(admin, "POST", "/api/tech-services", { name: "Bad link", url: "javascript:alert(1)" }, 400);
  await call(admin, "POST", "/api/tech-services", { name: "Bad team", team: "No such team" }, 400);
  await call(admin, "POST", "/api/tech-services", { name: "Ghost dep", dependsOn: [9999] }, 400);
  await call(admin, "PUT", `/api/tech-services/${net.id}`, { name: net.name, dependsOn: [net.id] }, 400);
  await call(admin, "PUT", `/api/tech-services/${net.id}`, { name: net.name, dependsOn: [mail.id] }, 400); // would loop
  await call(admin, "PUT", "/api/tech-services/9999", { name: "Nope" }, 404);

  // Both roles read; impact follows the dependencies
  let list = await call(tech, "GET", "/api/tech-services");
  const get = (id) => list.find((s) => s.id === id);
  assert.deepEqual(get(net.id).dependents.sort(), [ad.id, mail.id].sort());
  assert.deepEqual(get(mail.id).dependsOn, [ad.id]);
  assert.equal(get(net.id).status.level, "ok");

  // A ticket links to a service and a note records it
  const t = await call(admin, "POST", "/api/tickets", { subject: "Email is slow", description: "x", requesterName: "Sam", requesterEmail: "s@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day" }, 201);
  assert.equal((await call(tech, "GET", `/api/tickets/${t.id}/service`)).service, null);
  await call(tech, "PUT", `/api/tickets/${t.id}/service`, { serviceId: 9999 }, 400);
  const linked = await call(tech, "PUT", `/api/tickets/${t.id}/service`, { serviceId: mail.id });
  assert.equal(linked.service.name, "Email");
  assert.deepEqual(linked.service.dependsOnNames.sort(), ["Active Directory", "Network and internet"]);
  const comments = JSON.stringify(await call(admin, "GET", `/api/tickets/${t.id}`));
  assert.ok(comments.includes("Service set to Email"));
  list = await call(admin, "GET", "/api/tech-services");
  assert.equal(get(mail.id).openTickets, 1);

  // An outage on the network shows as affected on everything that depends on it
  await call(tech, "POST", "/api/outages", { title: "Core switch down", impact: "outage", body: "Working on it", serviceId: 9999 }, 400);
  const post = await call(tech, "POST", "/api/outages", { title: "Core switch down", impact: "outage", body: "Working on it", serviceId: net.id }, 201);
  assert.equal(post.serviceName, "Network and internet");
  list = await call(admin, "GET", "/api/tech-services");
  assert.equal(get(net.id).status.level, "outage");
  assert.equal(get(ad.id).status.level, "affected");
  assert.equal(get(mail.id).status.level, "affected");
  assert.equal(get(mail.id).status.via[0].service, "Network and internet");
  assert.equal((await call(tech, "GET", `/api/tickets/${t.id}/service`)).service.status.level, "affected");
  assert.ok(!JSON.stringify(await (await fetch(base + "/api/public/status")).json()).includes("Network and internet"), "the public page does not name internal services");
  await call(tech, "POST", `/api/outages/${post.id}/updates`, { state: "resolved", body: "Fixed" });
  list = await call(admin, "GET", "/api/tech-services");
  assert.ok(list.every((s) => s.status.level === "ok"), "resolving clears the impact");

  // Vendor contact and rep
  await call(admin, "PUT", `/api/tech-services/${mail.id}`, { name: mail.name, dependsOn: [ad.id], cjis: true, vendor: "Microsoft", vendorRep: "Jo Reed", vendorPhone: "800-555-0100", vendorEmail: "jo@example.com", vendorAccount: "EA-1234" });
  const vm = (await call(tech, "GET", "/api/tech-services")).find((s) => s.id === mail.id);
  assert.deepEqual([vm.vendorRep, vm.vendorPhone, vm.vendorEmail, vm.vendorAccount], ["Jo Reed", "800-555-0100", "jo@example.com", "EA-1234"]);
  await call(admin, "PUT", `/api/tech-services/${mail.id}`, { name: mail.name, dependsOn: [ad.id], vendorEmail: "not an email" }, 400);

  // Snipe-IT assets linked to a service
  await call(tech, "POST", `/api/tech-services/${net.id}/assets`, { assetId: 7 }, 403);
  await call(admin, "POST", `/api/tech-services/${net.id}/assets`, { assetId: 99999 }, 404);
  await call(admin, "POST", `/api/tech-services/${net.id}/assets`, { assetId: 7 }, 201);
  await call(admin, "POST", `/api/tech-services/${net.id}/assets`, { assetId: 7 }, 409);
  await call(admin, "POST", `/api/tech-services/9999/assets`, { assetId: 7 }, 404);
  const la = await call(tech, "GET", `/api/tech-services/${net.id}/assets`);
  assert.equal(la.live, true);
  assert.match(la.assets[0].assetTag, /00902$/);
  assert.ok(la.assets[0].status, "live status from Snipe-IT");
  assert.equal((await call(admin, "GET", "/api/tech-services")).find((s) => s.id === net.id).assetCount, 1);
  assert.equal((await call(admin, "GET", "/api/snipeit/assets/7")).services[0].name, net.name, "reverse link on the asset");
  const at = await call(admin, "POST", "/api/tickets", { subject: "Switch down", description: "x", requesterName: "Sam", requesterEmail: "s@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day", assetId: 7 }, 201);
  const sug = await call(admin, "GET", `/api/tickets/${at.id}/service`);
  assert.equal(sug.service, null);
  assert.equal(sug.suggestions[0].id, net.id, "ticket on a linked asset suggests the service");
  await call(admin, "DELETE", `/api/tech-services/${net.id}/assets/7`);
  await call(admin, "DELETE", `/api/tech-services/${net.id}/assets/7`, undefined, 404);
  assert.deepEqual((await call(admin, "GET", `/api/tickets/${at.id}/service`)).suggestions, []);

  // Retire, edit, and delete clean up links
  await call(admin, "PUT", `/api/tech-services/${mail.id}`, { name: "Email and Teams", dependsOn: [ad.id], retired: true });
  assert.equal((await call(admin, "GET", "/api/tech-services")).find((s) => s.id === mail.id).retired, true);
  await call(tech, "DELETE", `/api/tech-services/${mail.id}`, undefined, 403);
  await call(admin, "DELETE", `/api/tech-services/${mail.id}`);
  assert.equal((await call(admin, "GET", `/api/tickets/${t.id}/service`)).service, null);
  await call(admin, "DELETE", `/api/tech-services/${ad.id}`);
  assert.deepEqual((await call(admin, "GET", "/api/tech-services")).find((s) => s.id === net.id).dependents, []);
  console.log("Technical service catalog tests passed");
} finally {
  child?.kill();
  mock?.kill();
  if (child) await once(child, "exit").catch(() => {});
}
