// npm run build && node dev/test-queue-limit.mjs
// Queue paging (100 by default, "limit" up to 500) and that cached counters never go stale after a change.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const PORT = 15381, base = `http://127.0.0.1:${PORT}`;
const dir = await mkdtemp(join(tmpdir(), "ql-"));
let child;
const call = async (h, method, url, body, expect = 200) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...h }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); assert.equal(r.status, expect, `${method} ${url} ${r.status} ${t.slice(0, 200)}`);
  return t && (t[0] === "{" || t[0] === "[") ? JSON.parse(t) : t;
};
try {
  child = spawn(process.execPath, ["dist/index.cjs"], { stdio: "ignore", env: { ...process.env, PORT: String(PORT), NODE_ENV: "production", DATA_DIR: dir, SEED_DEMO: "false", RATE_LIMIT_PER_MINUTE: "0", ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: "isolated-password" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/api/health")).ok) break; } catch {} await delay(80); }
  const A = { Authorization: "Bearer " + (await call({}, "POST", "/api/auth/login", { email: "admin@example.org", password: "isolated-password" })).token };
  const K = { "X-API-Key": (await call(A, "POST", "/api/settings/api-key", {})).apiKey };
  for (let i = 0; i < 130; i++) await call(K, "POST", "/api/v1/tickets", { subject: `Queue test ${i}`, requesterEmail: "u@example.org", requesterName: "U" }, 201);
  assert.equal((await call(A, "GET", "/api/tickets?view=open")).length, 100, "default is 100");
  assert.equal((await call(A, "GET", "/api/tickets?view=open&limit=130")).length, 130);
  assert.equal((await call(A, "GET", "/api/tickets?view=open&limit=20")).length, 20);
  assert.equal((await call(A, "GET", "/api/tickets?view=open&limit=99999")).length, 130, "capped at 500, so all 130");
  assert.equal((await call(A, "GET", "/api/tickets?view=open&limit=abc")).length, 100, "bad value falls back to 100");
  // Counters change the moment a ticket changes, even though they are cached between changes
  const s1 = await call(A, "GET", "/api/stats");
  assert.equal(s1.open, 130);
  assert.equal((await call(A, "GET", "/api/stats")).open, 130);
  await call(A, "PATCH", "/api/tickets/1", { status: "resolved" });
  assert.equal((await call(A, "GET", "/api/stats")).open, 129, "stats fresh after a change");
  await call(K, "POST", "/api/v1/tickets", { subject: "One more", requesterEmail: "u@example.org", requesterName: "U" }, 201);
  assert.equal((await call(A, "GET", "/api/stats")).open, 130, "stats fresh after a new ticket");
  console.log("queue limit and counters: all checks passed");
} finally { child?.kill(); }
