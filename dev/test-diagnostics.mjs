// npm run build && node dev/test-maintenance.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const PORT = 15295, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "diag-"));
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
const t = { subject: "Laptop slow", description: "Very slow", requesterName: "Pat", requesterEmail: "pat@example.org", phone: "910-555-0100", department: "Human Resources", workShift: "Day" };
try {
  await start();
  const tk = await call("POST", "/api/tickets", t);
  await call("POST", `/api/tickets/${tk.id}/diagnostics`, {}, null, 401);
  await call("POST", "/api/tickets/9999/diagnostics", {}, token, 404);
  await call("POST", `/api/tickets/${tk.id}/diagnostics`, { send: true }, token, 400); // email sending is not set up here
  const made = await call("POST", `/api/tickets/${tk.id}/diagnostics`, {});
  const m = made.link.match(/#\/diag\/(\d+)\/([A-Za-z0-9_-]+)$/); assert.ok(m, made.link);
  const [, id, tok] = m;
  assert.equal((await call("GET", `/api/tickets/${tk.id}/diagnostics`)).pending, 1);
  assert.equal((await call("GET", `/api/diag/${id}/${tok}/info`, undefined, null)).ticketId, tk.id);
  await call("GET", `/api/diag/${id}/${"x".repeat(32)}/info`, undefined, null, 404);
  await call("GET", `/api/diag/${tk.id + 1}/${tok}/info`, undefined, null, 404);
  for (const os of ["windows", "unix"]) {
    const r = await fetch(`${base}/api/diag/${id}/${tok}/script/${os}`);
    const text = await r.text();
    assert.equal(r.status, 200); assert.ok(text.includes(`${base}/api/diag/${id}/${tok}`), os + " has the upload address"); assert.ok(!text.includes("__URL__"));
    assert.match(r.headers.get("content-disposition"), /attachment/);
    if (os === "unix") {
      await writeFile(join(dir, "d.sh"), text);
      const sh = spawn("sh", [join(dir, "d.sh")], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, HOME: dir } });
      let out = ""; sh.stdout.on("data", (d) => (out += d)); sh.stderr.on("data", (d) => (out += d));
      sh.stdin.write("n\n"); sh.stdin.end(); await once(sh, "exit");
      assert.ok(out.includes("Nothing was sent"), "declining sends nothing: " + out.slice(-200));
      assert.equal((await call("GET", `/api/tickets/${tk.id}/diagnostics`)).reports.length, 0);
      const sh2 = spawn("sh", [join(dir, "d.sh")], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, HOME: dir } });
      out = ""; sh2.stdout.on("data", (d) => (out += d)); sh2.stderr.on("data", (d) => (out += d));
      sh2.stdin.write("y\n"); sh2.stdin.end(); await once(sh2, "exit");
      assert.ok(out.includes("Sent."), "script sends when confirmed: " + out.slice(-300));
    }
  }
  const info = await call("GET", `/api/tickets/${tk.id}/diagnostics`);
  assert.equal(info.reports.length, 1); assert.equal(info.pending, 0);
  const note = (await call("GET", `/api/tickets/${tk.id}`)).comments.find((c) => c.authorName === "Diagnostics collector");
  assert.ok(note && note.kind === "note" && /Computer/.test(note.body) && /Name:/.test(note.body), "report saved as an internal note");
  // single use
  await call("POST", `/api/diag/${id}/${tok}`, { host: "PC", sections: [{ title: "x", lines: ["y"] }] }, null, 404);
  await call("GET", `/api/diag/${id}/${tok}/info`, undefined, null, 404);
  // bad payloads and expiry
  const two = (await call("POST", `/api/tickets/${tk.id}/diagnostics`, {})).link.match(/([A-Za-z0-9_-]+)$/)[1];
  await call("POST", `/api/diag/${tk.id}/${two}`, { host: "PC", sections: [] }, null, 400);
  await call("POST", `/api/diag/${tk.id}/${two}`, { host: "PC", sections: [{ title: "x", lines: ["a".repeat(500)] }] }, null, 400);
  await call("POST", `/api/diag/${tk.id}/${two}`, { host: "PC", sections: [{ title: "ok", lines: ["fine"] }] }, null, 201);
  const three = (await call("POST", `/api/tickets/${tk.id}/diagnostics`, {})).link.match(/([A-Za-z0-9_-]+)$/)[1];
  await stop();
  const db = new Database(join(dir, "helpdesk.db")); db.prepare("UPDATE diag_links SET expires=1").run(); db.close();
  await start();
  await call("GET", `/api/diag/${tk.id}/${three}/info`, undefined, null, 404);
  const audit = JSON.stringify(await call("GET", "/api/audit"));
  assert.ok(audit.includes("diagnostics.link"), "link creation audited");
  console.log("diagnostics tests passed");
} finally { if (child) child.kill(); }
