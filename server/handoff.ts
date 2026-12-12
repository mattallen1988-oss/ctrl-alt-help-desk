// On-call handoff notes. The person finishing a shift writes a short note for the next person.
// The help desk adds a frozen snapshot of the urgent work at that moment, the next person is notified,
// and acknowledging it records who read it and when.
import { hiddenIds } from "./visibility";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, getSettings, userStore, now } from "./storage";
import { audit } from "./audit";
import { pushTo } from "./push";
import { onCallNow } from "./automation";

sqlite.exec(`CREATE TABLE IF NOT EXISTS oncall_handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, team TEXT NOT NULL DEFAULT '', author_id INTEGER NOT NULL, author_name TEXT NOT NULL,
  body TEXT NOT NULL, snapshot TEXT NOT NULL DEFAULT '{}', acks TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
)`);

type Row = { id: number; team: string; author_id: number; author_name: string; body: string; snapshot: string; acks: string; created_at: string };

function snapshot(team: string, viewer: { id: number; role: string } | null = null) {
  const open = ticketStore.list({ view: "open", ...(team ? { team } : {}), hide: hiddenIds(viewer) });
  const urgent = open.filter((t) => t.priority === "critical" || t.priority === "high" || t.major).slice(0, 12);
  const w = sqlite.prepare("SELECT title, ends_at FROM maintenance_windows WHERE cancelled=0 AND starts_at<=? AND ends_at>?").all(now(), now()) as { title: string; ends_at: string }[];
  const next = sqlite.prepare("SELECT title, starts_at FROM maintenance_windows WHERE cancelled=0 AND starts_at>? AND starts_at<? ORDER BY starts_at LIMIT 3").all(now(), new Date(Date.now() + 3 * 86400000).toISOString()) as { title: string; starts_at: string }[];
  const unanswered = (sqlite.prepare("SELECT COUNT(*) n FROM oncall_pages p JOIN tickets t ON t.id=p.ticket_id WHERE p.escalated=0 AND t.status IN ('new','open','pending')").get() as { n: number }).n;
  return {
    urgent: urgent.map((t) => ({ id: t.id, subject: t.subject, priority: t.priority, status: t.status, assignee: t.assigneeName, major: !!t.major })),
    openCount: open.length,
    unassigned: open.filter((t) => !t.assigneeId).length,
    activeWindows: w.map((x) => ({ title: x.title, endsAt: x.ends_at })),
    upcomingWindows: next.map((x) => ({ title: x.title, startsAt: x.starts_at })),
    waitingPages: unanswered,
  };
}

const view = (r: Row) => ({ id: r.id, team: r.team, authorId: r.author_id, authorName: r.author_name, body: r.body, createdAt: r.created_at, snapshot: JSON.parse(r.snapshot), acks: JSON.parse(r.acks) as { userId: number; name: string; at: string }[] });

export function registerHandoff(app: Express, agent: RequestHandler) {
  const schema = z.object({ team: z.string().trim().max(60).default(""), body: z.string().trim().min(3, "Write a short note").max(4000) });

  app.get("/api/oncall/handoffs", agent, (req, res) => {
    const team = typeof req.query.team === "string" ? req.query.team : null;
    const rows = (team === null
      ? sqlite.prepare("SELECT * FROM oncall_handoffs ORDER BY id DESC LIMIT 20").all()
      : sqlite.prepare("SELECT * FROM oncall_handoffs WHERE team IN (?, '') ORDER BY id DESC LIMIT 20").all(team)) as Row[];
    res.json(rows.map(view));
  });

  app.post("/api/oncall/handoffs", agent, (req, res) => {
    const p = schema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: `${p.error.issues[0].path.join(".") || "input"}: ${p.error.issues[0].message}` });
    if (p.data.team && !getSettings().supportTeams.some((t) => t.name === p.data.team)) return res.status(400).json({ message: "team: Choose a support team or leave it for everyone" });
    const u = req.user!;
    const id = Number(sqlite.prepare("INSERT INTO oncall_handoffs(team,author_id,author_name,body,snapshot,created_at) VALUES(?,?,?,?,?,?)").run(p.data.team, u.id, u.name, p.data.body, JSON.stringify(snapshot(p.data.team, u)), now()).lastInsertRowid);
    audit(u, "oncall.handoff", p.data.team || "everyone", req.ip);
    // Tell whoever is on call now and whoever starts within a day, except the author
    const soon = new Date(Date.now() + 86400000);
    const to = new Set<number>();
    for (const at of [new Date(), soon]) for (const role of ["primary", "backup"] as const) { const x = onCallNow(p.data.team, role, at); if (x && x !== u.id) to.add(x); }
    for (const uid of Array.from(to)) pushTo(uid, { title: "On-call handoff note", body: `${u.name}: ${p.data.body.slice(0, 120)}`, url: "./#/automation", tag: `handoff-${id}` }, "handoff");
    res.status(201).json(view(sqlite.prepare("SELECT * FROM oncall_handoffs WHERE id=?").get(id) as Row));
  });

  app.post("/api/oncall/handoffs/:id/ack", agent, (req, res) => {
    const r = sqlite.prepare("SELECT * FROM oncall_handoffs WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!r) return res.status(404).json({ message: "Handoff note not found" });
    const acks = JSON.parse(r.acks) as { userId: number; name: string; at: string }[];
    if (!acks.some((a) => a.userId === req.user!.id)) acks.push({ userId: req.user!.id, name: req.user!.name, at: now() });
    sqlite.prepare("UPDATE oncall_handoffs SET acks=? WHERE id=?").run(JSON.stringify(acks), r.id);
    res.json(view({ ...r, acks: JSON.stringify(acks) }));
  });

  app.delete("/api/oncall/handoffs/:id", agent, (req, res) => {
    const r = sqlite.prepare("SELECT * FROM oncall_handoffs WHERE id=?").get(Number(req.params.id)) as Row | undefined;
    if (!r) return res.status(404).json({ message: "Handoff note not found" });
    if (r.author_id !== req.user!.id && req.user!.role !== "admin") return res.status(403).json({ message: "Only the author or an admin can delete a handoff note" });
    sqlite.prepare("DELETE FROM oncall_handoffs WHERE id=?").run(r.id);
    audit(req.user ?? null, "oncall.handoff.delete", `#${r.id}`, req.ip);
    res.json({ ok: true });
  });
}
