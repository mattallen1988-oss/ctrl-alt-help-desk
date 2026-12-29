// Ticket merge (Freshservice / Zendesk style): duplicates fold into one main ticket.
// The duplicate is closed and locked; its conversation, time, approvals, Snipe-IT
// checkouts and finished workflows move to the main ticket. Merges are permanent.
import type { Express, Request, RequestHandler, Response, NextFunction } from "express";
import { z } from "zod";
import type { Comment, Ticket } from "@shared/schema";
import { sqlite, ticketStore, commentStore, now } from "./storage";
import { snipeit } from "./snipeit";
import { audit } from "./audit";
import { differentClients } from "./clients";

type Actor = { id: number | null; name: string };
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const mergeSchema = z.object({
  sourceIds: z.array(z.number().int().positive()).min(1).max(20),
  note: z.string().trim().max(2000).default(""),
});

/** The ticket that actually holds the work (itself, or the ticket it was merged into). */
export function mainTicket(t: Ticket): Ticket {
  return t.mergedInto ? ticketStore.raw(t.mergedInto) ?? t : t;
}

const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/**
 * Which public replies a requester may see on the status page.
 * - Everything that came from tickets with the same requester email.
 * - Technician replies from other requesters' tickets only after both tickets were combined,
 *   so nobody sees messages written to someone else before the merge.
 * - Requester replies from other requesters are never shown.
 */
export function portalVisibility(viewer: Ticket) {
  const main = mainTicket(viewer);
  const cache = new Map<number, Ticket | undefined>([[main.id, main], [viewer.id, viewer]]);
  const sees = (originId: number | null | undefined, byAgent: boolean, createdAt: string, mergeCopy = false) => {
    const oid = originId ?? main.id;
    if (!cache.has(oid)) cache.set(oid, ticketStore.raw(oid));
    const o = cache.get(oid);
    if (!o) return false;
    // The copied original request duplicates the viewer's own description
    if (mergeCopy && o.id === viewer.id) return false;
    if (lower(o.requesterEmail) && lower(o.requesterEmail) === lower(viewer.requesterEmail)) return true;
    if (o.id === viewer.id) return true;
    if (!byAgent) return false;
    const cutoff = [viewer.mergedAt ?? "", o.mergedAt ?? ""].sort().pop()!;
    return cutoff !== "" && createdAt >= cutoff;
  };
  return { main, sees };
}

export function portalComments(viewer: Ticket): { main: Ticket; comments: Comment[] } {
  const { main, sees } = portalVisibility(viewer);
  const comments = commentStore.list(main.id).filter((c) => c.kind === "reply" && sees(c.mergedFrom, c.authorId !== null, c.createdAt, c.mergeCopy));
  return { main, comments };
}

/** Blocks changes to merged tickets. Work continues on the main ticket. */
export function lockMerged(...allow: string[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" || allow.some((a) => req.path.endsWith(a))) return next();
    const tid = Number(req.params.id);
    if (!Number.isInteger(tid)) return next();
    const t = ticketStore.raw(tid);
    if (t?.mergedInto) {
      return res.status(409).json({ message: `Ticket #${t.id} was merged into #${t.mergedInto}. Work it there.`, mergedInto: t.mergedInto });
    }
    next();
  };
}

