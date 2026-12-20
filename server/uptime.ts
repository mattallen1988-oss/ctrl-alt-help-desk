// Systems down detector. An admin lists the systems to watch (a web address or a host and port).
// The server checks each one on a timer. After a set number of failed checks in a row the system shows as down on
// the help desk screens and the wallboards, and Teams gets one alert, then one more when it comes back.
// Tables are created lazily so this file can be imported anywhere.
import type { Express, RequestHandler } from "express";
import net from "node:net";
import dns from "node:dns/promises";
import { z } from "zod";
import { sqlite, getSettings, now } from "./storage";
import { postTeamsCard } from "./teams";
import { every } from "./jobs";
import { activeWindowTitles } from "./maintenance";

let ready = false;
function ensure() {
  if (ready) return;
  sqlite.exec(`
CREATE TABLE IF NOT EXISTS uptime_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'http',
  interval_s INTEGER NOT NULL DEFAULT 60, timeout_s INTEGER NOT NULL DEFAULT 5, fail_after INTEGER NOT NULL DEFAULT 2,
  enabled INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'unknown', fails INTEGER NOT NULL DEFAULT 0,
  since TEXT NOT NULL DEFAULT '', last_checked TEXT NOT NULL DEFAULT '', last_ok TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS uptime_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, check_id INTEGER NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_uptime_events_check ON uptime_events(check_id, id);`);
  ready = true;
}

type Row = { id: number; name: string; target: string; kind: "http" | "tcp"; interval_s: number; timeout_s: number; fail_after: number; enabled: number; state: string; fails: number; since: string; last_checked: string; last_ok: string; last_error: string; latency_ms: number | null; created: string };

/** Cloud metadata addresses are never checked, so this feature cannot be used to read instance credentials. */
const blockedHost = (h: string) => /^169\.254\./.test(h) || h === "metadata.google.internal" || /^fe80:/i.test(h);

function parseTarget(raw: string): { kind: "http" | "tcp"; target: string; host: string; port: number } {
  const t = raw.trim();
  if (/^https?:\/\//i.test(t)) {
    const u = new URL(t);
    return { kind: "http", target: u.toString(), host: u.hostname, port: Number(u.port) || (u.protocol === "https:" ? 443 : 80) };
  }
  const m = /^([a-z0-9.-]+|\[[0-9a-f:]+\]):(\d{1,5})$/i.exec(t);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) throw new Error("Enter a web address such as https://cad.example.org or a host and port such as 10.0.0.5:443");
  return { kind: "tcp", target: t, host: m[1].replace(/^\[|\]$/g, ""), port: Number(m[2]) };
}

const body = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  target: z.string().trim().min(3, "Enter a web address or host and port").max(300),
  intervalSeconds: z.number().int().min(30).max(3600).default(60),
  timeoutSeconds: z.number().int().min(1).max(30).default(5),
  failAfter: z.number().int().min(1).max(10).default(2),
  enabled: z.boolean().default(true),
});

async function probe(r: Pick<Row, "kind" | "target" | "timeout_s">): Promise<{ ok: boolean; ms: number; error: string }> {
  const t0 = Date.now();
  try {
    const p = parseTarget(r.target);
    const addrs = net.isIP(p.host) ? [p.host] : (await dns.lookup(p.host, { all: true })).map((a) => a.address);
    if (!addrs.length || addrs.some(blockedHost)) throw new Error("That address is not allowed");
    if (p.kind === "http") {
      const res = await fetch(p.target, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(r.timeout_s * 1000), headers: { "User-Agent": "help-desk-uptime-check" } });
      await res.body?.cancel().catch(() => {});
      if (res.status >= 500) throw new Error(`Answered with HTTP ${res.status}`);
      return { ok: true, ms: Date.now() - t0, error: "" };
    }
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: addrs[0], port: p.port, timeout: r.timeout_s * 1000 });
      s.once("connect", () => { s.destroy(); resolve(); });
      s.once("timeout", () => { s.destroy(); reject(new Error(`No answer within ${r.timeout_s} seconds`)); });
      s.once("error", (e) => { s.destroy(); reject(e); });
    });
    return { ok: true, ms: Date.now() - t0, error: "" };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    const msg = err.name === "TimeoutError" || err.name === "AbortError" ? `No answer within ${r.timeout_s} seconds` : err.cause?.code || err.cause?.message || err.message || "Failed";
    return { ok: false, ms: Date.now() - t0, error: String(msg).slice(0, 200) };
  }
}

