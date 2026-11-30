// Audit log: who did what and when (sign-ins, settings, users, merges, approvals, files, MFA).
import type { Express, RequestHandler } from "express";
import { sqlite, now } from "./storage";

sqlite.exec(`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, created TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_created ON audit_log(created);`);

type Who = { id: number | null; name: string } | null | undefined;

export function audit(who: Who, action: string, detail = "", ip = "") {
  try {
    sqlite
      .prepare("INSERT INTO audit_log(created,actor_id,actor_name,action,detail,ip) VALUES(?,?,?,?,?,?)")
      .run(now(), who?.id ?? null, who?.name ?? "System", action, detail.slice(0, 2000), ip.slice(0, 80));
  } catch (e) {
    console.warn("[audit]", (e as Error).message);
  }
}

type Row = { id: number; created: string; actor_id: number | null; actor_name: string; action: string; detail: string; ip: string };

function query(q: Record<string, unknown>, limit: number): Row[] {
  const where: string[] = [];
  const args: unknown[] = [];
  const text = String(q.q ?? "").trim();
  if (text) {
    where.push("(actor_name LIKE ? OR action LIKE ? OR detail LIKE ?)");
    args.push(`%${text}%`, `%${text}%`, `%${text}%`);
  }
  const days = Number(q.days) || 0;
  if (days > 0) {
    where.push("created >= ?");
    args.push(new Date(Date.now() - days * 864e5).toISOString());
  }
  return sqlite
    .prepare(`SELECT * FROM audit_log ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`)
    .all(...args, limit) as Row[];
}

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  // Stop spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export function registerAudit(app: Express, admin: RequestHandler) {
  app.get("/api/audit", admin, (req, res) => {
    res.json(query(req.query as Record<string, unknown>, 500).map((r) => ({ id: r.id, createdAt: r.created, actorName: r.actor_name, action: r.action, detail: r.detail, ip: r.ip })));
  });
  app.get("/api/audit.csv", admin, (req, res) => {
    const rows = query(req.query as Record<string, unknown>, 100000);
    const lines = [["Time (UTC)", "Who", "Action", "Detail", "IP address"].map(csvCell).join(",")];
    for (const r of rows) lines.push([r.created, r.actor_name, r.action, r.detail, r.ip].map(csvCell).join(","));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send("\ufeff" + lines.join("\r\n"));
  });
}
