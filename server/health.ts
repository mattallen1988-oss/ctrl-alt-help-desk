// System health: one admin page that answers "is everything that should be working actually working?"
// Each check returns ok, warn or fail, a plain sentence, and what to do about it.
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import type { Express, Request, RequestHandler } from "express";
import { sqlite, getSettings, DATA_DIR } from "./storage";
import { lastRun } from "./jobs";
import { mailReady } from "./mailer";
import { snipeConfigured, snipeit } from "./snipeit";
import { entraReady } from "./entra";

export type Check = { key: string; group: string; label: string; status: "ok" | "warn" | "fail" | "info"; detail: string; fix?: string };
const hoursAgo = (iso: string | null | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? (Date.now() - Date.parse(iso)) / 3600000 : null);
const ago = (h: number) => (h < 1 ? "under an hour ago" : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`);
const timeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("no answer within " + ms / 1000 + " seconds")), ms))]);

function readJson(file: string): Record<string, any> | null {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}
export function backupDirs() {
  return [process.env.BACKUP_STATUS_DIR, path.join(DATA_DIR, "backup-status"), "/backups"].filter((d): d is string => !!d && fs.existsSync(d));
}

function certDays(host: string, port = 443): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, servername: host, timeout: 6000 }, () => {
      const c = s.getPeerCertificate();
      s.end();
      if (!c?.valid_to) return reject(new Error("no certificate returned"));
      resolve(Math.floor((Date.parse(c.valid_to) - Date.now()) / 86400000));
    });
    s.on("timeout", () => { s.destroy(); reject(new Error("timed out")); });
    s.on("error", reject);
  });
}

export async function runChecks(req: Request, intake: () => any[]): Promise<Check[]> {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);
  const s = getSettings();

  // ---- Server
  try {
    const q = sqlite.pragma("quick_check(1)") as { quick_check: string }[];
    const okDb = q[0]?.quick_check === "ok";
    const size = (() => { try { return fs.statSync(path.join(DATA_DIR, "helpdesk.db")).size; } catch { return 0; } })();
    add({ key: "db", group: "Server", label: "Database", status: okDb ? "ok" : "fail", detail: okDb ? `Integrity check passed. Size ${size < 1048576 ? Math.max(1, Math.round(size / 1024)) + " KB" : (size / 1048576).toFixed(1) + " MB"}.` : `Integrity check reported: ${q[0]?.quick_check}`, fix: okDb ? undefined : "Restore the newest backup (Settings > Costs, retention and backup > Restore) and check the disk." });
  } catch (e) { add({ key: "db", group: "Server", label: "Database", status: "fail", detail: (e as Error).message }); }
  try {
    const f = fs.statfsSync(DATA_DIR);
    const free = f.bavail * f.bsize, total = f.blocks * f.bsize, used = total ? Math.round((1 - f.bavail / f.blocks) * 100) : 0;
    add({ key: "disk", group: "Server", label: "Disk space", status: used >= 95 ? "fail" : used >= 85 ? "warn" : "ok", detail: `${used}% used, ${(free / 1073741824).toFixed(1)} GB free.`, fix: used >= 85 ? "Free space or grow the disk. Old backups in the backups folder are the usual cause." : undefined });
  } catch { add({ key: "disk", group: "Server", label: "Disk space", status: "info", detail: "This server does not report disk space." }); }
  add({ key: "uptime", group: "Server", label: "Running since", status: "info", detail: `${new Date(Date.now() - process.uptime() * 1000).toLocaleString()} (Node ${process.version}).` });

  // ---- Address and sign-in
  const secure = req.secure || req.get("x-forwarded-proto") === "https";
  const envUrl = process.env.PUBLIC_URL || "";
  if (!s.publicUrl) add({ key: "url", group: "Address", label: "Public URL", status: "warn", detail: "No Public URL is saved, so links in emails, Teams cards and diagnostics links may point to the wrong place.", fix: "Settings > General > Public URL, for example https://it.example.org." });
  else if (secure && s.publicUrl.startsWith("http://")) add({ key: "url", group: "Address", label: "Public URL", status: "fail", detail: `Saved as ${s.publicUrl} but this page is served over HTTPS, so links in emails and diagnostics links will fail.`, fix: `Settings > General > Public URL, change it to ${envUrl.startsWith("https://") ? envUrl : "your https address"}.` });
  else if (envUrl && s.publicUrl.replace(/\/+$/, "") !== envUrl.replace(/\/+$/, "")) add({ key: "url", group: "Address", label: "Public URL", status: "warn", detail: `Saved as ${s.publicUrl} but the server environment says ${envUrl}. The saved value wins.`, fix: "Make sure the saved value in Settings > General is the one you want." });
  else add({ key: "url", group: "Address", label: "Public URL", status: "ok", detail: s.publicUrl });
  try {
    const u = new URL(s.publicUrl);
    if (u.protocol === "https:" && !/^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname) && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) {
      try {
        const d = await certDays(u.hostname, Number(u.port) || 443);
        add({ key: "cert", group: "Address", label: "HTTPS certificate", status: d < 7 ? "fail" : d < 21 ? "warn" : "ok", detail: `Valid for ${d} more day${d === 1 ? "" : "s"} (as seen from this server).`, fix: d < 21 ? "Check that ports 80 and 443 reach the reverse proxy so it can renew the certificate." : undefined });
      } catch (e) { add({ key: "cert", group: "Address", label: "HTTPS certificate", status: "warn", detail: `Could not read it from this server: ${(e as Error).message}.`, fix: "Open the public address in a browser and check for a certificate warning." }); }
    }
  } catch { /* no usable URL */ }
  add({ key: "signin", group: "Address", label: "Staff sign-in required", status: "info", detail: s.requireRegistration ? "On. People must register and sign in to open tickets." : s.requireSignIn ? "On. Requesters must sign in to open tickets." : "Off. Anyone with the address can open a ticket." });

  // ---- Backups
  const dirs = backupDirs();
  if (!dirs.length) add({ key: "backup", group: "Backups", label: "Backup status", status: "warn", detail: "The app has not seen a backup report yet.", fix: "Update the backup scripts (git pull) and run sudo ./deploy/backup-offsite.sh once. The scripts now leave a small status file where the app can read it." });
  else {
    const dir = dirs[0];
    const b = readJson(path.join(dir, "last-backup.json")), r = readJson(path.join(dir, "last-restore-test.json"));
    const local = (() => { try { return fs.readdirSync(dir).filter((f) => /^helpdesk-.*\.db(\.gz)?$/.test(f)).map((f) => fs.statSync(path.join(dir, f)).mtimeMs).sort((a, z) => z - a)[0]; } catch { return undefined; } })();
    if (b) {
      const h = hoursAgo(b.time);
      add({ key: "backup", group: "Backups", label: "Encrypted off-server backup", status: !b.ok ? "fail" : h !== null && h > 30 ? "fail" : "ok", detail: !b.ok ? `Last attempt failed: ${b.message || "no reason given"}.` : `Last backup ${h === null ? "ran" : ago(h)}: ${b.tickets ?? "?"} tickets, ${((Number(b.bytes) || 0) / 1048576).toFixed(1)} MB, sent to ${b.offsite || "a local copy"}.`, fix: !b.ok || (h ?? 0) > 30 ? "Run sudo ./deploy/backup-offsite.sh on the server and read the message." : undefined });
    } else if (local) {
      const h = (Date.now() - local) / 3600000;
      add({ key: "backup", group: "Backups", label: "Local backup", status: h > 30 ? "fail" : "warn", detail: `Newest local backup is ${ago(h)}. Nothing has been copied off the server.`, fix: "Set up encrypted off-server backups: sudo ./deploy/install-offsite-backup.sh." });
    } else add({ key: "backup", group: "Backups", label: "Backups", status: "fail", detail: "No backup was found.", fix: "Run sudo ./deploy/install-offsite-backup.sh." });
    if (r) {
      const h = hoursAgo(r.time);
      add({ key: "restore", group: "Backups", label: "Restore test", status: !r.ok ? "fail" : h !== null && h > 200 ? "warn" : "ok", detail: !r.ok ? `Last restore test failed: ${r.message || "no reason given"}.` : `Passed ${h === null ? "" : ago(h)}${r.tickets !== undefined ? ` with ${r.tickets} tickets` : ""}.`, fix: !r.ok || (h ?? 0) > 200 ? "Run sudo ./deploy/restore-test.sh --remote." : undefined });
    } else if (b) add({ key: "restore", group: "Backups", label: "Restore test", status: "warn", detail: "No restore test has run. A backup that was never restored is only a hope.", fix: "Run sudo ./deploy/restore-test.sh --remote." });
  }

  // ---- Connections
  if (!snipeConfigured()) add({ key: "snipe", group: "Connections", label: "Snipe-IT", status: "info", detail: "Not connected." });
  else {
    const t0 = Date.now();
    try { const r = await timeout(snipeit.test(), 8000); add({ key: "snipe", group: "Connections", label: "Snipe-IT", status: "ok", detail: `Answered in ${Date.now() - t0} ms, ${r.totalAssets} assets.` }); }
    catch (e) { add({ key: "snipe", group: "Connections", label: "Snipe-IT", status: "fail", detail: (e as Error).message, fix: "Check the Snipe-IT address and API token in Settings > Snipe-IT, and that Snipe-IT is running." }); }
  }
  add(mailReady() ? { key: "mail", group: "Connections", label: "Outgoing email", status: "ok", detail: "Set up." } : { key: "mail", group: "Connections", label: "Outgoing email", status: "info", detail: "Not set up, so requesters get no emails and sign-in links cannot be sent." });
  for (const w of intake()) {
    const label = `Email intake${w.mailbox ? ` (${w.mailbox})` : ""}`;
    if (!w.enabled) { add({ key: "intake", group: "Connections", label, status: "info", detail: "Off." }); continue; }
    const h = hoursAgo(w.lastSuccess);
    add(w.error ? { key: "intake", group: "Connections", label, status: "fail", detail: w.error, fix: "Settings > Email, then read the message and test the connection." }
      : h !== null && h > 2 ? { key: "intake", group: "Connections", label, status: "warn", detail: `No successful check since ${ago(h)}.`, fix: "Settings > Email, then run the check now." }
      : { key: "intake", group: "Connections", label, status: "ok", detail: h === null ? "Waiting for the first check." : `Last checked ${ago(h)}.` });
  }
  add(s.teamsWebhookUrl ? { key: "teams", group: "Connections", label: "Microsoft Teams", status: "info", detail: "A channel is set up. Use Settings > Teams > Send test to confirm it still posts." } : { key: "teams", group: "Connections", label: "Microsoft Teams", status: "info", detail: "Not set up." });
  add({ key: "entra", group: "Connections", label: "Microsoft sign-in", status: "info", detail: entraReady() ? "Set up." : "Not set up." });

  // ---- Scheduled jobs
  const jobs: [string, string, number][] = [["asset-alerts", "Asset alerts from Snipe-IT", 36], ["sla-summary", "SLA summary", 36], ["weekly-report", "Weekly report", 24 * 8], ["access-review", "Access review", 24 * 100], ["retention", "Retention cleanup", 36]];
  for (const [name, label, limit] of jobs) {
    const h = hoursAgo(lastRun(name));
    const needed = name !== "asset-alerts" || (snipeConfigured() && !!(s.assetAlerts.warrantyDays || s.assetAlerts.eolDays || s.assetAlerts.auditDue || s.assetAlerts.returnsDue || s.assetAlerts.licenseDays));
    add({ key: `job-${name}`, group: "Scheduled jobs", label, status: h === null ? "info" : needed && h > limit ? "warn" : "ok", detail: h === null ? "Has not run yet or is turned off." : `Last ran ${ago(h)}.`, fix: h !== null && needed && h > limit ? "Restart the app and check the container logs." : undefined });
  }
  return out;
}

export function summarize(checks: Check[]) {
  const fail = checks.filter((c) => c.status === "fail").length, warn = checks.filter((c) => c.status === "warn").length;
  return { status: fail ? "fail" : warn ? "warn" : "ok", fail, warn, ok: checks.filter((c) => c.status === "ok").length };
}

export function registerHealth(app: Express, admin: RequestHandler, intake: () => any[]) {
  app.get("/api/system/health", admin, async (req, res) => {
    const checks = await runChecks(req, intake);
    res.json({ generatedAt: new Date().toISOString(), ...summarize(checks), checks });
  });
}
