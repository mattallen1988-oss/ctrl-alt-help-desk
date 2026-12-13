// Parent and child tickets. A parent can have child tickets (sub-tasks); one level only.
// When the last open child is resolved the parent gets a note. Admins can optionally stop a parent
// from being resolved while children are still open (off by default).
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";
import { hiddenIds } from "./visibility";
import { onEvent } from "./events";

export const MAX_CHILDREN = 25;
const DONE = ["resolved", "closed"];
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

sqlite.exec("CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
export function blockCloseOn(): boolean {
  const r = sqlite.prepare("SELECT v FROM auto_config WHERE k='family'").get() as { v: string } | undefined;
  try { return !!JSON.parse(r?.v ?? "{}").blockClose; } catch { return false; }
}

export const parentOf = (childId: number): number | null =>
  (sqlite.prepare("SELECT parent_id FROM ticket_parents WHERE child_id=?").get(childId) as { parent_id: number } | undefined)?.parent_id ?? null;
export const childIds = (parentId: number): number[] =>
  (sqlite.prepare("SELECT child_id FROM ticket_parents WHERE parent_id=? ORDER BY child_id").all(parentId) as { child_id: number }[]).map((r) => r.child_id);

export function openChildren(parentId: number): number {
  return childIds(parentId).filter((c) => { const t = ticketStore.raw(c); return t && !t.mergedInto && !DONE.includes(t.status); }).length;
}

/** Called before a ticket is resolved or closed. Throws when the admin turned the guard on and children are open. */
export function assertCanClose(ticketId: number) {
  if (!blockCloseOn()) return;
  const n = openChildren(ticketId);
  if (n) throw fail(`Ticket #${ticketId} has ${n} open child ticket${n === 1 ? "" : "s"}. Resolve them first.`, 409);
}

/** Family counts for list rows: parent id and number of children, in one query each. */
export function familyCounts(ids: number[]): Map<number, { parentId: number | null; children: number }> {
  const out = new Map<number, { parentId: number | null; children: number }>();
  if (!ids.length) return out;
  const q = ids.map(() => "?").join(",");
  for (const id of ids) out.set(id, { parentId: null, children: 0 });
  for (const r of sqlite.prepare(`SELECT child_id, parent_id FROM ticket_parents WHERE child_id IN (${q})`).all(...ids) as { child_id: number; parent_id: number }[]) out.get(r.child_id)!.parentId = r.parent_id;
  for (const r of sqlite.prepare(`SELECT parent_id, COUNT(*) n FROM ticket_parents WHERE parent_id IN (${q}) GROUP BY parent_id`).all(...ids) as { parent_id: number; n: number }[]) out.get(r.parent_id)!.children = r.n;
  return out;
}

// Note on the parent when every child is done
onEvent((type, d) => {
  if (type !== "ticket.status_changed" || !DONE.includes(String(d.to))) return;
  const pid = parentOf(d.ticketId);
  if (!pid) return;
  const ids = childIds(pid);
  if (ids.length && openChildren(pid) === 0) {
    commentStore.add({ ticketId: pid, kind: "system", authorId: null, authorName: "Child tickets", body: `All ${ids.length} child ticket${ids.length === 1 ? " is" : "s are"} resolved. This ticket can be resolved.`, minutes: 0 });
  }
});

type CreateFlow = (input: any, source: string, actor: { id: number | null; name: string }) => Promise<{ ticket: { id: number } }>;

export function registerFamily(app: Express, agent: RequestHandler, admin: RequestHandler, deps: { createTicket: CreateFlow }) {
  const brief = (id: number, hidden: Set<number>) => {
    if (hidden.has(id)) return { id, restricted: true as const };
    const t = ticketStore.get(id);
    if (!t) return { id, restricted: true as const };
    return { id, restricted: false as const, subject: t.subject, status: t.status, priority: t.priority, assigneeName: t.assigneeName ?? null };
  };
  const family = (ticketId: number, viewer: any) => {
    const hidden = new Set(hiddenIds(viewer));
    const pid = parentOf(ticketId);
    const kids = childIds(ticketId);
    return {
      parent: pid ? brief(pid, hidden) : null,
      children: kids.map((c) => brief(c, hidden)),
      open: openChildren(ticketId),
      max: MAX_CHILDREN,
    };
  };

  app.get("/api/tickets/:id/family", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(family(t.id, req.user));
  });

  app.post("/api/tickets/:id/children", agent, async (req, res, next) => {
    try {
      const p = ticketStore.raw(Number(req.params.id));
      if (!p) return res.status(404).json({ message: "Ticket not found" });
      if (p.mergedInto) throw fail(`Ticket #${p.id} was merged into #${p.mergedInto}. Work it there.`, 409);
      if (parentOf(p.id)) throw fail("This ticket is already a child. Child tickets cannot have their own children.", 409);
      if (childIds(p.id).length >= MAX_CHILDREN) throw fail(`A ticket can have up to ${MAX_CHILDREN} child tickets.`, 409);
      const b = z.object({ subject: z.string().trim().min(3).max(200), assigneeId: z.number().int().positive().nullable().optional(), priority: z.string().optional() }).safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: "subject: Add a short subject" });
      const actor = { id: req.user!.id, name: req.user!.name };
      const { ticket } = await deps.createTicket({
        subject: b.data.subject,
        description: `Child ticket of #${p.id}: ${p.subject}`,
        priority: b.data.priority ?? p.priority,
        type: p.type,
        category: p.category,
        requesterName: p.requesterName,
        requesterEmail: p.requesterEmail,
        phone: p.phone || "", department: p.department || "", workShift: p.workShift || "",
        team: p.team || undefined,
        assigneeId: b.data.assigneeId ?? null,
        assetId: p.assetId, assetTag: p.assetTag, assetName: p.assetName,
      }, "agent", actor);
      sqlite.prepare("INSERT INTO ticket_parents(child_id,parent_id,created,by_name) VALUES(?,?,?,?)").run(ticket.id, p.id, now(), actor.name);
      commentStore.add({ ticketId: p.id, kind: "system", authorId: actor.id, authorName: actor.name, body: `Child ticket #${ticket.id} created: ${b.data.subject}`, minutes: 0 });
      ticketStore.update(p.id, {});
      audit(req.user, "ticket.child", `#${ticket.id} under #${p.id}`, req.ip);
      res.status(201).json({ id: ticket.id });
    } catch (e) { next(e); }
  });

  // Link an existing ticket under a parent, or unlink with parentId null
  app.put("/api/tickets/:id/parent", agent, (req, res, next) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      if (t.mergedInto) throw fail(`Ticket #${t.id} was merged into #${t.mergedInto}. Work it there.`, 409);
      const b = z.object({ parentId: z.number().int().positive().nullable() }).safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: "parentId: Enter a ticket number" });
      const actor = { id: req.user!.id, name: req.user!.name };
      if (b.data.parentId === null) {
        const old = parentOf(t.id);
        if (old) {
          sqlite.prepare("DELETE FROM ticket_parents WHERE child_id=?").run(t.id);
          commentStore.add({ ticketId: t.id, kind: "system", authorId: actor.id, authorName: actor.name, body: `Unlinked from parent #${old}`, minutes: 0 });
          commentStore.add({ ticketId: old, kind: "system", authorId: actor.id, authorName: actor.name, body: `Child ticket #${t.id} was unlinked`, minutes: 0 });
        }
        return res.json(family(t.id, req.user));
      }
      const pid = b.data.parentId;
      if (pid === t.id) throw fail("A ticket cannot be its own parent.");
      const p = ticketStore.raw(pid);
      if (!p) throw fail(`Ticket #${pid} was not found.`, 404);
      if (hiddenIds(req.user).includes(pid)) throw fail(`Ticket #${pid} was not found.`, 404);
      if (p.mergedInto) throw fail(`Ticket #${pid} was merged into #${p.mergedInto}. Use that one.`, 409);
      if (parentOf(pid)) throw fail(`Ticket #${pid} is already a child, so it cannot be a parent.`, 409);
      if (childIds(t.id).length) throw fail(`Ticket #${t.id} has children, so it cannot become a child.`, 409);
      if (childIds(pid).length >= MAX_CHILDREN && parentOf(t.id) !== pid) throw fail(`A ticket can have up to ${MAX_CHILDREN} child tickets.`, 409);
      sqlite.prepare("INSERT INTO ticket_parents(child_id,parent_id,created,by_name) VALUES(?,?,?,?) ON CONFLICT(child_id) DO UPDATE SET parent_id=excluded.parent_id, created=excluded.created, by_name=excluded.by_name").run(t.id, pid, now(), actor.name);
      commentStore.add({ ticketId: t.id, kind: "system", authorId: actor.id, authorName: actor.name, body: `Linked as a child of #${pid}`, minutes: 0 });
      commentStore.add({ ticketId: pid, kind: "system", authorId: actor.id, authorName: actor.name, body: `Ticket #${t.id} linked as a child`, minutes: 0 });
      audit(req.user, "ticket.parent", `#${t.id} under #${pid}`, req.ip);
      res.json(family(t.id, req.user));
    } catch (e) { next(e); }
  });

  app.get("/api/settings/family", admin, (_req, res) => res.json({ blockClose: blockCloseOn() }));
  app.put("/api/settings/family", admin, (req, res) => {
    const b = z.object({ blockClose: z.boolean() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Send blockClose as true or false" });
    sqlite.prepare("INSERT INTO auto_config(k,v) VALUES('family',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(b.data));
    audit(req.user, "family.settings", `blockClose=${b.data.blockClose}`, req.ip);
    res.json(b.data);
  });
}
