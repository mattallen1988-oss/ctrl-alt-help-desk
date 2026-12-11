// npm run build && node dev/test-catalog.mjs
// Service catalog: groups, typical time, search words, and a workflow that starts with the request.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15327, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "catalog-"));
let child, token;
const call = async (method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.ok(r.status === expect || (expect === 200 && r.ok), `${method} ${url} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
};
const portal = async (body) => {
  const r = await fetch(base + "/api/portal/tickets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const t = await r.text(); assert.equal(r.status, 201, `portal ${r.status} ${t.slice(0, 200)}`); return JSON.parse(t);
};
const c = { name: "Sam Staff", email: "staff@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day" };
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await call("POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;

  // The sample services start with a group, a typical time and search words
  const seeded = await call("GET", "/api/portal/templates");
  const pw = seeded.find((t) => t.name === "Password reset or locked out");
  assert.equal(pw.serviceGroup, "Accounts and access");
  assert.equal(pw.eta, "30 minutes");
  assert.ok(pw.keywords.includes("login"));
  assert.equal(pw.workflowId, undefined, "the portal list does not show the workflow link");
  assert.equal(pw.category, undefined, "routing stays hidden");

  // A workflow that is not on the portal, or needs employee details, cannot be linked
  const wf = (steps = [{ stage: 1, title: "Do the first thing", team: "Help Desk" }], extra = {}) => ({ name: "Test flow " + Math.random().toString(36).slice(2, 7), steps, portal: true, ...extra });
  const hidden = await call("POST", "/api/workflows", wf(undefined, { portal: false }), 201);
  const good = { name: "Network drop", description: "A new wall jack", category: "Hardware", serviceGroup: "Computers and devices", eta: "5 business days", cost: "No charge", includes: "Cable run and test", keywords: "ethernet jack cable", fields: [{ id: "room", label: "Room", kind: "text", required: true }], subjectField: "room" };
  await call("POST", "/api/templates", { ...good, workflowId: hidden.id }, 400);
  await call("POST", "/api/templates", { ...good, workflowId: 99999 }, 400);
  const onboarding = (await call("GET", "/api/workflows")).find((w) => w.kind === "onboarding");
  await call("POST", "/api/templates", { ...good, workflowId: onboarding.id }, 400);
  await call("POST", "/api/templates", { ...good, eta: "x".repeat(61) }, 400);

  // A good workflow link saves and starts with the portal request
  const flow = await call("POST", "/api/workflows", wf(), 201);
  const item = await call("POST", "/api/templates", { ...good, workflowId: flow.id }, 201);
  assert.equal(item.workflowId, flow.id);
  assert.equal(item.serviceGroup, "Computers and devices");
  const pub = (await call("GET", "/api/portal/templates")).find((t) => t.id === item.id);
  assert.equal(pub.eta, "5 business days");
  assert.equal(pub.cost, "No charge");
  assert.equal(pub.includes, "Cable run and test");
  const made = await portal({ ...c, templateId: item.id, answers: { room: "204" } });
  const runs = await call("GET", `/api/tickets/${made.id}/workflows`);
  assert.ok(JSON.stringify(runs).includes(flow.name), "the workflow started on its own");

  // An agent who picks the item gets the same workflow
  const agentTicket = await call("POST", "/api/tickets", { subject: "", description: "", requesterName: c.name, requesterEmail: c.email, phone: c.phone, department: c.department, workShift: c.workShift, templateId: item.id, answers: { room: "310" }, priority: "normal", category: "Hardware", type: "request" }, 201);
  assert.ok(JSON.stringify(await call("GET", `/api/tickets/${agentTicket.id}/workflows`)).includes(flow.name));

  // Editing keeps the catalog details; deleting the workflow clears the link
  const edited = await call("PUT", `/api/templates/${item.id}`, { ...good, workflowId: flow.id, eta: "3 business days" });
  assert.equal(edited.eta, "3 business days");
  await call("DELETE", `/api/workflows/${flow.id}`);
  assert.equal((await call("GET", "/api/templates")).find((t) => t.id === item.id).workflowId, null);
  await portal({ ...c, templateId: item.id, answers: { room: "205" } });
  console.log("Service catalog tests passed");
} finally {
  child?.kill();
  if (child) await once(child, "exit").catch(() => {});
}
