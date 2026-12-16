// SLA policies: different response and resolution targets for different kinds of tickets, for example faster
// targets for public safety. Policies are checked from top to bottom and the first one that matches wins.
// A policy matches on category, team, department (the customer group) and ticket type. A blank match means any.
// A ticket that matches no policy uses the main targets in Settings, SLA and hours.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now } from "./storage";

const PRIOS = ["critical", "high", "normal", "low"] as const;
const MAX_POLICIES = 20;
export type Target = { response: number; resolve: number };
export type PolicyCtx = { category?: string | null; team?: string | null; department?: string | null; type?: string | null };
export type Policy = { id: number; name: string; position: number; category: string; team: string; department: string; type: string; always247: boolean; targets: Record<(typeof PRIOS)[number], Target>; active: boolean };

// Created on first use: storage imports sla, which imports this file, so the database is not ready at import time
let ready = false;
export function ensureSlaTables() {
  if (ready) return; ready = true;
  sqlite.exec(`
CREATE TABLE IF NOT EXISTS sla_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT '', team TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT '',
  always247 INTEGER NOT NULL DEFAULT 0, targets TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_sla_policy (ticket_id INTEGER PRIMARY KEY, policy_id INTEGER, name TEXT NOT NULL);
`);
}

const toPolicy = (r: any): Policy => ({ id: r.id, name: r.name, position: r.position, category: r.category, team: r.team, department: r.department, type: r.type, always247: !!r.always247, targets: JSON.parse(r.targets), active: !!r.active });
export const listPolicies = (): Policy[] => (ensureSlaTables(), sqlite.prepare("SELECT * FROM sla_policies ORDER BY position, id").all() as any[]).map(toPolicy);
const same = (rule: string, value: string | null | undefined) => !rule || rule.toLowerCase() === String(value ?? "").trim().toLowerCase();

/** The first active policy whose conditions all match, or undefined to use the main targets. */
export function policyFor(ctx: PolicyCtx | undefined): Policy | undefined {
  if (!ctx) return undefined;
  return listPolicies().find((p) => p.active && same(p.category, ctx.category) && same(p.team, ctx.team) && same(p.department, ctx.department) && same(p.type, ctx.type));
}

/** Remember which policy a ticket was given, so the ticket page can say so. */
export function recordPolicy(ticketId: number, p: Policy | undefined) {
  ensureSlaTables();
  sqlite.prepare("INSERT INTO ticket_sla_policy(ticket_id,policy_id,name) VALUES(?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET policy_id=excluded.policy_id, name=excluded.name").run(ticketId, p?.id ?? null, p?.name ?? "");
}

const target = z.object({ response: z.number().min(0).max(8760), resolve: z.number().min(0).max(8760) });
const input = z.object({
  name: z.string().trim().min(1, "Give the policy a name").max(60),
  category: z.string().trim().max(60).default(""),
  team: z.string().trim().max(60).default(""),
  department: z.string().trim().max(120).default(""),
  type: z.enum(["", "incident", "request"]).default(""),
  always247: z.boolean().default(false),
  active: z.boolean().default(true),
  targets: z.object({ critical: target, high: target, normal: target, low: target }),
});

// audit is passed in because importing it here would create an import loop with storage
export function registerSlaPolicies(app: Express, agent: RequestHandler, admin: RequestHandler, audit: (user: any, action: string, detail: string, ip?: string) => void) {
  ensureSlaTables();
  app.get("/api/settings/sla-policies", agent, (_req, res) => res.json({ policies: listPolicies(), max: MAX_POLICIES }));

  app.post("/api/settings/sla-policies", admin, (req, res) => {
    const b = input.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the policy." });
    if ((sqlite.prepare("SELECT COUNT(*) n FROM sla_policies").get() as { n: number }).n >= MAX_POLICIES) return res.status(409).json({ message: `You can have up to ${MAX_POLICIES} policies.` });
    const pos = ((sqlite.prepare("SELECT MAX(position) m FROM sla_policies").get() as { m: number | null }).m ?? 0) + 1;
    const d = b.data;
    const id = sqlite.prepare("INSERT INTO sla_policies(name,position,category,team,department,type,always247,targets,active,created) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(d.name, pos, d.category, d.team, d.department, d.type, d.always247 ? 1 : 0, JSON.stringify(d.targets), d.active ? 1 : 0, now()).lastInsertRowid;
    audit(req.user, "sla-policy.create", d.name, req.ip);
    res.status(201).json(listPolicies().find((p) => p.id === Number(id)));
  });

  app.put("/api/settings/sla-policies/:id", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM sla_policies WHERE id=?").get(Number(req.params.id)) as any;
    if (!cur) return res.status(404).json({ message: "Policy not found" });
    const b = input.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the policy." });
    const d = b.data;
    sqlite.prepare("UPDATE sla_policies SET name=?,category=?,team=?,department=?,type=?,always247=?,targets=?,active=? WHERE id=?")
      .run(d.name, d.category, d.team, d.department, d.type, d.always247 ? 1 : 0, JSON.stringify(d.targets), d.active ? 1 : 0, cur.id);
    audit(req.user, "sla-policy.update", d.name, req.ip);
    res.json(listPolicies().find((p) => p.id === cur.id));
  });

  // Move a policy up or down. Order matters because the first match wins.
  app.post("/api/settings/sla-policies/:id/move", admin, (req, res) => {
    const dir = req.body?.direction === "up" ? -1 : req.body?.direction === "down" ? 1 : 0;
    const all = listPolicies(); const i = all.findIndex((p) => p.id === Number(req.params.id));
    if (i < 0 || !dir) return res.status(400).json({ message: "Choose up or down" });
    const j = i + dir;
    if (j >= 0 && j < all.length) { [all[i], all[j]] = [all[j], all[i]]; all.forEach((p, k) => sqlite.prepare("UPDATE sla_policies SET position=? WHERE id=?").run(k + 1, p.id)); }
    audit(req.user, "sla-policy.move", all[Math.max(0, Math.min(all.length - 1, j))]?.name ?? "", req.ip);
    res.json({ policies: listPolicies() });
  });

  app.delete("/api/settings/sla-policies/:id", admin, (req, res) => {
    const cur = sqlite.prepare("SELECT * FROM sla_policies WHERE id=?").get(Number(req.params.id)) as any;
    if (!cur) return res.status(404).json({ message: "Policy not found" });
    sqlite.prepare("DELETE FROM sla_policies WHERE id=?").run(cur.id);
    audit(req.user, "sla-policy.delete", cur.name, req.ip);
    res.json({ ok: true });
  });

  // Which policy would a ticket with these details get
  app.get("/api/settings/sla-policies/match", agent, (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const p = policyFor({ category: q.category, team: q.team, department: q.department, type: q.type });
    res.json({ policy: p ? { id: p.id, name: p.name } : null });
  });

  app.get("/api/tickets/:id/sla-policy", agent, (req, res) => {
    const r = sqlite.prepare("SELECT name FROM ticket_sla_policy WHERE ticket_id=?").get(Number(req.params.id)) as { name: string } | undefined;
    res.json({ name: r?.name || null });
  });
}
