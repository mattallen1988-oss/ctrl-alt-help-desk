// Approvers: the people allowed to approve purchases and permission requests.
// While the list is empty, any other active agent can be chosen (the original behaviour). Once someone is added,
// only listed people can be chosen, each for purchases, permissions or both, with an optional purchase limit.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, now, userStore } from "./storage";
import { audit } from "./audit";

sqlite.exec(`CREATE TABLE IF NOT EXISTS approvers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'both',
  max_cents INTEGER,
  created TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS approvers_user ON approvers(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS approvers_email ON approvers(lower(email)) WHERE email<>'';`);

type A = { id: number; user_id: number | null; email: string; name: string; scope: string; max_cents: number | null };
const rows = () => sqlite.prepare("SELECT * FROM approvers ORDER BY name COLLATE NOCASE").all() as A[];
const view = (a: A) => ({ id: a.id, userId: a.user_id, email: a.email, name: a.name, scope: a.scope, maxCents: a.max_cents });
const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Returns a plain message when the chosen approver is not allowed for this request, or null when it is fine. */
export function approverProblem(kind: "purchase" | "permission", cents: number, pick: { userId?: number | null; email?: string | null }): string | null {
  const list = rows();
  if (!list.length) return null;
  const email = (pick.email ?? "").toLowerCase();
  const a = list.find((x) => (pick.userId && x.user_id === pick.userId) || (email && x.email.toLowerCase() === email));
  if (!a) return "That person is not on the approvers list. Choose one of the listed approvers.";
  if (a.scope !== "both" && a.scope !== kind) return `${a.name} can only approve ${a.scope === "purchase" ? "purchases" : "permission requests"}.`;
  if (kind === "purchase" && a.max_cents !== null && cents > a.max_cents) return `${a.name} can approve purchases up to ${usd(a.max_cents)}. Choose someone with a higher limit.`;
  return null;
}

const body = z.object({
  userId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().max(120).default(""),
  email: z.union([z.string().trim().toLowerCase().email().max(200), z.literal("")]).default(""),
  scope: z.enum(["both", "purchase", "permission"]).default("both"),
  maxDollars: z.number().positive().max(1_000_000_000).nullable().optional(),
});

export function registerApprovers(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/approvers", agent, (_req, res) => {
    const list = rows();
    res.json({ restricted: list.length > 0, approvers: list.map(view) });
  });
  app.post("/api/approvers", admin, (req, res) => {
    const b = body.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details" });
    const d = b.data;
    let name = d.name, email = d.email, userId: number | null = null;
    if (d.userId) {
      const u = userStore.get(d.userId);
      if (!u || !u.active) return res.status(400).json({ message: "Choose an active agent" });
      userId = u.id; name = u.name; email = "";
    } else {
      if (!email) return res.status(400).json({ message: "Enter an email address for someone without a login" });
      if (!name) name = email;
    }
    if (userId ? sqlite.prepare("SELECT 1 FROM approvers WHERE user_id=?").get(userId) : sqlite.prepare("SELECT 1 FROM approvers WHERE lower(email)=?").get(email)) return res.status(409).json({ message: "That person is already an approver" });
    const max = d.maxDollars ? Math.round(d.maxDollars * 100) : null;
    const r = sqlite.prepare("INSERT INTO approvers(user_id,email,name,scope,max_cents,created) VALUES(?,?,?,?,?,?) RETURNING *").get(userId, email, name, d.scope, max, now()) as A;
    audit(req.user, "approver.add", `${name} (${d.scope}${max ? `, up to ${usd(max)}` : ""})`, req.ip);
    res.status(201).json(view(r));
  });
  app.patch("/api/approvers/:id", admin, (req, res) => {
    const b = z.object({ scope: z.enum(["both", "purchase", "permission"]), maxDollars: z.number().positive().max(1_000_000_000).nullable().optional() }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Check the details" });
    const r = sqlite.prepare("UPDATE approvers SET scope=?, max_cents=? WHERE id=? RETURNING *").get(b.data.scope, b.data.maxDollars ? Math.round(b.data.maxDollars * 100) : null, Number(req.params.id)) as A | undefined;
    if (!r) return res.status(404).json({ message: "Approver not found" });
    audit(req.user, "approver.edit", `${r.name} (${r.scope})`, req.ip);
    res.json(view(r));
  });
  app.delete("/api/approvers/:id", admin, (req, res) => {
    const r = sqlite.prepare("DELETE FROM approvers WHERE id=? RETURNING name").get(Number(req.params.id)) as { name: string } | undefined;
    if (!r) return res.status(404).json({ message: "Approver not found" });
    audit(req.user, "approver.remove", r.name, req.ip);
    res.json({ ok: true });
  });
}
