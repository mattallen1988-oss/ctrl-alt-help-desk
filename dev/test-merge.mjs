// Run after npm run build. Ticket merging on a disposable database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
const data = await mkdtemp(join(tmpdir(), "hd-merge-")), api = "http://127.0.0.1:15201";
const child = spawn(process.execPath, ["dist/index.cjs"], { env: { ...process.env, NODE_ENV: "production", PORT: "15201", DATA_DIR: data, ADMIN_EMAIL: "m-admin@example.org", ADMIN_PASSWORD: "test-password-admin", SEED_DEMO: "false", TEAMS_WEBHOOK_URL: "", SNIPEIT_URL: "" }, stdio: "ignore" });
async function req(method, path, token, body, expect = 200) {
  const r = await fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json(); assert.equal(r.status, expect, `${method} ${path}: ${JSON.stringify(j)}`); return j;
}
const contact = { phone: "555-0100", department: "Human Resources", workShift: "Day" };
const login = async (email, password) => (await req("POST", "/api/auth/login", null, { email, password })).token;
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(api + "/api/health")).ok) break; } catch {} await pause(100); }
  const a = await login("m-admin@example.org", "test-password-admin");
  const tech = await req("POST", "/api/users", a, { email: "tech@example.org", name: "Tech One", password: "test-password-x1", role: "agent" }, 201);
  const tt = await login("tech@example.org", "test-password-x1");
  const portal = (name, email, subject) => req("POST", "/api/portal/tickets", null, { name, email, subject, description: `${subject} details`, ...contact, type: "incident" }, 201);

  // Alice reports the copier twice, Bob reports it once; Carol has an unrelated ticket
  const main = await portal("Alice", "alice@example.org", "Copier jamming");
  const dupe = await portal("Alice", "ALICE@example.org", "Copier still jamming");
  const bob = await portal("Bob", "bob@example.org", "HR copier broken");
  const carol = await portal("Carol", "carol@example.org", "Monitor flicker");
  const path = (t) => `/api/portal/tickets/${t.id}/${t.accessKey}`;

  // Conversation before the merge
  await req("POST", `/api/tickets/${dupe.id}/comments`, a, { kind: "reply", body: "Alice, which tray?", minutes: 5 }, 201);
  await req("POST", `/api/tickets/${dupe.id}/comments`, a, { kind: "note", body: "Probably the fuser", minutes: 10 }, 201);
  await req("POST", `${path(dupe)}/reply`, null, { body: "Tray 2" }, 201);
  await req("POST", `/api/tickets/${bob.id}/comments`, a, { kind: "reply", body: "Bob, private answer for you" }, 201);
  await req("POST", `${path(bob)}/reply`, null, { body: "Bob's secret detail" }, 201);
  await req("POST", `/api/tickets/${dupe.id}/procurement/approvals`, a, { item: "Fuser kit", cents: 12000, reviewer: tech.id }, 201);

  // Validation
  await req("POST", `/api/tickets/${main.id}/merge`, null, { sourceIds: [dupe.id] }, 401);
  await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [] }, 400);
  await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [main.id] }, 400);
  await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [9999] }, 404);
  await req("POST", `/api/tickets/9999/merge`, a, { sourceIds: [dupe.id] }, 404);
  await req("PATCH", `/api/tickets/${carol.id}`, a, { status: "closed" });
  await req("POST", `/api/tickets/${carol.id}/merge`, a, { sourceIds: [dupe.id] }, 409);

  // Running workflow blocks the merge until it is cancelled
  const tpl = (await req("GET", "/api/workflows", a)).find((w) => w.name === "Employee onboarding");
  const runs = await req("POST", `/api/tickets/${bob.id}/workflows`, a, { templateId: tpl.id }, 201);
  const blocked = await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [dupe.id, bob.id] }, 409);
  assert.match(blocked.message, /running workflow/);
  assert.equal((await req("GET", `/api/tickets/${dupe.id}`, a)).mergedInto, null, "failed merge changes nothing");
  await req("POST", `/api/tickets/${bob.id}/workflows/${runs[0].id}/cancel`, a, { reason: "dupe" });

  // Merge Alice's duplicate into the main ticket
  const r = await req("POST", `/api/tickets/${main.id}/merge`, tt, { sourceIds: [dupe.id], note: "Same copier" });
  assert.deepEqual(r, { target: main.id, merged: [dupe.id] });
  let d = await req("GET", `/api/tickets/${dupe.id}`, a);
  assert.equal(d.ticket.status, "closed"); assert.deepEqual(d.mergedInto, { id: main.id, subject: "Copier jamming" });
  assert.ok(d.comments.some((c) => c.kind === "system" && c.body.includes(`Merged into #${main.id}`) && c.body.includes("Same copier")));
  let m = await req("GET", `/api/tickets/${main.id}`, a);
  assert.equal(m.mergedFrom.length, 1); assert.equal(m.mergedFrom[0].id, dupe.id);
  const moved = m.comments.filter((c) => c.mergedFrom === dupe.id);
  assert.equal(moved.length, 4, "original request copy + reply + note + requester reply moved");
  assert.ok(moved[0].body.startsWith(`Original request #${dupe.id}`), "copied request sorts first by its original time");
  assert.equal(m.comments.reduce((s, c) => s + c.minutes, 0), 15, "logged minutes moved");
  assert.ok(m.comments.some((c) => c.kind === "system" && c.body.includes("moved 3 messages, 15 minutes logged, 1 approval")));
  assert.equal((await req("GET", `/api/tickets/${main.id}/procurement`, a)).approvals.length, 1, "approval moved");
  assert.equal((await req("GET", `/api/tickets/${dupe.id}/procurement`, a)).approvals.length, 0);

  // Merged ticket is locked
  await req("PATCH", `/api/tickets/${dupe.id}`, a, { status: "open" }, 409);
  await req("POST", `/api/tickets/${dupe.id}/comments`, a, { kind: "note", body: "x" }, 409);
  await req("POST", `/api/tickets/${dupe.id}/workflows`, a, { templateId: tpl.id }, 409);
  await req("POST", `/api/tickets/${dupe.id}/procurement/approvals`, a, { item: "X", cents: 100, reviewer: tech.id }, 409);
  await req("POST", `/api/tickets/${dupe.id}/merge`, a, { sourceIds: [carol.id] }, 409);
  await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [dupe.id] }, 409);
  await req("POST", `/api/tickets/${dupe.id}/presence`, a, { typing: false });
  const bulk = await req("POST", "/api/tickets/bulk", a, { ids: [dupe.id, carol.id], patch: { priority: "high" } });
  assert.equal(bulk.updated, 1, "bulk skips merged tickets");

  // Bob's ticket merges in; then the main ticket merges into a newer one (chain flattening)
  await req("POST", `/api/tickets/${main.id}/merge`, a, { sourceIds: [bob.id] });
  const keep = await portal("Dana", "dana@example.org", "All copiers down");
  await req("POST", `/api/tickets/${main.id}/comments`, a, { kind: "reply", body: "Before final merge" }, 201);
  await req("POST", `/api/tickets/${keep.id}/merge`, a, { sourceIds: [main.id] });
  for (const t of [dupe, bob, main]) assert.equal((await req("GET", `/api/tickets/${t.id}`, a)).mergedInto.id, keep.id, `#${t.id} points at the final ticket`);
  m = await req("GET", `/api/tickets/${keep.id}`, a);
  assert.deepEqual(m.mergedFrom.map((x) => x.id).sort(), [dupe.id, bob.id, main.id].sort());
  await req("POST", `/api/tickets/${keep.id}/comments`, a, { kind: "reply", body: "Technician update for everyone" }, 201);

  // Portal privacy: each requester sees only their own messages plus technician replies after the merge
  const bodies = async (t) => (await req("GET", path(t))).comments.map((c) => c.body);
  const alice = await bodies(dupe), bobSees = await bodies(bob), danaSees = await bodies(keep);
  assert.ok(alice.includes("Alice, which tray?") && alice.includes("Tray 2") && alice.includes("Technician update for everyone"));
  assert.ok(!alice.includes("Bob's secret detail") && !alice.includes("Bob, private answer for you"), "Alice never sees Bob's messages");
  assert.ok(!alice.includes("Probably the fuser"), "internal notes stay internal");
  assert.ok(!alice.some((b) => b.startsWith(`Original request #${dupe.id}`)), "own request is not shown twice");
  assert.ok(alice.some((b) => b.startsWith(`Original request #${main.id}`)), "same requester sees their other request");
  assert.ok(bobSees.includes("Bob's secret detail") && bobSees.includes("Technician update for everyone"));
  assert.ok(!bobSees.includes("Tray 2") && !bobSees.includes("Alice, which tray?") && !bobSees.some((b) => b.includes("Alice")), "Bob never sees Alice's messages");
  assert.ok(!bobSees.includes("Before final merge"), "replies on another requester's ticket before Bob's ticket joined stay hidden");
  assert.deepEqual(danaSees, ["Technician update for everyone"], "Dana only sees replies after the merge");
  const view = await req("GET", path(bob));
  assert.equal(view.ticket.subject, "HR copier broken", "requester keeps their own subject");
  assert.equal(view.ticket.mergedInto, keep.id); assert.equal(view.ticket.csat, null);

  // Portal reply from a merged request lands on the main ticket and reopens it
  await req("PATCH", `/api/tickets/${keep.id}`, a, { status: "resolved" });
  assert.equal((await req("GET", path(bob))).ticket.status, "resolved", "status comes from the main ticket");
  await req("POST", `${path(bob)}/csat`, null, { rating: 1 }, 400);
  await req("POST", `${path(bob)}/reply`, null, { body: "Still jammed" }, 201);
  m = await req("GET", `/api/tickets/${keep.id}`, a);
  assert.equal(m.ticket.status, "open", "requester reply reopens the main ticket");
  assert.ok(m.comments.some((c) => c.body === "Still jammed" && c.mergedFrom === bob.id));
  assert.ok(!(await bodies(dupe)).includes("Still jammed"), "Alice does not see Bob's new reply");

  // API v1 respects the lock; reports leave out merged duplicates
  const rep = await req("GET", "/api/reports?days=30", a);
  assert.equal(rep.created, 2, "only keep + carol count as created");
  assert.equal(rep.merged, 3);
  console.log("merge tests passed");
} finally {
  child.kill(); await rm(data, { recursive: true, force: true });
}
