import { stripTags } from "./text";
// Ticket import from a CSV export (written for ITarian Service Desk, works with any help desk CSV).
// Imported tickets are written quietly: no emails, Teams cards, pages, push alerts, automation rules
// or SLA clocks. Re-running the same file skips tickets that were already imported.
import type { Express, RequestHandler } from "express";
import express from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, ticketStore, userStore, getSettings } from "./storage";
import { audit } from "./audit";

sqlite.exec(`CREATE TABLE IF NOT EXISTS import_map (source TEXT NOT NULL, ref TEXT NOT NULL, ticket_id INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY(source, ref));`);

export const FIELDS = ["ref", "subject", "description", "status", "priority", "category", "requester", "requesterEmail", "assignee", "created", "closed", "department", "phone", "notes"] as const;
export type Field = (typeof FIELDS)[number];
const MAX_ROWS = 20000;

/** RFC 4180 parser: quotes, doubled quotes, embedded newlines, BOM, comma, semicolon or tab separators. */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = [",", ";", "\t"].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const SYN: Record<Field, string[]> = {
  ref: ["ticketid", "ticketno", "ticketnumber", "ticketnum", "id", "number", "ticket", "key", "reference"],
  subject: ["subject", "title", "summary", "ticketsubject", "issuetitle"],
  description: ["description", "details", "body", "message", "issue", "problem", "problemdescription", "ticketdescription"],
  status: ["status", "state", "ticketstatus"],
  priority: ["priority", "urgency", "ticketpriority"],
  category: ["helptopic", "topic", "category", "queue", "ticketcategory", "tickettype", "type"],
  requester: ["requester", "requestername", "customer", "customername", "contact", "contactname", "reportedby", "enduser", "createdby", "user", "username", "from"],
  requesterEmail: ["requesteremail", "customeremail", "contactemail", "emailaddress", "useremail", "email", "fromemail"],
  assignee: ["assignedto", "assignee", "assignedtostaff", "assignedstaff", "agent", "staff", "technician", "owner", "assignedagent"],
  created: ["created", "createdat", "createddate", "createdon", "datecreated", "opened", "openedon", "dateopened", "creationdate", "createdtime"],
  closed: ["closed", "closedat", "closeddate", "closedon", "dateclosed", "resolved", "resolveddate", "resolvedon", "completed", "completeddate"],
  department: ["department", "dept", "division"],
  phone: ["phone", "phonenumber", "contactphone", "telephone", "mobile"],
  notes: ["resolution", "resolutionnotes", "solution", "notes", "internalnotes", "comments", "closingnotes"],
};

/** Best guess of which CSV column feeds each help desk field. Exact header names win over partial matches. */
export function detectMapping(headers: string[]): Partial<Record<Field, number>> {
  const n = headers.map(norm), out: Partial<Record<Field, number>> = {}, used = new Set<number>();
  for (const pass of ["exact", "partial"] as const) {
    for (const f of FIELDS) {
      if (out[f] !== undefined) continue;
      for (const syn of SYN[f]) {
        const i = n.findIndex((h, idx) => !used.has(idx) && h !== "" && (pass === "exact" ? h === syn : syn.length > 3 && h.includes(syn)));
        if (i >= 0) { out[f] = i; used.add(i); break; }
      }
    }
  }
  return out;
}

export function guessStatus(v: string): string {
  const s = v.toLowerCase();
  if (/clos|cancel|reject/.test(s)) return "closed";
  if (/resolv|complet|done|fixed/.test(s)) return "resolved";
  if (/pend|wait|hold|vendor|customer/.test(s)) return "pending";
  if (/^new|unassign|submitted/.test(s)) return "new";
  return "open";
}
export function guessPriority(v: string): string {
  const s = v.toLowerCase().trim();
  if (/crit|emerg|urgent|^p?1$|^5$/.test(s)) return "critical";
  if (/high|^p?2$|^4$/.test(s)) return "high";
  if (/low|minor|^p?4$|^1$/.test(s)) return "low";
  return "normal";
}
const guessCategory = (v: string) => { const cats = getSettings().categories; return cats.find((c) => c.toLowerCase() === v.trim().toLowerCase()) ?? ""; };

/** Date formats seen in help desk exports. Slash dates are month first unless a value proves day first. */
export function makeDateParser(values: string[]) {
  const dmy = values.some((v) => { const m = v.match(/^\s*(\d{1,2})[\/.-](\d{1,2})[\/.-]\d{2,4}/); return !!m && Number(m[1]) > 12; });
  return (v: string): string | null => {
    v = v.trim();
    if (!v) return null;
    const m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/);
    if (m) {
      let [, a, b, y, hh, mm, ss, ap] = m;
      const day = Number(dmy ? a : b), mon = Number(dmy ? b : a);
      let yr = Number(y); if (yr < 100) yr += 2000;
      let h = Number(hh ?? 0);
      if (ap) { h = h % 12 + (/p/i.test(ap) ? 12 : 0); }
      if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;
      const d = new Date(yr, mon - 1, day, h, Number(mm ?? 0), Number(ss ?? 0));
      return isNaN(d.getTime()) ? null : d.toISOString();
    }
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
}