const event = (id: number, state: string, detail: string) => {
  sqlite.prepare("INSERT INTO uptime_events(check_id,state,detail,at) VALUES(?,?,?,?)").run(id, state, detail, now());
  sqlite.prepare("DELETE FROM uptime_events WHERE at<?").run(new Date(Date.now() - 30 * 864e5).toISOString());
};

async function alert(r: Row, down: boolean, detail: string) {
  if (!getSettings().teamsWebhookUrl) return;
  try {
    await postTeamsCard([{ type: "TextBlock", text: down ? `System down: ${r.name}` : `System back up: ${r.name}`, weight: "Bolder", color: down ? "Attention" : "Good" }, { type: "TextBlock", text: down ? `${r.name} has not answered ${r.fail_after} checks in a row. ${detail}` : `${r.name} is answering again.`, wrap: true }]);
  } catch (e) { console.warn("[uptime] Teams alert failed:", (e as Error).message); }
}

/** Runs one check and records the result. Exported for tests. */
export async function runCheck(id: number) {
  ensure();
  const r = sqlite.prepare("SELECT * FROM uptime_checks WHERE id=?").get(id) as Row | undefined;
  if (!r) return null;
  const res = await probe(r);
  const t = now();
  if (res.ok) {
    const wasDown = r.state === "down";
    sqlite.prepare("UPDATE uptime_checks SET state='up',fails=0,since=?,last_checked=?,last_ok=?,last_error='',latency_ms=? WHERE id=?").run(r.state === "up" ? r.since : t, t, t, res.ms, id);
    if (wasDown) { event(id, "up", "Answering again"); if (!activeWindowTitles().length) await alert(r, false, ""); }
  } else {
    const fails = r.fails + 1;
    const goDown = r.state !== "down" && fails >= r.fail_after;
    sqlite.prepare("UPDATE uptime_checks SET fails=?,state=?,since=?,last_checked=?,last_error=?,latency_ms=NULL WHERE id=?").run(fails, goDown ? "down" : r.state, goDown ? t : r.since, t, res.error, id);
    if (goDown) { event(id, "down", res.error); if (!activeWindowTitles().length) await alert(r, true, res.error); }
  }
  return sqlite.prepare("SELECT * FROM uptime_checks WHERE id=?").get(id) as Row;
}

const view = (r: Row, maint: boolean) => ({
  id: r.id, name: r.name, target: r.target, kind: r.kind, intervalSeconds: r.interval_s, timeoutSeconds: r.timeout_s, failAfter: r.fail_after, enabled: !!r.enabled,
  state: !r.enabled ? "paused" : r.state === "down" && maint ? "maintenance" : r.state, since: r.since, lastChecked: r.last_checked, lastOk: r.last_ok, lastError: r.last_error, latencyMs: r.latency_ms,
});

/** Names only, for dashboards and wallboards. Systems under a running maintenance window are left out. */
export function systemsDown(): { id: number; name: string; since: string }[] {
  ensure();
  if (activeWindowTitles().length) return [];
  return sqlite.prepare("SELECT id,name,since FROM uptime_checks WHERE enabled=1 AND state='down' ORDER BY since").all() as { id: number; name: string; since: string }[];
}

