// Related and duplicate ticket detection. Read only: it never merges anything by itself.
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { sqlite } from "./storage";
import { terms } from "./workspace-features";

type Row = { id: number; subject: string; status: string; requester_name: string; requester_email: string; asset_tag: string | null; created_at: string };
export type Related = { id: number; subject: string; status: string; requesterName: string; createdAt: string; reasons: string[]; score: number };

const DAY = 86400000;
// Words that appear in most tickets say nothing about whether two tickets match.
const GENERIC = new Set(["will", "not", "cannot", "cant", "unable", "issue", "problem", "problems", "working", "work", "works", "help", "need", "needs", "please", "error", "broken", "fail", "fails", "failed", "again", "new", "get", "getting", "after", "from", "with", "have", "has", "since", "still", "keeps", "wont"]);
const topic = (s: string) => terms(s).filter((w) => !GENERIC.has(w));
const iso = (ms: number) => new Date(ms).toISOString();

/** Tickets that look like the one being typed or viewed: similar words, same asset, same requester. */
export function findRelated(q: { subject: string; email?: string; asset?: string | null; excludeId?: number; hide?: number[] }): { related: Related[]; surge: number } {
  const words = topic(q.subject.slice(0, 200));
  const email = (q.email ?? "").trim().toLowerCase();
  const asset = (q.asset ?? "").trim().toLowerCase();
  const rows = sqlite.prepare(
    `SELECT id, subject, status, requester_name, requester_email, asset_tag, created_at FROM tickets
     WHERE merged_into IS NULL AND id != @ex AND created_at >= @since
       AND id NOT IN (SELECT child_id FROM ticket_parents WHERE parent_id = @ex UNION SELECT parent_id FROM ticket_parents WHERE child_id = @ex)
       AND (status IN ('new','open','pending') OR COALESCE(resolved_at, created_at) >= @recent)
     ORDER BY id DESC LIMIT 400`,
  ).all({ ex: q.excludeId ?? -1, since: iso(Date.now() - 30 * DAY), recent: iso(Date.now() - 7 * DAY) }) as Row[];

  const hid = new Set(q.hide ?? []);
  const out: Related[] = [];
  let surge = 0;
  const hourAgo = Date.now() - 2 * 3600000;
  for (const r of rows) {
    if (hid.has(r.id)) continue;
    const theirs = topic(r.subject);
    const shared = words.filter((w) => theirs.includes(w)).length;
    const union = new Set(words.concat(theirs)).size || 1;
    const jaccard = shared / union;
    const reasons: string[] = [];
    let score = 0;
    if (shared >= 2 || (shared >= 1 && jaccard >= 0.5)) { score += Math.round(jaccard * 60) + shared * 5; reasons.push("Similar subject"); }
    const open = ["new", "open", "pending"].includes(r.status);
    if (asset && (r.asset_tag ?? "").toLowerCase() === asset) { score += 30; reasons.push("Same asset"); }
    if (email && r.requester_email === email && open) { score += reasons.length ? 20 : 10; reasons.push("Same requester, still open"); }
    if (!reasons.length || (reasons.length === 1 && reasons[0].startsWith("Same requester") && score < 10)) continue;
    if (open && shared >= 2 && Date.parse(r.created_at) >= hourAgo && (!email || r.requester_email !== email)) surge++;
    out.push({ id: r.id, subject: r.subject, status: r.status, requesterName: r.requester_name, createdAt: r.created_at, reasons, score });
  }
  out.sort((a, b) => b.score - a.score || b.id - a.id);
  // The ticket itself counts toward a surge, so two others from different people is already three reports.
  return { related: out.slice(0, 5), surge: surge >= 2 ? surge + 1 : 0 };
}

export function registerRelated(app: Express, agent: RequestHandler) {
  app.get("/api/related", agent, (req, res) => {
    const subject = String(req.query.subject ?? "");
    if (topic(subject).length < 1) return res.json({ related: [], surge: 0 });
    res.json(findRelated({ subject, email: String(req.query.email ?? ""), asset: String(req.query.asset ?? ""), hide: hiddenIds(req.user) }));
  });
  app.get("/api/related/:id", agent, (req, res) => {
    const t = sqlite.prepare("SELECT id, subject, requester_email, asset_tag FROM tickets WHERE id=?").get(Number(req.params.id)) as { id: number; subject: string; requester_email: string; asset_tag: string | null } | undefined;
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(findRelated({ subject: t.subject, email: t.requester_email, asset: t.asset_tag, excludeId: t.id, hide: hiddenIds(req.user) }));
  });
}