export function mergeTickets(targetId: number, sourceIds: number[], note: string, actor: Actor) {
  const ids = Array.from(new Set(sourceIds));
  if (ids.includes(targetId)) throw fail(400, "A ticket can't be merged into itself");
  const target = ticketStore.raw(targetId);
  if (!target) throw fail(404, "Main ticket not found");
  if (target.mergedInto) throw fail(409, `Ticket #${target.id} was already merged into #${target.mergedInto}. Merge into #${target.mergedInto} instead.`);
  if (target.status === "closed") throw fail(409, `Ticket #${target.id} is closed. Reopen it or choose another main ticket.`);

  const sources = ids.map((sid) => {
    const s = ticketStore.raw(sid);
    if (!s) throw fail(404, `Ticket #${sid} not found`);
    if (s.mergedInto) throw fail(409, `Ticket #${sid} was already merged into #${s.mergedInto}`);
    // After a merge both requesters get the same replies
    if (differentClients(s, target) && lower(s.requesterEmail) !== lower(target.requesterEmail)) {
      throw fail(409, `Ticket #${sid} and #${target.id} belong to different clients, so they can't be merged. Their requesters would see the same replies.`);
    }
    if (sqlite.prepare("SELECT 1 FROM workflow_runs WHERE ticket=? AND status='Running'").get(sid)) {
      throw fail(409, `Ticket #${sid} has a running workflow. Finish or cancel it before merging.`);
    }
    if (sqlite.prepare("SELECT 1 FROM consumable_issues WHERE ticket=? AND status IN ('Sending','Verify in Snipe-IT')").get(sid)) {
      throw fail(409, `Ticket #${sid} has a Snipe-IT checkout that still needs to be verified. Reconcile it before merging.`);
    }
    return s;
  });

  const stamp = now();
  const summaries: string[] = [];
  const moveComments = sqlite.prepare("UPDATE comments SET ticket_id=?, merged_from=COALESCE(merged_from, ?) WHERE ticket_id=? AND kind!='system'");
  const copy = sqlite.prepare(
    "INSERT INTO comments(ticket_id, kind, author_id, author_name, body, minutes, merged_from, merge_copy, created_at) VALUES(?, 'reply', NULL, ?, ?, 0, ?, 1, ?)",
  );
  sqlite.transaction(() => {
    for (const s of sources) {
      const stats = sqlite.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(minutes),0) AS m FROM comments WHERE ticket_id=? AND kind!='system'").get(s.id) as { n: number; m: number };
      // Replies and notes move (the activity log stays on the duplicate). The original request becomes part of the main conversation at its original time
      copy.run(target.id, s.requesterName || s.requesterEmail || "Requester", `Original request #${s.id}: ${s.subject}${s.description ? `\n\n${s.description}` : ""}`, s.id, s.createdAt);
      moveComments.run(target.id, s.id, s.id);
      const approvals = sqlite.prepare("UPDATE purchase_approvals SET ticket=? WHERE ticket=?").run(target.id, s.id).changes;
      sqlite.prepare("UPDATE OR IGNORE cjis_flags SET ticket_id=? WHERE ticket_id=?").run(target.id, s.id);
      sqlite.prepare("DELETE FROM cjis_flags WHERE ticket_id=?").run(s.id);
      sqlite.prepare("UPDATE quotes SET ticket_id=? WHERE ticket_id=?").run(target.id, s.id);
      sqlite.prepare("UPDATE ticket_costs SET ticket_id=? WHERE ticket_id=?").run(target.id, s.id);
      const issues = sqlite.prepare("UPDATE consumable_issues SET ticket=? WHERE ticket=?").run(target.id, s.id).changes;
      sqlite.prepare("UPDATE workflow_runs SET ticket=? WHERE ticket=?").run(target.id, s.id);
      sqlite.prepare("UPDATE workflow_tasks SET ticket=? WHERE ticket=?").run(target.id, s.id);
      sqlite.prepare("UPDATE email_receipts SET ticket_id=? WHERE ticket_id=?").run(target.id, s.id);
      sqlite.prepare("UPDATE attachments SET ticket_id=? WHERE ticket_id=?").run(target.id, s.id);
      sqlite.prepare("UPDATE tickets SET linked_major=? WHERE linked_major=?").run(target.id, s.id);
      // Tickets merged into this one earlier now point at the new main ticket
      sqlite.prepare("UPDATE tickets SET merged_into=? WHERE merged_into=?").run(target.id, s.id);
      ticketStore.update(s.id, {
        status: "closed",
        resolvedAt: s.resolvedAt ?? stamp,
        mergedInto: target.id,
        mergedAt: stamp,
      });
      commentStore.add({
        ticketId: s.id,
        kind: "system",
        authorId: actor.id,
        authorName: actor.name,
        body: `Merged into #${target.id} by ${actor.name}. The conversation, time and approvals moved there.${note ? `\nReason: ${note}` : ""}`,
        minutes: 0,
      });
      const moved = [
        stats.n ? `${stats.n} message${stats.n === 1 ? "" : "s"}` : "",
        stats.m ? `${stats.m} minutes logged` : "",
        approvals ? `${approvals} approval${approvals === 1 ? "" : "s"}` : "",
        issues ? `${issues} Snipe-IT checkout${issues === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const extra = [
        lower(s.requesterEmail) !== lower(target.requesterEmail) ? `requester ${s.requesterName || s.requesterEmail}` : "",
        s.assetTag && s.assetId !== target.assetId ? `asset ${s.assetTag}` : "",
      ].filter(Boolean);
      const details = [moved.length ? `moved ${moved.join(", ")}` : "no replies to move", ...extra];
      summaries.push(`#${s.id} "${s.subject}" (${details.join("; ")})`);
    }
    commentStore.add({
      ticketId: target.id,
      kind: "system",
      authorId: actor.id,
      authorName: actor.name,
      body: `Merged into this ticket by ${actor.name}: ${summaries.join("; ")}.${note ? `\nReason: ${note}` : ""}`,
      minutes: 0,
    });
    ticketStore.update(target.id, {});
  })();

  for (const s of sources) {
    if (s.assetId) void snipeit.addAssetNote(s.assetId, `Help desk ticket #${s.id} was merged into #${target.id}: ${target.subject}`);
  }
  return { target: target.id, merged: sources.map((s) => s.id) };
}

export function registerMerge(app: Express, agent: RequestHandler) {
  app.post("/api/tickets/:id/merge", agent, (req, res, next) => {
    try {
      const b = mergeSchema.safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: "Choose up to 20 tickets to merge." });
      const r = mergeTickets(Number(req.params.id), b.data.sourceIds, b.data.note, { id: req.user!.id, name: req.user!.name });
      audit(req.user, "ticket.merge", `#${r.merged.join(", #")} into #${r.target}`, req.ip);
      res.json(r);
    } catch (e) {
      next(e);
    }
  });
}

/** Extra fields for the agent ticket view. */
export function mergeInfo(t: Ticket) {
  const into = t.mergedInto ? ticketStore.raw(t.mergedInto) : undefined;
  const from = sqlite
    .prepare("SELECT id, subject, requester_name AS requesterName, requester_email AS requesterEmail, merged_at AS mergedAt FROM tickets WHERE merged_into=? ORDER BY merged_at, id")
    .all(t.id) as { id: number; subject: string; requesterName: string; requesterEmail: string; mergedAt: string }[];
  return { mergedInto: into ? { id: into.id, subject: into.subject } : null, mergedFrom: from };
}
