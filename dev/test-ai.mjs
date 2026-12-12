// npm run build && node dev/test-ai.mjs
// AI helpers against a stand-in model server: off by default, suggestions only, CJIS never sent, personal details removed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 15353, MODEL = 15354, base = `http://127.0.0.1:${PORT}`;
const auth = [];
const dir = await mkdtemp(join(tmpdir(), "ai-"));
let child, model; const seen = [];
const call = async (token, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 300)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
try {
  model = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      auth.push(req.headers.authorization ?? null); const j = JSON.parse(b || "{}"); seen.push({ url: req.url, body: j });
      if (j.model === "nojson" && j.response_format) { res.statusCode = 400; return res.end("{}"); }
      const user = j.messages?.[1]?.content ?? "";
      const text = j.format === "json" || j.response_format || (j.messages?.[0]?.content ?? "").includes("classify") ? '{"category":"Printer","priority":"high","why":"Printer is down for a team."}' : user.includes("Say ready") ? "ready" : "Reset the spooler and try again.";
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(req.url === "/api/chat" ? { message: { content: text } } : { choices: [{ message: { content: text } }] }));
    });
  }).listen(MODEL, "127.0.0.1");
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const admin = (await call(null, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token;
  await call(admin, "POST", "/api/users", { email: "tech@example.org", name: "Terry Tech", password: "tech-password-1", role: "agent" }, 201);
  const tech = (await call(null, "POST", "/api/auth/login", { email: "tech@example.org", password: "tech-password-1" })).token;
  const mk = (s, d = "Printer on floor two is jammed. Call me at 910-555-0188 or pat.jones@example.org") => call(admin, "POST", "/api/tickets", { subject: s, description: d, requesterName: "Pat Jones", requesterEmail: "pat.jones@example.org", phone: "910-555-0188", department: "Finance", workShift: "Day" }, 201);
  const t1 = await mk("Printer jam"), t2 = await mk("Records login");

  // Off by default
  assert.equal((await call(tech, "GET", "/api/ai/status")).enabled, false);
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {}, 409);
  await call(tech, "GET", "/api/settings/ai", null, 403);
  await call(admin, "PUT", "/api/settings/ai", { enabled: true, style: "ollama", url: "ftp://nope", model: "m", timeoutSec: 30 }, 400);

  // Turn on, test, use
  const cfg = { enabled: true, style: "ollama", url: `http://127.0.0.1:${MODEL}`, model: "test-model", timeoutSec: 30 };
  await call(admin, "PUT", "/api/settings/ai", cfg);
  assert.equal((await call(admin, "POST", "/api/settings/ai/test", cfg)).ok, true);
  assert.equal((await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {})).text, "Reset the spooler and try again.");
  const sent = JSON.stringify(seen.at(-1).body);
  assert.ok(!sent.includes("910-555-0188") && !sent.includes("pat.jones@example.org") && !sent.includes("Pat Jones"), "personal details removed");
  assert.ok(sent.includes("Printer on floor two"));
  assert.equal(seen.at(-1).body.model, "test-model");
  assert.ok((await call(tech, "POST", `/api/tickets/${t1.id}/ai/reply`, {})).text.length > 3);
  const tri = await call(tech, "POST", `/api/tickets/${t1.id}/ai/triage`, {});
  assert.equal(tri.priority, "high");
  const before = (await call(admin, "GET", `/api/tickets/${t1.id}`)).ticket;
  assert.notEqual(before.status, "closed"); // nothing is applied by the helper itself

  // OpenAI style
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai" });
  assert.ok((await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {})).text);
  assert.equal(seen.at(-1).url, "/v1/chat/completions");

  // CJIS tickets are never sent
  await call(admin, "PUT", `/api/tickets/${t2.id}/cjis`, { flagged: true, system: "RMS" });
  const n = seen.length;
  await call(tech, "POST", `/api/tickets/${t2.id}/ai/summary`, {}, 403);
  assert.equal(seen.length, n, "nothing reached the model");

  // Access key: sealed at rest, never shown again, only over https (or this machine), sent as a bearer token, can be removed
  assert.ok(auth.every((a) => a === null), "no key, no header");
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai", url: "http://192.168.1.5:1", apiKey: "sk-test-123" }, 400);
  const keyed = { ...cfg, style: "openai", apiKey: "sk-test-123" };
  const saved = await call(admin, "PUT", "/api/settings/ai", keyed);
  assert.equal(saved.hasKey, true); assert.ok(!JSON.stringify(saved).includes("sk-test-123"));
  assert.ok(!JSON.stringify(await call(admin, "GET", "/api/settings/ai")).includes("sk-test-123"));
  const { readdirSync, readFileSync } = await import("node:fs");
  for (const f of readdirSync(dir)) if (/\.(db|sqlite|db-wal)$/.test(f)) assert.ok(!readFileSync(join(dir, f)).includes("sk-test-123"), "key not stored as plain text");
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {});
  assert.equal(auth.at(-1), "Bearer sk-test-123");
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai" }); // no key typed: the saved key stays
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {});
  assert.equal(auth.at(-1), "Bearer sk-test-123");
  // Address that already ends in /v1 (Cloudflare Workers AI style)
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai", url: `http://127.0.0.1:${MODEL}/v1` });
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {});
  assert.equal(seen.at(-1).url, "/v1/chat/completions");
  // Hosted model without JSON mode: triage retries as plain text
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai", model: "nojson", url: `http://127.0.0.1:${MODEL}/v1` });
  assert.equal((await call(tech, "POST", `/api/tickets/${t1.id}/ai/triage`, {})).priority, "high");
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, style: "openai", clearKey: true });
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {});
  assert.equal(auth.at(-1), null);
  assert.equal((await call(admin, "GET", "/api/settings/ai")).hasKey, false);

  // Unreachable model gives a clear error
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, url: "http://127.0.0.1:1" });
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {}, 502);
  // Off again
  await call(admin, "PUT", "/api/settings/ai", { ...cfg, enabled: false });
  await call(tech, "POST", `/api/tickets/${t1.id}/ai/summary`, {}, 409);
  console.log("ai helper tests passed");
} finally { child?.kill(); model?.close(); }