type Session = { rows: string[][]; headers: string[]; at: number };
const sessions = new Map<string, Session>();
const sweep = () => { for (const [k, s] of Array.from(sessions)) if (Date.now() - s.at > 30 * 60000) sessions.delete(k); };
const cell = (r: string[], i: number | undefined) => (i === undefined || i < 0 ? "" : (r[i] ?? "").trim());
const distinct = (s: Session, col: number | undefined) => {
  const m = new Map<string, number>();
  if (col === undefined) return [];
  for (const r of s.rows) { const v = cell(r, col); if (v) m.set(v, (m.get(v) ?? 0) + 1); }
  return Array.from(m).sort((a, b) => b[1] - a[1]).slice(0, 60).map(([value, count]) => ({ value, count }));
};

const runSchema = z.object({
  id: z.string(),
  mapping: z.record(z.string(), z.number().int().min(-1).max(500)),
  statusMap: z.record(z.string(), z.enum(["new", "open", "pending", "resolved", "closed"])).default({}),
  priorityMap: z.record(z.string(), z.enum(["low", "normal", "high", "critical"])).default({}),
  categoryMap: z.record(z.string(), z.string().max(60)).default({}),
  assigneeMap: z.record(z.string(), z.number().int().nullable()).default({}),
  dryRun: z.boolean().default(true),
});

