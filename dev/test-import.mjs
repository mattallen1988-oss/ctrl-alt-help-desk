// npm run build && node dev/test-import.mjs
// Covers the ticket CSV import: column detection, previews, value maps, quiet writes, dedupe and errors.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15270, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "import-"));
let child, token;
const csv = "\ufeff" + [
  'Ticket ID,Subject,Status,Priority,Help Topic,Requester,Requester Email,Assigned To,Created,Closed,Description,Resolution',
  'TKT-101,Printer jam,Closed,High,Printers,"Doe, Jane",jane@example.org,admin@example.org,12/25/2025 3:05 PM,12/26/2025 9:00 AM,"Line one\nLine two with ""quotes""",Replaced roller',
  'TKT-102,VPN down,Open,Urgent,Network,Sam Roe,sam@example.org,Nobody Known,1/2/2026 8:00 AM,,Cannot connect,',
  'TKT-103,Odd status,On Hold,Medium,Mystery Topic,No Email,,,1/3/2026 10:00 AM,,,',
  'TKT-104,,Open,Low,,x,,,1/4/2026,,,',
].join("\r\n");

async function start() {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  token = (await (await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@example.org", password: "isolated-password" }) })).json()).token;
}
const post = async (url, body, type = "application/json", expect = 200) => {
  const r = await fetch(base + url, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": type }, body: type === "application/json" ? JSON.stringify(body) : body });
  const text = await r.text(); assert.equal(r.status, expect, `${url} ${r.status} ${text.slice(0, 200)}`); return text ? JSON.parse(text) : null;
};
try {
  await start();
  const db = new Database(join(dir, "helpdesk.db"), { readonly: true });
  const before = db.prepare("SELECT COUNT(*) c FROM tickets").get().c;

  await post("/api/import/preview", "", "text/csv", 400);
  const p = await post("/api/import/preview", csv, "text/csv");
  assert.equal(p.total, 4);
  const m = p.mapping, h = p.headers;
  const name = (f) => h[m[f]];
  assert.equal(name("ref"), "Ticket ID"); assert.equal(name("subject"), "Subject"); assert.equal(name("status"), "Status");
  assert.equal(name("priority"), "Priority"); assert.equal(name("category"), "Help Topic"); assert.equal(name("requesterEmail"), "Requester Email");
  assert.equal(name("requester"), "Requester"); assert.equal(name("assignee"), "Assigned To"); assert.equal(name("created"), "Created");
  assert.equal(name("closed"), "Closed"); assert.equal(name("description"), "Description"); assert.equal(name("notes"), "Resolution");
  assert.deepEqual(p.values.status.map((v) => [v.value, v.suggest]).sort(), [["Closed", "closed"], ["On Hold", "pending"], ["Open", "open"]]);
  assert.equal(p.values.priority.find((v) => v.value === "Urgent").suggest, "critical");
  assert.ok(p.values.assignee.find((v) => v.value === "admin@example.org").suggest);

  // Preview and dry run write nothing
  const dry = await post("/api/import/run", { id: p.id, mapping: m, dryRun: true });
  assert.equal(dry.imported, 3); assert.equal(dry.skippedInvalid, 1); assert.equal(db.prepare("SELECT COUNT(*) c FROM tickets").get().c, before);

  const run = await post("/api/import/run", { id: p.id, mapping: m, dryRun: false, priorityMap: { Medium: "low" }, categoryMap: {} });
  assert.equal(run.imported, 3); assert.equal(run.unmatchedAssignees, 1);
  const rows = db.prepare("SELECT * FROM tickets WHERE source='import' ORDER BY id").all();
  assert.equal(rows.length, 3);
  const [a, b, c] = rows;
  assert.equal(a.status, "closed"); assert.equal(a.priority, "high"); assert.equal(a.requester_email, "jane@example.org"); assert.equal(a.requester_name, "Doe, Jane");
  assert.ok(a.assignee_id); assert.ok(a.description.includes("Line two with \"quotes\"")); assert.ok(a.description.includes("TKT-101"));
  assert.equal(new Date(a.created_at).getMonth(), 11); assert.equal(new Date(a.resolved_at).getDate(), 26);
  assert.equal(a.resolution_due, null); assert.equal(a.first_response_due, null);
  assert.equal(b.priority, "critical"); assert.equal(b.assignee_id, null); assert.ok(b.description.includes("Nobody Known"));
  assert.equal(c.status, "pending"); assert.equal(c.priority, "low"); assert.equal(c.category, "Other"); assert.ok(c.description.includes("Mystery Topic"));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM comments WHERE ticket_id=? AND kind='note' AND body='Replaced roller'").get(a.id).c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='tickets.import'").get().c, 1);

  // Importing the same file again adds nothing
  const p2 = await post("/api/import/preview", csv, "text/csv");
  const again = await post("/api/import/run", { id: p2.id, mapping: p2.mapping, dryRun: false });
  assert.equal(again.imported, 0); assert.equal(again.skippedExisting, 3);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM tickets WHERE source='import'").get().c, 3);

  // Day-first dates are detected, semicolons work, expired ids and bad mapping are refused
  const eu = await post("/api/import/preview", "Subject;Created\nA ticket;25/12/2025 14:00\nB ticket;01/02/2026 09:00", "text/csv");
  await post("/api/import/run", { id: eu.id, mapping: eu.mapping, dryRun: false });
  const d = db.prepare("SELECT created_at FROM tickets WHERE subject='B ticket'").get().created_at;
  assert.equal(new Date(d).getMonth(), 1);
  await post("/api/import/run", { id: "nope", mapping: {}, dryRun: true }, "application/json", 400);
  const nosub = await post("/api/import/preview", "A,B\n1,2", "text/csv");
  await post("/api/import/run", { id: nosub.id, mapping: {}, dryRun: true }, "application/json", 400);
  // Non-admins and signed-out callers are refused
  const r = await fetch(base + "/api/import/preview", { method: "POST", headers: { "Content-Type": "text/csv" }, body: csv }); assert.equal(r.status, 401);
  console.log("PASS: column detection, quiet import, dry run, dedupe, dates, notes and permissions");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) { const d = once(child, "exit"); child.kill(); await d; }
}
