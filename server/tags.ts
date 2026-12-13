// Tags: short free labels on tickets, for filtering and reporting across categories.
import { trimEnd, trimBoth } from "./text";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";
import { hiddenIds } from "./visibility";

export const MAX_TAGS = 10;

/** Lowercase, spaces become dashes, only letters, digits and a few joiners, 1 to 30 characters. */
export function cleanTag(raw: string): string {
  return trimBoth(String(raw ?? "").slice(0, 200).trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._\/-]/g, ""), "-").slice(0, 30);
}

export const getTags = (ticketId: number): string[] =>
  (sqlite.prepare("SELECT tag FROM ticket_tags WHERE ticket_id=? ORDER BY tag").all(ticketId) as { tag: string }[]).map((r) => r.tag);

export function tagsFor(ids: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (!ids.length) return out;
  const rows = sqlite.prepare(`SELECT ticket_id, tag FROM ticket_tags WHERE ticket_id IN (${ids.map(() => "?").join(",")}) ORDER BY tag`).all(...ids) as { ticket_id: number; tag: string }[];
  for (const r of rows) (out.get(r.ticket_id) ?? out.set(r.ticket_id, []).get(r.ticket_id)!).push(r.tag);
  return out;
}

/** Replace a ticket's tags. Returns the final list and whether anything changed. Throws a 400 on bad input. */
export function setTags(ticketId: number, input: string[], actorName: string): { tags: string[]; changed: boolean } {
  const wanted = Array.from(new Set(input.map(cleanTag).filter(Boolean)));
  if (wanted.length > MAX_TAGS) throw Object.assign(new Error(`A ticket can have up to ${MAX_TAGS} tags.`), { status: 400 });
  const before = getTags(ticketId);
  const same = before.length === wanted.length && before.every((t) => wanted.includes(t));
  if (same) return { tags: before, changed: false };
  sqlite.transaction(() => {
    sqlite.prepare("DELETE FROM ticket_tags WHERE ticket_id=?").run(ticketId);
    const ins = sqlite.prepare("INSERT INTO ticket_tags(ticket_id,tag) VALUES(?,?)");
    for (const t of wanted) ins.run(ticketId, t);
  })();
  const added = wanted.filter((t) => !before.includes(t)), removed = before.filter((t) => !wanted.includes(t));
  const parts = [added.length ? `added ${added.join(", ")}` : "", removed.length ? `removed ${removed.join(", ")}` : ""].filter(Boolean);
  commentStore.add({ ticketId, kind: "system", authorId: null, authorName: actorName, body: `Tags: ${parts.join("; ")}`, minutes: 0 });
  return { tags: wanted.slice().sort(), changed: true };
}

export function registerTags(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/tags", agent, (req, res) => {
    const hide = hiddenIds(req.user);
    const rows = sqlite.prepare("SELECT tag, ticket_id FROM ticket_tags").all() as { tag: string; ticket_id: number }[];
    const hidden = new Set(hide);
    const counts = new Map<string, number>();
    for (const r of rows) if (!hidden.has(r.ticket_id)) counts.set(r.tag, (counts.get(r.tag) ?? 0) + 1);
    res.json(Array.from(counts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, 300));
  });

  app.get("/api/tickets/:id/tags", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json({ tags: getTags(t.id), max: MAX_TAGS });
  });

  app.put("/api/tickets/:id/tags", agent, (req, res, next) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      if (t.mergedInto) return res.status(409).json({ message: `Ticket #${t.id} was merged into #${t.mergedInto}. Work it there.` });
      const b = z.object({ tags: z.array(z.string().max(60)).max(30) }).safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: "tags: Send a list of tags" });
      const r = setTags(t.id, b.data.tags, req.user!.name);
      if (r.changed) { ticketStore.update(t.id, {}); audit(req.user, "ticket.tags", `#${t.id}: ${r.tags.join(", ")}`, req.ip); }
      res.json({ tags: r.tags, max: MAX_TAGS });
    } catch (e) { next(e); }
  });

  // Admin cleanup: remove one tag from every ticket
  app.delete("/api/tags/:tag", admin, (req, res) => {
    const tag = cleanTag(String(req.params.tag));
    const n = sqlite.prepare("DELETE FROM ticket_tags WHERE tag=?").run(tag).changes;
    audit(req.user, "tag.delete", `${tag} (${n} tickets)`, req.ip);
    res.json({ removed: n });
  });
}
