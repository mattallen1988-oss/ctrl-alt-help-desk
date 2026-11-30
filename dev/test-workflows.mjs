// Run after npm run build. Multi-team workflows on a disposable database with a local Teams webhook.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createHttps } from "node:https";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
const cards = [];
const record = (req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { cards.push({ path: req.url, body: b }); res.end("ok"); }); };
const hook = createServer(record).listen(18199);
const data = await mkdtemp(join(tmpdir(), "hd-workflows-")), api = "http://127.0.0.1:15199";
// Team channels must be https, so a throwaway self-signed listener stands in for a team's Teams channel.
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1", "-days", "1", "-keyout", join(data, "k.pem"), "-out", join(data, "c.pem")], { stdio: "ignore" });
const teamHook = createHttps({ key: await readFile(join(data, "k.pem")), cert: await readFile(join(data, "c.pem")) }, record).listen(18198);
const cardText = (c) => JSON.parse(c.body).attachments[0].content.body.map((b) => b.text ?? (b.facts ?? []).map((f) => `${f.title}: ${f.value}`).join("\n")).join("\n");
const child = spawn(process.execPath, ["dist/index.cjs"], { env: { ...process.env, NODE_ENV: "production", PORT: "15199", DATA_DIR: data, ADMIN_EMAIL: "w-admin@example.org", ADMIN_PASSWORD: "test-password-admin", SEED_DEMO: "false", NODE_TLS_REJECT_UNAUTHORIZED: "0", TEAMS_WEBHOOK_URL: "http://127.0.0.1:18199/hook", SNIPEIT_URL: "" }, stdio: "ignore" });
async function req(method, path, token, body, expect = 200) {
  const r = await fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json(); assert.equal(r.status, expect, `${method} ${path}: ${JSON.stringify(j)}`); return j;
}
const contact = { phone: "555-0100", department: "Human Resources", workShift: "Day" };
const login = async (email, password) => (await req("POST", "/api/auth/login", null, { email, password })).token;
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(api + "/api/health")).ok) break; } catch {} await pause(100); }
  const a = await login("w-admin@example.org", "test-password-admin");
  const mk = async (email, name) => ({ ...(await req("POST", "/api/users", a, { email, name, password: "test-password-x1", role: "agent" }, 201)), token: await login(email, "test-password-x1") });
  const hd = await mk("hd@example.org", "Help Desk Tech"), sec = await mk("sec@example.org", "Security Analyst"), gis = await mk("gis2@example.org", "GIS Analyst");
  const s = await req("GET", "/api/settings", a);
  const members = { "Help Desk": [hd.id], Security: [sec.id], GIS: [gis.id], Telecom: [hd.id], Applications: [hd.id] };
  await req("PUT", "/api/settings", a, { supportTeams: s.supportTeams.map((t) => ({ ...t, members: members[t.name] ?? [] })) });

  // Per-team channel for GIS; other teams fall back to the main channel
  await req("PUT", "/api/settings/team-channels", hd.token, { team: "GIS", url: "https://127.0.0.1:18198/gis" }, 403);
  await req("PUT", "/api/settings/team-channels", a, { team: "GIS", url: "http://insecure.example/x" }, 400);
  await req("PUT", "/api/settings/team-channels", a, { team: "Nope", url: "https://127.0.0.1:18198/x" }, 400);
  let view = await req("PUT", "/api/settings/team-channels", a, { team: "GIS", url: "https://127.0.0.1:18198/gis" });
  assert.equal(view.teamChannelHints.GIS, "127.0.0.1:18198"); assert.equal(view.teamChannels, undefined, "channel URL never sent to the browser");
  assert.ok(!JSON.stringify(await req("GET", "/api/settings", a)).includes("/gis"), "channel URL masked in settings");
  await req("PUT", "/api/settings", a, { teamChannels: { GIS: "https://evil.example/x" } });
  assert.equal((await req("GET", "/api/settings", a)).teamChannelHints.GIS, "127.0.0.1:18198", "general settings save cannot overwrite channels");
  await req("POST", "/api/settings/team-channels/test", a, { team: "GIS" });
  await req("POST", "/api/settings/team-channels/test", a, { team: "Security" }, 400);
  await pause(300); assert.ok(cards.some((c) => c.path === "/gis" && cardText(c).includes("GIS workflow alerts will post here")), "team channel test card");

  // Default templates exist and are editable; validation
  const list = await req("GET", "/api/workflows", hd.token);
  const onboard = list.find((w) => w.name === "Employee onboarding");
  assert.ok(onboard && list.some((w) => w.name === "Employee offboarding"), "default templates seeded");
  await req("POST", "/api/workflows", hd.token, { name: "X", steps: [] }, 403);
  await req("POST", "/api/workflows", a, { name: "Bad team", steps: [{ stage: 1, title: "Do it", team: "Nope" }] }, 400);
  await req("POST", "/api/workflows", a, { name: "Employee onboarding", steps: [{ stage: 1, title: "Dup", team: "GIS" }] }, 409);
  const small = await req("POST", "/api/workflows", a, { name: "GIS data request", autoResolve: true, steps: [{ stage: 2, title: "Publish layer", team: "GIS" }, { stage: 1, title: "Approve access", team: "Security" }] }, 201);
  assert.equal(small.steps[0].title, "Approve access", "steps sorted by stage");
  assert.equal((await req("GET", "/api/portal/workflows")).some((w) => w.id === small.id), false, "non-portal template hidden from portal");

  // Agent creates a ticket with the workflow
  const t = await req("POST", "/api/tickets", hd.token, { subject: "New hire: Jane Doe", ...contact, workflowId: small.id }, 201);
  let runs = await req("GET", `/api/tickets/${t.id}/workflows`, hd.token);
  let [approve, publish] = runs[0].tasks;
  assert.equal(approve.status, "open"); assert.equal(publish.status, "waiting");
  await pause(300);
  const secCard = cards.find((c) => c.path === "/hook" && cardText(c).includes("Workflow step ready for Security"));
  assert.ok(secCard, "Security card goes to the main channel");
  assert.match(cardText(secCard), /Approve access/); assert.match(cardText(secCard), /Stage: 1 of 2/); assert.match(cardText(secCard), /Workflow: GIS data request/);
  assert.ok(!cards.some((c) => cardText(c).includes("ready for GIS")), "no GIS alert before its stage opens");
  await req("POST", `/api/tickets/${t.id}/workflows`, a, { templateId: small.id }, 409);
  assert.equal((await req("GET", "/api/stats", sec.token)).teamTasks, 1);
  assert.equal((await req("GET", "/api/workflow-tasks", sec.token)).tasks[0].id, approve.id);
  await req("POST", `/api/workflow-tasks/${approve.id}`, gis.token, { action: "complete" }, 403);
  await req("POST", `/api/workflow-tasks/${publish.id}`, gis.token, { action: "complete" }, 409);
  await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "skip" }, 400);
  await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "assign", assigneeId: gis.id }, 403);
  await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "assign", assigneeId: sec.id });
  runs = await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "complete", note: "Approved by supervisor" });
  assert.equal(runs[0].tasks[1].status, "open", "stage 2 unlocked");
  await pause(300);
  const gisCards = cards.filter((c) => cardText(c).includes("Workflow step ready for GIS"));
  assert.equal(gisCards.length, 1); assert.equal(gisCards[0].path, "/gis", "GIS card goes to the GIS channel");
  assert.match(cardText(gisCards[0]), /Publish layer/); assert.match(cardText(gisCards[0]), /Stage: 2 of 2/);
  await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "complete" }, 409);
  // Reopen re-blocks later stage
  runs = await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "reopen", note: "Wrong group" });
  assert.equal(runs[0].tasks[0].status, "open"); assert.equal(runs[0].tasks[1].status, "waiting");
  await req("POST", `/api/workflow-tasks/${approve.id}`, sec.token, { action: "complete" });
  runs = await req("POST", `/api/workflow-tasks/${publish.id}`, gis.token, { action: "complete", note: "Layer shared" });
  assert.equal(runs[0].status, "Complete");
  const detail = await req("GET", `/api/tickets/${t.id}`, hd.token);
  assert.equal(detail.ticket.status, "resolved", "auto-resolved on completion");
  assert.ok(detail.comments.some((c) => c.body.includes("Workflow complete")));
  await req("POST", `/api/workflow-tasks/${publish.id}`, gis.token, { action: "reopen" }, 409);

  // Portal onboarding, then cancel rules
  const portalFlows = await req("GET", "/api/portal/workflows");
  assert.ok(portalFlows.some((w) => w.id === onboard.id));
  await req("POST", "/api/portal/tickets", null, { name: "HR Person", email: "hr@example.org", subject: "New hire: Sam Lee", ...contact, type: "request", workflowId: small.id }, 400);
  const p = await req("POST", "/api/portal/tickets", null, { name: "HR Person", email: "hr@example.org", subject: "New hire: Sam Lee", ...contact, type: "incident", workflowId: onboard.id }, 201);
  runs = await req("GET", `/api/tickets/${p.id}/workflows`, a);
  assert.equal(runs[0].tasks.filter((x) => x.status === "open").length, 2, "onboarding stage 1 has two parallel steps");
  await pause(300);
  const sam = cards.filter((c) => cardText(c).includes("New hire: Sam Lee") && cardText(c).includes("Workflow step ready for"));
  assert.deepEqual(sam.map((c) => cardText(c).match(/ready for (.+)/)[1]).sort(), ["Help Desk", "Security"], "one card per team");
  // Turning the toggle off stops workflow alerts; clearing a channel falls back to main
  await req("PUT", "/api/settings", a, { teamsNotifyWorkflow: false });
  view = await req("PUT", "/api/settings/team-channels", a, { team: "GIS", url: "" });
  assert.equal(view.teamChannelHints.GIS, undefined);
  assert.equal((await req("GET", `/api/tickets/${p.id}`, a)).ticket.type, "request");
  await req("POST", `/api/tickets/${p.id}/workflows/${runs[0].id}/cancel`, gis.token, {}, 403);
  runs = await req("POST", `/api/tickets/${p.id}/workflows/${runs[0].id}/cancel`, a, { reason: "Hire withdrawn" });
  assert.equal(runs[0].status, "Cancelled"); assert.ok(runs[0].tasks.every((x) => x.status === "cancelled"));
  assert.equal((await req("GET", "/api/stats", sec.token)).teamTasks, 0);
  // Deleting a template keeps history; disabled templates cannot start
  await req("PUT", `/api/workflows/${small.id}`, a, { ...small, active: false });
  await req("POST", "/api/tickets", hd.token, { subject: "Should fail", ...contact, workflowId: small.id }, 400);
  await req("DELETE", `/api/workflows/${small.id}`, a);
  assert.equal((await req("GET", `/api/tickets/${t.id}/workflows`, a))[0].status, "Complete");
  // REST API can start a workflow too
  const key = (await req("POST", "/api/settings/api-key", a)).apiKey;
  const r = await fetch(api + "/api/v1/tickets", { method: "POST", headers: { "Content-Type": "application/json", "X-API-Key": key }, body: JSON.stringify({ subject: "Offboarding: Pat Q", workflowId: list.find((w) => w.name === "Employee offboarding").id }) });
  const apiTicket = await r.json(); assert.equal(r.status, 201);
  assert.equal((await req("GET", `/api/tickets/${apiTicket.id}/workflows`, a))[0].status, "Running");
  const wf = () => cards.filter((c) => cardText(c).includes("Workflow step ready for")).length;
  const before = wf();
  await req("POST", "/api/tickets", hd.token, { subject: "Quiet flow", ...contact, workflowId: onboard.id }, 201);
  await pause(300); assert.equal(wf(), before, "toggle off sends no workflow cards");
  // Removing a team forgets its channel
  await req("PUT", "/api/settings", a, { teamsNotifyWorkflow: true });
  const cur = await req("GET", "/api/settings", a);
  await req("PUT", "/api/settings", a, { supportTeams: [...cur.supportTeams, { name: "Facilities", members: [] }] });
  await req("PUT", "/api/settings/team-channels", a, { team: "Facilities", url: "https://127.0.0.1:18198/fac" });
  await req("PUT", "/api/settings", a, { supportTeams: cur.supportTeams });
  assert.equal((await req("GET", "/api/settings", a)).teamChannelHints.Facilities, undefined, "removed team's channel forgotten");
  console.log("PASS: seeded templates, admin-only editing, team and name validation, stage ordering, portal visibility, start on create, one running workflow, per-team Teams channels (masked, admin-only, https, test card, fallback to main, one card per team, toggle off, removed team), Teams stage card, team task counts, team permissions, waiting-step guard, skip reason, claim rules, stage unlock, reopen re-blocking, completion auto-resolve, portal start, cancel permissions, disabled template, delete keeps history, API start.");
} finally { child.kill(); hook.close(); teamHook.close(); await rm(data, { recursive: true, force: true }); }
