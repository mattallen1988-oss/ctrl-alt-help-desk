// REST API v1 extras: list, update, tags, and the OpenAPI description. Create, read and comment live in routes.ts.
import { trimEnd } from "./text";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, getSettings } from "./storage";
import { STATUSES, PRIORITIES } from "@shared/schema";
import { getTags, tagsFor, setTags, cleanTag } from "./tags";
import { checkFields, saveFields, valuesByKey, defs } from "./fields";
import { parentOf, childIds } from "./family";
import { openApiSpec } from "./openapi";

const patchSchema = z.object({
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  category: z.string().max(60).optional(),
  team: z.string().trim().min(1).max(60).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
  tags: z.array(z.string().max(60)).max(30).optional(),
  customFields: z.record(z.string(), z.any()).optional(),
});

export function registerApiV1(app: Express, key: RequestHandler, deps: { updateTicket: (id: number, patch: any, actor: { id: number | null; name: string }) => unknown; ticketUrl: (id: number) => string | null }) {
  const api = { id: null as number | null, name: "API" };
  const row = (t: any, tags: string[]) => ({ id: t.id, subject: t.subject, status: t.status, priority: t.priority, type: t.type, category: t.category, team: t.team || null, assignee: t.assigneeName ?? null, tags, createdAt: t.createdAt, updatedAt: t.updatedAt, url: deps.ticketUrl(t.id) });

  app.get("/api/v1/openapi.json", (req, res) => {
    const base = trimEnd(getSettings().publicUrl, "/") || `${req.protocol}://${req.get("host")}`;
    res.json(openApiSpec(base));
  });

  // CJIS flagged tickets are left out of the list. Fetching one by number still works with the key.
  app.get("/api/v1/tickets", key, (req, res) => {
    const q = z.object({
      status: z.enum([...STATUSES, "open_all"] as [string, ...string[]]).optional(),
      priority: z.enum(PRIORITIES).optional(),
      tag: z.string().optional(),
      updatedSince: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }).safeParse(req.query);
    if (!q.success) return res.status(400).json({ message: "Check the filters: status, priority, tag, updatedSince, limit, offset" });
    const where = ["t.merged_into IS NULL", "t.id NOT IN (SELECT ticket_id FROM cjis_flags)"], args: any[] = [];
    if (q.data.status === "open_all") where.push("t.status NOT IN ('resolved','closed')");
    else if (q.data.status) { where.push("t.status=?"); args.push(q.data.status); }
    if (q.data.priority) { where.push("t.priority=?"); args.push(q.data.priority); }
    if (q.data.tag) { where.push("EXISTS (SELECT 1 FROM ticket_tags g WHERE g.ticket_id=t.id AND g.tag=?)"); args.push(cleanTag(q.data.tag)); }
    if (q.data.updatedSince) { if (Number.isNaN(Date.parse(q.data.updatedSince))) return res.status(400).json({ message: "updatedSince: Use a date such as 2026-12-01T00:00:00Z" }); where.push("t.updated_at>=?"); args.push(new Date(q.data.updatedSince).toISOString()); }
    const total = (sqlite.prepare(`SELECT COUNT(*) n FROM tickets t WHERE ${where.join(" AND ")}`).get(...args) as { n: number }).n;
    const ids = (sqlite.prepare(`SELECT t.id FROM tickets t WHERE ${where.join(" AND ")} ORDER BY t.updated_at DESC, t.id DESC LIMIT ? OFFSET ?`).all(...args, q.data.limit, q.data.offset) as { id: number }[]).map((r) => r.id);
    const tags = tagsFor(ids);
    res.json({ total, tickets: ids.map((i) => ticketStore.get(i)).filter(Boolean).map((t) => row(t, tags.get(t!.id) ?? [])) });
  });

  // Extra detail on a single ticket: tags, custom fields and family links
  app.get("/api/v1/tickets/:id/details", key, (req, res) => {
    const t = ticketStore.get(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json({ id: t.id, tags: getTags(t.id), customFields: valuesByKey(t.id), parentId: parentOf(t.id), childIds: childIds(t.id) });
  });

  app.patch("/api/v1/tickets/:id", key, (req, res, next) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      const b = patchSchema.safeParse(req.body);
      if (!b.success) return res.status(400).json({ message: `${b.error.issues[0]?.path.join(".") || "body"}: ${b.error.issues[0]?.message}` });
      const { tags, customFields, ...patch } = b.data;
      const cf = checkFields(customFields);
      if (Object.keys(patch).length) deps.updateTicket(t.id, patch, api);
      if (tags) setTags(t.id, tags, api.name);
      saveFields(t.id, cf, api.name);
      res.json({ ...row(ticketStore.get(t.id), getTags(t.id)), customFields: valuesByKey(t.id) });
    } catch (e) { next(e); }
  });

  app.get("/api/v1/tags", key, (_req, res) => {
    res.json((sqlite.prepare("SELECT tag, COUNT(*) count FROM ticket_tags GROUP BY tag ORDER BY count DESC, tag LIMIT 300").all()));
  });

  app.get("/api/v1/custom-fields", key, (_req, res) => res.json(defs().map(({ key, label, type, options }) => ({ key, label, type, options }))));
}
