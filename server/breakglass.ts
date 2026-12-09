// Break-glass access report: local administrator accounts kept for emergencies (for example when Microsoft sign-in is down).
// Admins mark accounts as break-glass. Every sign-in, failed attempt and action by those accounts is listed, each sign-in
// needs a review by a different admin, and admins get an alert when one is used.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now, userStore, getSettings } from "./storage";
import { audit } from "./audit";
import { mfaEnabled } from "./mfa";
import { entraReady } from "./entra";
import { pushTo } from "./push";

sqlite.exec(`CREATE TABLE IF NOT EXISTS break_glass_accounts (
  user_id INTEGER PRIMARY KEY, by_name TEXT NOT NULL, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS break_glass_reviews (
  audit_id INTEGER PRIMARY KEY, reviewer_id INTEGER, reviewer_name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
);`);

type A = { id: number; created: string; actor_id: number | null; actor_name: string; action: string; detail: string; ip: string };
const DAY = 864e5;
const flaggedIds = () => (sqlite.prepare("SELECT user_id FROM break_glass_accounts").all() as { user_id: number }[]).map((r) => r.user_id);
export const isBreakGlass = (userId: number) => !!sqlite.prepare("SELECT 1 FROM break_glass_accounts WHERE user_id=?").get(userId);

/** Called after a successful password sign-in. Logs it and alerts every active admin. */
export function breakGlassSignedIn(u: { id: number; name: string }, ip: string) {
  if (!isBreakGlass(u.id)) return;
  audit(u, "breakglass.used", "Break-glass account signed in", ip);
  userStore.list().filter((x) => x.active && x.role === "admin" && x.id !== u.id).forEach((x) =>
    pushTo(x.id, { title: "Break-glass account used", body: `${u.name} signed in from ${ip || "unknown address"}. Review it under Break-glass.`, url: "/#/break-glass", tag: `bg-${u.id}` }, "break_glass"));
}

function build(days: number) {
  const since = new Date(Date.now() - days * DAY).toISOString();
  const ids = flaggedIds();
  const users = userStore.list();
  const accounts = ids.map((id) => {
    const u = users.find((x) => x.id === id);
    const last = sqlite.prepare("SELECT created FROM audit_log WHERE actor_id=? AND action='login' ORDER BY id DESC LIMIT 1").get(id) as { created: string } | undefined;
    const uses = (sqlite.prepare("SELECT COUNT(*) c FROM audit_log WHERE actor_id=? AND action='login' AND created>=?").get(id, since) as { c: number }).c;
    const warnings: string[] = [];
    if (!u) warnings.push("Account was deleted");
    else {
      if (!u.active) warnings.push("Account is turned off, so it will not work in an emergency");
      if (u.role !== "admin") warnings.push("Account is no longer an administrator");
      if (!mfaEnabled(id)) warnings.push("Two-step sign-in is off");
      if (!last) warnings.push("Never signed in, so it has not been tested");
      else if (Date.now() - Date.parse(last.created) > 180 * DAY) warnings.push("Not used in over 6 months, sign in once to prove it still works");
    }
    return { userId: id, name: u?.name ?? "(deleted)", email: u?.email ?? "", active: !!u?.active, mfa: u ? mfaEnabled(id) : false, lastSignIn: last?.created ?? null, uses, warnings };
  });
  const reviews = new Map((sqlite.prepare("SELECT * FROM break_glass_reviews").all() as { audit_id: number; reviewer_name: string; note: string; created: string }[]).map((r) => [r.audit_id, r]));
  const rows = ids.length ? (sqlite.prepare(`SELECT * FROM audit_log WHERE actor_id IN (${ids.map(() => "?").join(",")}) AND created>=? ORDER BY id ASC`).all(...ids, since) as A[]) : [];
  type Use = { auditId: number; userId: number; name: string; at: string; ip: string; mfa: boolean; actions: { at: string; action: string; detail: string }[]; review: { by: string; note: string; at: string } | null };
  const uses: Use[] = [];
  const open = new Map<number, Use>();
  const failed: { at: string; name: string; action: string; detail: string; ip: string }[] = [];
  for (const r of rows) {
    if (r.action === "login") {
      const use: Use = { auditId: r.id, userId: r.actor_id!, name: r.actor_name, at: r.created, ip: r.ip, mfa: /authenticator/i.test(r.detail), actions: [], review: null };
      const rv = reviews.get(r.id);
      if (rv) use.review = { by: rv.reviewer_name, note: rv.note, at: rv.created };
      uses.push(use); open.set(r.actor_id!, use);
    } else if (r.action === "login.failed" || r.action === "login.blocked") failed.push({ at: r.created, name: r.actor_name, action: r.action, detail: r.detail, ip: r.ip });
    else if (r.action === "logout") open.delete(r.actor_id!);
    else if (r.action !== "breakglass.used") { const u = open.get(r.actor_id!); if (u && u.actions.length < 200) u.actions.push({ at: r.created, action: r.action, detail: r.detail }); }
  }
  // Ticket replies and notes written by these accounts, placed under the sign-in they happened in
  if (ids.length) {
    const cs = sqlite.prepare(`SELECT ticket_id, kind, author_id, created_at FROM comments WHERE author_id IN (${ids.map(() => "?").join(",")}) AND created_at>=? ORDER BY created_at ASC`).all(...ids, since) as { ticket_id: number; kind: string; author_id: number; created_at: string }[];
    for (const c of cs) {
      const mine = uses.filter((u) => u.userId === c.author_id && u.at <= c.created_at);
      const u = mine[mine.length - 1];
      if (u && u.actions.length < 200) u.actions.push({ at: c.created_at, action: "ticket." + c.kind, detail: `Ticket #${c.ticket_id}` });
    }
    uses.forEach((u) => u.actions.sort((a, b) => a.at.localeCompare(b.at)));
  }
  uses.reverse(); failed.reverse();
  // Admin password sign-ins from accounts that are not on the list, only meaningful once passwords are limited to admins
  const passwordOnlyAdmins = getSettings().passwordLogin === "admins" && entraReady();
  const unlisted = passwordOnlyAdmins
    ? (sqlite.prepare("SELECT * FROM audit_log WHERE action='login' AND created>=? ORDER BY id DESC LIMIT 500").all(since) as A[])
        .filter((r) => r.actor_id && !ids.includes(r.actor_id) && users.find((x) => x.id === r.actor_id)?.role === "admin")
        .map((r) => ({ at: r.created, name: r.actor_name, ip: r.ip }))
    : [];
  return {
    days, passwordOnlyAdmins, accounts, uses, failed, unlisted,
    unreviewed: uses.filter((u) => !u.review).length,
    candidates: users.filter((u) => u.active && u.role === "admin" && !ids.includes(u.id)).map((u) => ({ id: u.id, name: u.name, email: u.email })),
  };
}

