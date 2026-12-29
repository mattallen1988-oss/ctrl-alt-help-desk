// Watchers and CC. Staff watchers get browser alerts about a ticket they do not own. People outside the help desk
// can be copied by email: they get technician replies and the resolution notice, and may reply by email.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now, userStore, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";
import { clientOfEmail, differentClients } from "./clients";

const MAX = 15;
type W = { id: number; ticket_id: number; user_id: number | null; email: string; name: string; added_by: string; created: string };
const list = (ticketId: number) => sqlite.prepare("SELECT * FROM ticket_watchers WHERE ticket_id=? ORDER BY id").all(ticketId) as W[];
const view = (w: W) => ({ id: w.id, userId: w.user_id, email: w.email, name: w.name, addedBy: w.added_by, kind: w.user_id ? "agent" : "email" });

/** True when this address is copied on the ticket (the main ticket for merged ones). */
export const isCc = (ticketId: number, email: string) =>
  !!sqlite.prepare("SELECT 1 FROM ticket_watchers WHERE ticket_id=? AND email<>'' AND lower(email)=lower(?)").get(ticketId, email);
export const ccName = (ticketId: number, email: string) =>
  (sqlite.prepare("SELECT name FROM ticket_watchers WHERE ticket_id=? AND lower(email)=lower(?)").get(ticketId, email) as { name: string } | undefined)?.name ?? email;

const addSchema = z.object({
  userId: z.number().int().positive().optional(),
  email: z.string().trim().toLowerCase().email().max(200).optional(),
  name: z.string().trim().max(120).optional(),
});

export function registerWatchers(app: Express, agent: RequestHandler) {
  const find = (req: { params: { id?: string } }) => ticketStore.raw(Number(req.params.id));
  const payload = (ticketId: number, me: number) => {
    const rows = list(ticketId);
    return { watchers: rows.map(view), watching: rows.some((w) => w.user_id === me) };
  };

  app.get("/api/tickets/:id/watchers", agent, (req, res) => {
    const t = find(req);
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(payload(t.id, req.user!.id));
  });

  app.post("/api/tickets/:id/watchers", agent, (req, res) => {
    const t = find(req);
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const b = addSchema.safeParse(req.body);
    if (!b.success || (!b.data.userId && !b.data.email)) return res.status(400).json({ message: "Choose a staff member or enter an email address." });
    if (list(t.id).length >= MAX) return res.status(409).json({ message: `A ticket can have up to ${MAX} watchers and copied people.` });
    let name: string, email = "", userId: number | null = null;
    if (b.data.userId) {
      const u = userStore.get(b.data.userId);
      if (!u || !u.active) return res.status(400).json({ message: "That staff member is not available." });
      userId = u.id; name = u.name;
    } else {
      email = b.data.email!;
      if (t.requesterEmail && t.requesterEmail.toLowerCase() === email) return res.status(409).json({ message: "That person is already the requester." });
      const theirs = clientOfEmail(email);
      if (theirs && differentClients({ department: theirs }, t)) return res.status(409).json({ message: `That address belongs to ${theirs}, and this ticket does not. Copied people get every reply.` });
      name = b.data.name || email;
    }
    try {
      sqlite.prepare("INSERT INTO ticket_watchers(ticket_id,user_id,email,name,added_by,created) VALUES(?,?,?,?,?,?)").run(t.id, userId, email, name, req.user!.name, now());
    } catch {
      return res.status(409).json({ message: "Already on this ticket." });
    }
    const self = userId === req.user!.id;
    commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: "Watchers", body: self ? `${req.user!.name} is watching this ticket.` : `${req.user!.name} added ${name}${email ? ` (${email})` : ""} as a ${userId ? "watcher" : "CC"}.`, minutes: 0 });
    audit(req.user, "watcher.add", `#${t.id}: ${name}${email ? " " + email : ""}`, req.ip || "");
    res.status(201).json(payload(t.id, req.user!.id));
  });

  app.delete("/api/tickets/:id/watchers/:wid", agent, (req, res) => {
    const t = find(req);
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const w = sqlite.prepare("SELECT * FROM ticket_watchers WHERE id=? AND ticket_id=?").get(Number(req.params.wid), t.id) as W | undefined;
    if (!w) return res.status(404).json({ message: "Not on this ticket." });
    sqlite.prepare("DELETE FROM ticket_watchers WHERE id=?").run(w.id);
    const self = w.user_id === req.user!.id;
    commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: "Watchers", body: self ? `${req.user!.name} stopped watching this ticket.` : `${req.user!.name} removed ${w.name} as a ${w.user_id ? "watcher" : "CC"}.`, minutes: 0 });
    audit(req.user, "watcher.remove", `#${t.id}: ${w.name}`, req.ip || "");
    res.json(payload(t.id, req.user!.id));
  });
}