export function registerItarianImport(app: Express, admin: RequestHandler) {
  app.post("/api/import/preview", admin, express.text({ type: "*/*", limit: "30mb" }), (req, res) => {
    const text = typeof req.body === "string" ? req.body : "";
    const rows = text ? parseCsv(text) : [];
    if (rows.length < 2) return res.status(400).json({ message: "file: The file needs a header row and at least one ticket" });
    if (rows.length - 1 > MAX_ROWS) return res.status(400).json({ message: `file: Import up to ${MAX_ROWS} tickets at a time. Split the file and import it in parts.` });
    sweep();
    const headers = rows[0].map((h) => h.trim()), s: Session = { rows: rows.slice(1), headers, at: Date.now() };
    const id = crypto.randomBytes(12).toString("base64url");
    sessions.set(id, s);
    const mapping = detectMapping(headers);
    const agents = userStore.list().filter((u) => u.active);
    const norm2 = (x: string) => x.trim().toLowerCase();
    res.json({
      id, headers, total: s.rows.length, mapping, fields: FIELDS,
      sample: s.rows.slice(0, 3),
      categories: getSettings().categories,
      agents: agents.map((a) => ({ id: a.id, name: a.name })),
      values: {
        status: distinct(s, mapping.status).map((d) => ({ ...d, suggest: guessStatus(d.value) })),
        priority: distinct(s, mapping.priority).map((d) => ({ ...d, suggest: guessPriority(d.value) })),
        category: distinct(s, mapping.category).map((d) => ({ ...d, suggest: guessCategory(d.value) })),
        assignee: distinct(s, mapping.assignee).map((d) => ({ ...d, suggest: agents.find((a) => norm2(a.name) === norm2(d.value) || norm2(a.email) === norm2(d.value))?.id ?? null })),
      },
    });
  });

  // The distinct values depend on the chosen columns, so the page can ask again after a column changes.
  app.post("/api/import/values", admin, (req, res) => {
    const b = z.object({ id: z.string(), mapping: z.record(z.string(), z.number().int().min(-1).max(500)) }).safeParse(req.body);
    const s = b.success ? sessions.get(b.data.id) : undefined;
    if (!b.success || !s) return res.status(400).json({ message: "file: Upload the file again" });
    const col = (f: string) => (b.data.mapping[f] ?? -1) >= 0 ? b.data.mapping[f] : undefined;
    const agents = userStore.list().filter((u) => u.active), n = (x: string) => x.trim().toLowerCase();
    res.json({
      status: distinct(s, col("status")).map((d) => ({ ...d, suggest: guessStatus(d.value) })),
      priority: distinct(s, col("priority")).map((d) => ({ ...d, suggest: guessPriority(d.value) })),
      category: distinct(s, col("category")).map((d) => ({ ...d, suggest: guessCategory(d.value) })),
      assignee: distinct(s, col("assignee")).map((d) => ({ ...d, suggest: agents.find((a) => n(a.name) === n(d.value) || n(a.email) === n(d.value))?.id ?? null })),
    });
  });

  app.post("/api/import/run", admin, (req, res) => {
    const b = runSchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: `${b.error.issues[0]?.path.join(".") || "input"}: ${b.error.issues[0]?.message}` });
    const s = sessions.get(b.data.id);
    if (!s) return res.status(400).json({ message: "file: This upload expired. Choose the file again." });
    const { mapping, statusMap, priorityMap, categoryMap, assigneeMap, dryRun } = b.data;
    const col = (f: Field) => (mapping[f] ?? -1) >= 0 ? mapping[f] : undefined;
    if (col("subject") === undefined) return res.status(400).json({ message: "subject: Choose the column that holds the ticket subject" });
    const parseDate = makeDateParser(s.rows.map((r) => cell(r, col("created"))).concat(s.rows.map((r) => cell(r, col("closed")))));
    const cats = getSettings().categories, other = cats[cats.length - 1];
    const agents = userStore.list().filter((u) => u.active), n = (x: string) => x.trim().toLowerCase();
    const emailOf = (v: string) => v.match(/[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/)?.[0] ?? "";
    const result = { total: s.rows.length, imported: 0, skippedExisting: 0, skippedInvalid: 0, unmatchedAssignees: 0, firstIds: [] as number[], errors: [] as string[], dryRun };
    const have = sqlite.prepare("SELECT ticket_id FROM import_map WHERE source='itarian' AND ref=?");
    const mark = sqlite.prepare("INSERT INTO import_map(source,ref,ticket_id,created) VALUES('itarian',?,?,?)");
    const addComment = sqlite.prepare("INSERT INTO comments(ticket_id,kind,author_id,author_name,body,created_at,minutes) VALUES(?,?,?,?,?,?,0)");
    const seen = new Set<string>();
    const doRow = (r: string[], line: number) => {
      const subject = cell(r, col("subject")).replace(/\s+/g, " ").slice(0, 200);
      if (!subject) { result.skippedInvalid++; if (result.errors.length < 20) result.errors.push(`Row ${line}: no subject, skipped`); return; }
      const created = parseDate(cell(r, col("created"))) ?? new Date().toISOString();
      const rawStatus = cell(r, col("status"));
      let status = statusMap[rawStatus] ?? (rawStatus ? guessStatus(rawStatus) : cell(r, col("closed")) ? "closed" : "open");
      const requesterRaw = cell(r, col("requester"));
      const email = (emailOf(cell(r, col("requesterEmail"))) || emailOf(requesterRaw)).toLowerCase();
      const name = stripTags(requesterRaw).replace(emailOf(requesterRaw), "").replace(/[()"]/g, "").trim() || (email ? email.split("@")[0] : "");
      const ref = cell(r, col("ref")) || "h:" + crypto.createHash("sha1").update([created, subject, email].join("|")).digest("hex").slice(0, 16);
      if (seen.has(ref) || have.get(ref)) { result.skippedExisting++; return; }
      seen.add(ref);
      const rawCat = cell(r, col("category")), rawPri = cell(r, col("priority")), rawAsg = cell(r, col("assignee"));
      const category = (rawCat && (categoryMap[rawCat] || guessCategory(rawCat))) || other;
      const priority = priorityMap[rawPri] ?? (rawPri ? guessPriority(rawPri) : "normal");
      let assigneeId: number | null = null;
      if (rawAsg) {
        assigneeId = rawAsg in assigneeMap ? assigneeMap[rawAsg] : agents.find((a) => n(a.name) === n(rawAsg) || n(a.email) === n(rawAsg))?.id ?? null;
        if (!assigneeId) result.unmatchedAssignees++;
      }
      const closedAt = parseDate(cell(r, col("closed")));
      const done = status === "resolved" || status === "closed";
      const resolvedAt = done ? closedAt ?? created : null;
      const origin = `Imported from ITarian ticket ${cell(r, col("ref")) || "(no number)"}`;
      const extra = [rawAsg && !assigneeId ? `Originally assigned to: ${rawAsg}` : "", rawCat && category === other && !guessCategory(rawCat) ? `Original help topic: ${rawCat}` : ""].filter(Boolean);
      const description = [origin, ...extra, "", cell(r, col("description"))].join("\n").trim().slice(0, 20000);
      if (dryRun) { result.imported++; return; }
      const t = ticketStore.create({
        subject, description, status, priority, category, type: "incident", requesterName: name, requesterEmail: email,
        phone: cell(r, col("phone")).slice(0, 60), department: cell(r, col("department")).slice(0, 120), workShift: "", team: "",
        assigneeId, source: "import", createdAt: created, resolvedAt, firstResponseDue: null, resolutionDue: null, slaWarned: true, slaBreachNotified: true,
      } as Parameters<typeof ticketStore.create>[0]);
      sqlite.prepare("UPDATE tickets SET updated_at=? WHERE id=?").run(resolvedAt ?? created, t.id);
      addComment.run(t.id, "system", req.user?.id ?? null, req.user?.name ?? "Import", `${origin} on ${new Date().toLocaleDateString()}`, created);
      const notes = cell(r, col("notes"));
      if (notes) addComment.run(t.id, "note", null, "ITarian import", notes.slice(0, 20000), resolvedAt ?? created);
      mark.run(ref, t.id, new Date().toISOString());
      result.imported++;
      if (result.firstIds.length < 5) result.firstIds.push(t.id);
    };
    try {
      sqlite.transaction(() => s.rows.forEach((r, i) => doRow(r, i + 2)))();
    } catch (e) {
      return res.status(500).json({ message: `Import stopped and nothing was saved: ${(e as Error).message}` });
    }
    if (!dryRun) { audit(req.user ?? null, "tickets.import", `${result.imported} tickets imported, ${result.skippedExisting} already present`, req.ip ?? ""); sessions.delete(b.data.id); }
    res.json(result);
  });
}