const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const daysOf = (q: unknown) => Math.min(365, Math.max(1, Number(q) || 90));

export function registerBreakGlass(app: Express, admin: RequestHandler) {
  app.get("/api/break-glass", admin, (req, res) => res.json(build(daysOf(req.query.days))));

  app.get("/api/break-glass.csv", admin, (req, res) => {
    const r = build(daysOf(req.query.days));
    const lines = [["Signed in (UTC)", "Account", "Address", "Two-step", "Actions taken", "Reviewed by", "Reviewed (UTC)", "Review note"].map(csvCell).join(",")];
    for (const u of r.uses) lines.push([u.at, u.name, u.ip, u.mfa ? "Yes" : "No", u.actions.map((a) => `${a.action}: ${a.detail}`).join(" | "), u.review?.by ?? "", u.review?.at ?? "", u.review?.note ?? ""].map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="break-glass-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send("\ufeff" + lines.join("\r\n"));
  });

  app.post("/api/break-glass/accounts", admin, (req, res) => {
    const b = z.object({ userId: z.number().int().positive() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Choose an administrator." });
    const u = userStore.get(b.data.userId);
    if (!u || !u.active || u.role !== "admin") return res.status(400).json({ message: "Only an active administrator account can be a break-glass account." });
    if (isBreakGlass(u.id)) return res.status(409).json({ message: "That account is already on the list." });
    sqlite.prepare("INSERT INTO break_glass_accounts(user_id,by_name,created) VALUES(?,?,?)").run(u.id, req.user!.name, now());
    audit(req.user, "breakglass.add", u.email, req.ip || "");
    res.status(201).json(build(90));
  });

  app.delete("/api/break-glass/accounts/:id", admin, (req, res) => {
    const id = Number(req.params.id);
    if (!isBreakGlass(id)) return res.status(404).json({ message: "Not on the list." });
    sqlite.prepare("DELETE FROM break_glass_accounts WHERE user_id=?").run(id);
    audit(req.user, "breakglass.remove", userStore.get(id)?.email ?? String(id), req.ip || "");
    res.json(build(90));
  });

  app.post("/api/break-glass/uses/:id/review", admin, (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ note: z.string().trim().max(500).default("") }).safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: "Note is too long." });
    const row = sqlite.prepare("SELECT * FROM audit_log WHERE id=? AND action='login'").get(id) as A | undefined;
    if (!row || !row.actor_id || !isBreakGlass(row.actor_id)) return res.status(404).json({ message: "That sign-in was not found." });
    if (row.actor_id === req.user!.id) return res.status(409).json({ message: "Someone other than the account that signed in must review it." });
    if (sqlite.prepare("SELECT 1 FROM break_glass_reviews WHERE audit_id=?").get(id)) return res.status(409).json({ message: "Already reviewed." });
    sqlite.prepare("INSERT INTO break_glass_reviews(audit_id,reviewer_id,reviewer_name,note,created) VALUES(?,?,?,?,?)").run(id, req.user!.id, req.user!.name, b.data.note, now());
    audit(req.user, "breakglass.review", `Sign-in by ${row.actor_name} at ${row.created}`, req.ip || "");
    res.json(build(90));
  });
}
