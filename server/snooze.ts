// Snooze: hide a ticket from the working queues until a date, or until the requester replies.
// It never changes the status or the SLA clock. A snoozed ticket still shows in search, All tickets and the Snoozed queue.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, userStore, now, wakeDay } from "./storage";
import { every } from "./jobs";
import { audit } from "./audit";
import { pushTo } from "./push";

type S = { ticket_id: number; until_date: string | null; by_id: number | null; by_name: string; created: string };
const isOpen = (status: string) => ["new", "open", "pending"].includes(status);

/** Active snoozes keyed by ticket id. */
export function snoozeFor() {
  const m = new Map<number, { until: string | null; by: string; since: string }>();
  for (const r of sqlite.prepare("SELECT * FROM ticket_snoozes").all() as S[]) m.set(r.ticket_id, { until: r.until_date, by: r.by_name, since: r.created });
  return m;
}
/** Removes a snooze without a notice, for example when the ticket is resolved. */
export function clearSnooze(ticketId: number) { sqlite.prepare("DELETE FROM ticket_snoozes WHERE ticket_id=?").run(ticketId); }

/** Ends a snooze, leaves a note on the ticket and alerts the person who snoozed it and the assignee. */
export function wakeTicket(ticketId: number, why: string, quiet = false) {
  const r = sqlite.prepare("DELETE FROM ticket_snoozes WHERE ticket_id=? RETURNING *").get(ticketId) as S | undefined;
  if (!r) return false;
  const t = ticketStore.raw(ticketId);
  if (!t) return true;
  commentStore.add({ ticketId, kind: "system", authorId: null, authorName: "System", body: `Snooze ended. ${why}.`, minutes: 0 });
  if (isOpen(t.status) && !quiet) {
    const who = Array.from(new Set<number>([r.by_id ?? 0, t.assigneeId ?? 0])).filter((x) => x > 0);
    who.forEach((id) => pushTo(id, { title: `Back from snooze: #${ticketId}`, body: `${t.subject} (${why})`.slice(0, 120), url: `./#/tickets/${ticketId}`, tag: `snooze-${ticketId}` }, "snooze_end"));
  }
  return true;
}

export function wakeDue() {
  const day = wakeDay();
  const due = sqlite.prepare("SELECT s.ticket_id id, t.status FROM ticket_snoozes s LEFT JOIN tickets t ON t.id=s.ticket_id WHERE s.until_date IS NOT NULL AND s.until_date <= ?").all(day) as { id: number; status: string | null }[];
  for (const d of due) { if (d.status && isOpen(d.status)) wakeTicket(d.id, "The snooze date arrived"); else clearSnooze(d.id); }
  sqlite.prepare("DELETE FROM ticket_snoozes WHERE ticket_id NOT IN (SELECT id FROM tickets)").run();
}

const body = z.object({
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31").nullable().default(null),
});

export function registerSnooze(app: Express, agent: RequestHandler) {
  every(60000, "snooze", wakeDue, 25000);

  app.post("/api/tickets/:id/snooze", agent, (req, res) => {
    const b = body.safeParse(req.body ?? {});
    if (!b.success) return res.status(400).json({ message: b.error.issues[0].message });
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    if (t.mergedInto) return res.status(409).json({ message: "A merged ticket cannot be snoozed" });
    if (!isOpen(t.status)) return res.status(409).json({ message: "Only open tickets can be snoozed" });
    const until = b.data.until;
    if (until) {
      if (until <= wakeDay()) return res.status(400).json({ message: "Choose a date after today" });
      if (until > new Date(Date.now() + 120 * 86400000).toLocaleDateString("en-CA")) return res.status(400).json({ message: "A snooze can last up to 120 days" });
    }
    sqlite.prepare(`INSERT INTO ticket_snoozes(ticket_id,until_date,by_id,by_name,created) VALUES(?,?,?,?,?)
      ON CONFLICT(ticket_id) DO UPDATE SET until_date=excluded.until_date, by_id=excluded.by_id, by_name=excluded.by_name, created=excluded.created`).run(t.id, until, req.user!.id, req.user!.name, now());
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${req.user!.name} snoozed this ticket ${until ? `until ${until}` : "until the requester replies"}`, minutes: 0 });
    audit(req.user, "ticket.snooze", `#${t.id} ${until ?? "until reply"}`, req.ip);
    res.json({ ok: true, until });
  });
  app.delete("/api/tickets/:id/snooze", agent, (req, res) => {
    const id = Number(req.params.id);
    if (!wakeTicket(id, `${req.user!.name} ended it early`, true)) return res.status(404).json({ message: "This ticket is not snoozed" });
    audit(req.user, "ticket.unsnooze", `#${id}`, req.ip);
    res.json({ ok: true });
  });
}