export function registerUptime(app: Express, agent: RequestHandler, admin: RequestHandler, audit: (u: any, a: string, d: string, ip?: string) => void) {
  ensure();
  const bad = (res: any, e: z.ZodError) => res.status(400).json({ message: `${e.issues[0]?.path.join(".") || "input"}: ${e.issues[0]?.message}` });
  const clean = (b: z.infer<typeof body>) => { const p = parseTarget(b.target); return { ...b, target: p.target, kind: p.kind }; };

  app.get("/api/uptime", agent, (_req, res) => {
    const maint = activeWindowTitles().length > 0;
    const checks = (sqlite.prepare("SELECT * FROM uptime_checks ORDER BY enabled DESC, name").all() as Row[]).map((r) => view(r, maint));
    res.set("Cache-Control", "no-store");
    res.json({ checks, summary: { total: checks.length, down: checks.filter((c) => c.state === "down").length, up: checks.filter((c) => c.state === "up").length }, maintenance: maint });
  });

  app.get("/api/uptime/:id/events", agent, (req, res) => {
    ensure();
    res.json(sqlite.prepare("SELECT state,detail,at FROM uptime_events WHERE check_id=? ORDER BY id DESC LIMIT 30").all(Number(req.params.id)));
  });

  app.post("/api/uptime", admin, async (req, res) => {
    const p = body.safeParse(req.body);
    if (!p.success) return bad(res, p.error);
    let c; try { c = clean(p.data); } catch (e) { return res.status(400).json({ message: `target: ${(e as Error).message}` }); }
    if ((sqlite.prepare("SELECT COUNT(*) n FROM uptime_checks").get() as { n: number }).n >= 100) return res.status(400).json({ message: "Up to 100 systems can be watched" });
    const id = Number(sqlite.prepare("INSERT INTO uptime_checks(name,target,kind,interval_s,timeout_s,fail_after,enabled,created) VALUES(?,?,?,?,?,?,?,?)").run(c.name, c.target, c.kind, c.intervalSeconds, c.timeoutSeconds, c.failAfter, c.enabled ? 1 : 0, now()).lastInsertRowid);
    audit(req.user ?? null, "uptime.create", `${c.name} (${c.target})`, req.ip);
    const r = await runCheck(id);
    res.status(201).json(view(r!, false));
  });

  app.put("/api/uptime/:id", admin, async (req, res) => {
    const id = Number(req.params.id);
    if (!sqlite.prepare("SELECT 1 FROM uptime_checks WHERE id=?").get(id)) return res.status(404).json({ message: "System not found" });
    const p = body.safeParse(req.body);
    if (!p.success) return bad(res, p.error);
    let c; try { c = clean(p.data); } catch (e) { return res.status(400).json({ message: `target: ${(e as Error).message}` }); }
    sqlite.prepare("UPDATE uptime_checks SET name=?,target=?,kind=?,interval_s=?,timeout_s=?,fail_after=?,enabled=?,state='unknown',fails=0,since='' WHERE id=?").run(c.name, c.target, c.kind, c.intervalSeconds, c.timeoutSeconds, c.failAfter, c.enabled ? 1 : 0, id);
    audit(req.user ?? null, "uptime.update", `${c.name} (${c.target})`, req.ip);
    const r = c.enabled ? await runCheck(id) : (sqlite.prepare("SELECT * FROM uptime_checks WHERE id=?").get(id) as Row);
    res.json(view(r!, false));
  });

  app.post("/api/uptime/:id/check", admin, async (req, res) => {
    const r = await runCheck(Number(req.params.id));
    if (!r) return res.status(404).json({ message: "System not found" });
    res.json(view(r, false));
  });

  app.delete("/api/uptime/:id", admin, (req, res) => {
    const id = Number(req.params.id);
    const r = sqlite.prepare("SELECT name FROM uptime_checks WHERE id=?").get(id) as { name: string } | undefined;
    if (!r) return res.status(404).json({ message: "System not found" });
    sqlite.prepare("DELETE FROM uptime_events WHERE check_id=?").run(id);
    sqlite.prepare("DELETE FROM uptime_checks WHERE id=?").run(id);
    audit(req.user ?? null, "uptime.delete", r.name, req.ip);
    res.json({ ok: true });
  });

  // Runs every 15 seconds and checks whatever is due, at most 5 at a time.
  every(15000, "uptime", async () => {
    const t = Date.now();
    const due = (sqlite.prepare("SELECT * FROM uptime_checks WHERE enabled=1").all() as Row[]).filter((r) => !r.last_checked || t - Date.parse(r.last_checked) >= r.interval_s * 1000 - 500);
    for (let i = 0; i < due.length; i += 5) await Promise.all(due.slice(i, i + 5).map((r) => runCheck(r.id).catch(() => null)));
  }, 20000);
}
