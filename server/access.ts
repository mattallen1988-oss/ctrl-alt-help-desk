// Access tracking built on permission requests:
// - approvals by email for people without a help desk login (supervisors, department heads)
// - temporary access with a removal date and an automatic removal ticket
// - the access register (who holds access to what), used during offboarding
// - periodic access reviews, one ticket per system
// - Snipe-IT license seats checked in when access is removed
import type { Express, RequestHandler } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, ticketStore, getSettings, now } from "./storage";
import { snipeit, snipeConfigured, SnipeError } from "./snipeit";
import { sendMail, layout, appLink, mailReady } from "./mailer";
import { quotePublic } from "./quotes";
import { audit } from "./audit";
import { requests, label, log, today } from "./procurement";
import { lastRun, markRun, every } from "./jobs";

type Actor = { id: number | null; name: string };
type Agent = { id: number; name: string };
export type CreateTicket = (
  input: { subject: string; description: string; priority: string; type: string; category: string; requesterName: string; requesterEmail: string; team?: string; assigneeId?: number | null },
  source: string,
  actor: Actor,
) => Promise<{ ticket: { id: number } }>;

const LINK_DAYS = 14;
const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export const emailOf = (s: string | null | undefined) => (String(s ?? "").match(/[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? "").toLowerCase();
const row = (id: number | string) => sqlite.prepare("SELECT * FROM purchase_approvals WHERE id=?").get(id) as any;

/**
 * Creates a new single-use approval link (older links stop working). When outbound email works,
 * the link goes only to the approver. Otherwise it is returned once so the agent can forward it.
 */
export async function issueApprovalLink(id: number, actor: Agent): Promise<{ emailed: boolean; link?: string }> {
  const a = row(id);
  const token = crypto.randomBytes(24).toString("base64url");
  const expires = new Date(Date.now() + LINK_DAYS * 864e5).toISOString();
  sqlite.prepare("UPDATE purchase_approvals SET token_hash=?, token_expires=? WHERE id=?").run(hash(token), expires, id);
  const path = `/approve/${id}/${token}`;
  const href = appLink(path);
  const t = ticketStore.raw(a.ticket);
  if (mailReady() && href) {
    const what = a.kind === "permission" ? `${a.access_level} access to ${a.item} for ${a.for_user}` : `the purchase of ${a.item}`;
    const status = await sendMail(
      [a.approver_email],
      `Approval needed: ${a.kind === "permission" ? `${a.item} access for ${a.for_user}` : a.item} (Ticket #${a.ticket})`,
      layout(
        "Your approval is needed",
        [
          `Hi ${a.approver_name || "there"},`,
          `${actor.name} in IT is asking you to approve ${what}.`,
          ...(a.remove_on ? [`The access would be removed on ${a.remove_on}.`] : []),
          ...(t ? [`Ticket #${t.id}: ${t.subject}`] : []),
          `The link works once and expires in ${LINK_DAYS} days. You do not need a help desk account.`,
        ],
        { href, label: "Review the request" },
      ),
      "approval",
    );
    if (status === "sent") {
      log(a.ticket, actor, `Approval link emailed to ${a.approver_email}`);
      return { emailed: true };
    }
  }
  log(a.ticket, actor, `Approval link created for ${a.approver_email}. ${actor.name} must forward it.`);
  audit(actor, "approval.link", `#${a.ticket} link for ${a.approver_email} shown to ${actor.name}`);
  return { emailed: false, link: path };
}

function checkToken(id: string, token: string) {
  const a = row(id);
  if (!a?.token_hash || typeof token !== "string" || token.length > 100) return undefined;
  const ok = crypto.timingSafeEqual(Buffer.from(a.token_hash), Buffer.from(hash(token)));
  return ok ? a : undefined;
}

const hits = new Map<string, { n: number; reset: number }>();
function limited(key: string, max = 30) {
  const t = Date.now(), h = hits.get(key);
  if (!h || h.reset < t) {
    hits.set(key, { n: 1, reset: t + 15 * 60000 });
    return false;
  }
  return ++h.n > max;
}

type AccessFilter = { status?: "Granted" | "Removed"; people?: string[]; text?: string };
/** Filters are fixed shapes with bound values only. No caller supplies SQL text. */
function accessRows(f: AccessFilter = {}) {
  const sql = [`${requests} WHERE p.kind='permission' AND p.status IN ('Granted','Removed')`];
  const args: string[] = [];
  if (f.status) { sql.push("AND p.status=?"); args.push(f.status); }
  if (f.people?.length) { sql.push(`AND (${f.people.map(() => "lower(p.for_user) LIKE ?").join(" OR ")})`); args.push(...f.people.map((p) => `%${p}%`)); }
  if (f.text) { sql.push("AND (lower(p.for_user) LIKE ? OR lower(p.item) LIKE ? OR lower(p.access_level) LIKE ?)"); const like = `%${f.text}%`; args.push(like, like, like); }
  sql.push("ORDER BY lower(p.item), lower(p.for_user)");
  return sqlite.prepare(sql.join(" ")).all(...args) as any[];
}

/** Active access held by one person, matched by email or name. Used for the offboarding return list. */
export function accessHeldBy(email: string, name: string) {
  const people: string[] = [];
  if (email.length >= 3) people.push(email.toLowerCase());
  if (name.length >= 3) people.push(name.toLowerCase());
  if (!people.length) return [];
  return accessRows({ status: "Granted", people });
}

/** Opens a removal ticket for each grant whose "remove on" date has arrived. */
export async function runRemovals(createTicket: CreateTicket) {
  const due = sqlite.prepare("SELECT * FROM purchase_approvals WHERE kind='permission' AND status='Granted' AND remove_on IS NOT NULL AND remove_on<=? AND removal_ticket IS NULL").all(today()) as any[];
  const s = getSettings();
  for (const a of due) {
    const origin = ticketStore.raw(a.ticket);
    const { ticket } = await createTicket(
      {
        subject: `Remove access: ${a.access_level} on ${a.item} for ${a.for_user}`.slice(0, 200),
        description: `Temporary access ended on ${a.remove_on}.\n\nRemove ${a.access_level} access to ${a.item} for ${a.for_user}, then open ticket #${a.ticket} and choose "Mark as removed"${a.license_name ? ` (this also checks the ${a.license_name} seat back in to Snipe-IT)` : ""}.`,
        priority: "normal",
        type: "request",
        category: s.categories.includes("Account / Access") ? "Account / Access" : s.categories[s.categories.length - 1],
        requesterName: origin?.requesterName || "Access tracking",
        requesterEmail: "",
        team: origin?.team || undefined,
      },
      "access",
      { id: null, name: "Access tracking" },
    );
    sqlite.prepare("UPDATE purchase_approvals SET removal_ticket=? WHERE id=?").run(ticket.id, a.id);
    log(a.ticket, { id: null as any, name: "Access tracking" }, `Removal date reached. Ticket #${ticket.id} opened to remove ${label(a)}`);
  }
  return due.length;
}

/** One ticket per system listing everyone who holds access, so the owner can confirm or remove it. */
export async function runAccessReview(createTicket: CreateTicket) {
  const s = getSettings();
  const rows = accessRows({ status: "Granted" });
  const bySystem = new Map<string, any[]>();
  for (const r of rows) {
    const k = r.item.trim().toLowerCase();
    bySystem.set(k, [...(bySystem.get(k) ?? []), r]);
  }
  const team = s.supportTeams.some((t) => t.name === s.accessReviewTeam) ? s.accessReviewTeam : undefined;
  const opened: number[] = [];
  for (const list of Array.from(bySystem.values())) {
    const system = list[0].item;
    const lines = list.map((r) => `- ${r.for_user}: ${r.access_level} (granted ${String(r.granted).slice(0, 10)}, ticket #${r.ticket}${r.remove_on ? `, remove on ${r.remove_on}` : ""})`);
    const { ticket } = await createTicket(
      {
        subject: `Access review: ${system}`.slice(0, 200),
        description: `Confirm that each person still needs this access. For anyone who does not, remove the access in ${system}, then open the listed ticket and choose "Mark as removed".\n\n${lines.join("\n")}`.slice(0, 20000),
        priority: "low",
        type: "request",
        category: s.categories.includes("Account / Access") ? "Account / Access" : s.categories[s.categories.length - 1],
        requesterName: "Access review",
        requesterEmail: "",
        team,
      },
      "access-review",
      { id: null, name: "Access review" },
    );
    opened.push(ticket.id);
  }
  markRun("access-review");
  return opened;
}

export function registerAccess(app: Express, agent: RequestHandler, admin: RequestHandler, createTicket: CreateTicket) {
  const base = "/api/tickets/:id/procurement/approvals/:approval";
  const mine = (req: any) => {
    const a = row(req.params.approval);
    return a && a.ticket === Number(req.params.id) ? a : undefined;
  };

  // New approval link (the old one stops working)
  app.post(`${base}/link`, agent, async (req, res) => {
    const a = mine(req);
    if (!a?.approver_email) return res.status(404).json({ message: "Approval not found" });
    if (a.status !== "Pending") return res.status(409).json({ message: "This request has already been decided." });
    if (a.requester !== req.user!.id && req.user!.role !== "admin") return res.status(403).json({ message: "Only the agent who asked, or an admin, can send a new link." });
    res.json(await issueApprovalLink(a.id, req.user!));
  });

  app.put(`${base}/remove-on`, agent, (req, res) => {
    const a = mine(req);
    if (!a || a.kind !== "permission") return res.status(404).json({ message: "Permission request not found" });
    const v = z.object({ removeOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).safeParse(req.body);
    if (!v.success) return res.status(400).json({ message: "Choose a date, or clear it." });
    if (!["Pending", "Approved", "Granted"].includes(a.status)) return res.status(409).json({ message: "This access is no longer active." });
    if (v.data.removeOn && v.data.removeOn <= today()) return res.status(400).json({ message: "The removal date must be in the future." });
    sqlite.prepare("UPDATE purchase_approvals SET remove_on=?, removal_ticket=NULL WHERE id=?").run(v.data.removeOn, a.id);
    log(a.ticket, req.user!, v.data.removeOn ? `Access removal date set to ${v.data.removeOn}: ${label(a)}` : `Removal date cleared: ${label(a)}`);
    res.json({ ok: true });
  });

  app.post(`${base}/removed`, agent, async (req, res) => {
    const a = mine(req);
    if (!a || a.kind !== "permission") return res.status(404).json({ message: "Permission request not found" });
    if (a.status !== "Granted") return res.status(409).json({ message: a.status === "Removed" ? "Access was already marked as removed." : "Only granted access can be removed." });
    let seatNote = "";
    if (a.license_id && a.seat_id) {
      try {
        if (!snipeConfigured()) throw new SnipeError("Snipe-IT is not configured");
        await snipeit.checkinSeat(a.license_id, a.seat_id, `Help Desk ticket #${a.ticket}: access removed`);
        seatNote = `. ${a.license_name || "License"} seat checked back in to Snipe-IT`;
      } catch (e) {
        seatNote = `. The ${a.license_name || "license"} seat could not be checked in (${(e as Error).message}). Check it in manually in Snipe-IT`;
      }
    }
    const r = sqlite.prepare("UPDATE purchase_approvals SET status='Removed', removed=?, removed_by=? WHERE id=? AND status='Granted'").run(now(), req.user!.id, a.id);
    if (!r.changes) return res.status(409).json({ message: "Access was already marked as removed." });
    log(a.ticket, req.user!, `${req.user!.name} marked as removed: ${label(a)}${seatNote}`);
    if (a.removal_ticket && a.removal_ticket !== a.ticket) log(a.removal_ticket, req.user!, `Access marked as removed on ticket #${a.ticket}${seatNote}`);
    audit(req.user, "access.remove", `#${a.ticket} ${label(a)}`, req.ip);
    res.json({ ok: true, seatNote });
  });

  // ----- Access register -----
  app.get("/api/access", agent, (req, res) => {
    const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 200);
    const state = String(req.query.status ?? "active");
    const status = state === "removed" ? "Removed" : state === "all" ? undefined : "Granted";
    const rows = accessRows({ status, text: q || undefined });
    res.json(rows.slice(0, 1000));
  });

  /** Access held by one person (by email or name), shown on tickets and used for offboarding. */
  app.get("/api/access/person", agent, (req, res) => {
    const email = String(req.query.email ?? "").trim().toLowerCase();
    const name = String(req.query.name ?? "").trim().toLowerCase();
    if (email.length < 3 && name.length < 3) return res.json([]);
    const people: string[] = [];
    if (email.length >= 3) people.push(email);
    if (name.length >= 3) people.push(name);
    res.json(accessRows({ status: "Granted", people }));
  });

  app.get("/api/access/licenses", agent, async (req, res) => {
    if (!snipeConfigured()) return res.json([]);
    try {
      res.json(await snipeit.licenses(String(req.query.q ?? "").slice(0, 100)));
    } catch (e) {
      res.status(502).json({ message: (e as Error).message });
    }
  });

  app.post("/api/access/removals/run", admin, async (_req, res) => res.json({ opened: await runRemovals(createTicket) }));
  app.get("/api/access/review", agent, (_req, res) => res.json({ lastRun: lastRun("access-review"), days: getSettings().accessReviewDays }));
  app.post("/api/access/review/run", admin, async (req, res) => {
    const opened = await runAccessReview(createTicket);
    audit(req.user, "access.review", `Opened ${opened.length} review ticket(s)`, req.ip);
    res.json({ opened });
  });

  // ----- Approval page for people without a login -----
  app.get("/api/public/approvals/:id/:token", (req, res) => {
    if (limited("a:" + req.ip)) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const a = checkToken(req.params.id, req.params.token);
    if (!a) return res.status(404).json({ message: "This approval link is not valid. It may have been replaced by a newer link." });
    const t = ticketStore.raw(a.ticket);
    const requester = sqlite.prepare("SELECT name FROM users WHERE id=?").get(a.requester) as { name: string } | undefined;
    res.json({
      appName: getSettings().appName,
      quote: quotePublic(a), kind: a.kind, item: a.item, cents: a.cents, level: a.access_level, forUser: a.for_user, removeOn: a.remove_on,
      status: a.status, decided: a.decided, reason: a.reason, approverName: a.approver_name,
      requestedBy: requester?.name ?? "IT", ticket: t ? { id: t.id, subject: t.subject, requesterName: t.requesterName } : null,
      expired: a.status === "Pending" && (!a.token_expires || a.token_expires < now()),
    });
  });

  app.post("/api/public/approvals/:id/:token", (req, res) => {
    if (limited("a:" + req.ip)) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const a = checkToken(req.params.id, req.params.token);
    if (!a) return res.status(404).json({ message: "This approval link is not valid. It may have been replaced by a newer link." });
    const b = z.object({ status: z.enum(["Approved", "Declined"]), reason: z.string().trim().max(500).default("") }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Choose approve or decline." });
    if (b.data.status === "Declined" && !b.data.reason) return res.status(400).json({ message: "Add a short reason so IT can follow up." });
    if (a.status !== "Pending") return res.status(409).json({ message: `This request was already ${String(a.status).toLowerCase()}.` });
    if (!a.token_expires || a.token_expires < now()) return res.status(410).json({ message: "This link has expired. Ask IT to send a new one." });
    const r = sqlite.prepare("UPDATE purchase_approvals SET status=?, reason=?, decided=?, token_hash=NULL WHERE id=? AND status='Pending'").run(b.data.status, b.data.reason, now(), a.id);
    if (!r.changes) return res.status(409).json({ message: "This request has already been decided." });
    const who = `${a.approver_name || a.approver_email} (${a.approver_email}, by email link)`;
    log(a.ticket, { id: null as any, name: a.approver_name || a.approver_email }, `${who} ${b.data.status.toLowerCase()} ${label(a)}${b.data.reason ? `: ${b.data.reason}` : ""}`);
    audit({ id: null, name: a.approver_email }, "approval.decide", `#${a.ticket} ${b.data.status} by email link: ${label(a)}`, req.ip);
    res.json({ ok: true, status: b.data.status });
  });

  // ----- Jobs -----
  every(5 * 60000, "access removals", () => runRemovals(createTicket), 20000);
  every(60 * 60000, "access review", async () => {
    const days = getSettings().accessReviewDays;
    if (!days) return;
    const last = lastRun("access-review");
    if (!last) return markRun("access-review"); // first period starts when the setting is turned on
    if (Date.now() - Date.parse(last) >= days * 864e5) await runAccessReview(createTicket);
  }, 30000);
}
