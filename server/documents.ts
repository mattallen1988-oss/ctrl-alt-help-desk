// Structured documents: an administrator defines a document type with fields (a network configuration, a vendor
// record, a server), then staff fill in documents of that type. Every change keeps the earlier version.
import type { Express, RequestHandler } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { sqlite, now } from "./storage";
import { audit } from "./audit";
import { lastRun, markRun } from "./jobs";
import { saveVersion, listVersions, readVersion, dropVersions } from "./versions";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS doc_types (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', fields TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type_id INTEGER NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', service_id INTEGER,
  created_by TEXT NOT NULL, created TEXT NOT NULL, updated_by TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(type_id);
`);

export const FIELD_KINDS = ["text", "longtext", "date", "number", "choice", "yesno", "link"] as const;
type Kind = (typeof FIELD_KINDS)[number];
type Field = { id: string; label: string; kind: Kind; options: string[]; required: boolean };
type TypeRow = { id: number; name: string; description: string; fields: string; created: string };
type DocRow = { id: number; type_id: number; title: string; data: string; service_id: number | null; created_by: string; created: string; updated_by: string; updated: string };

const fieldSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{2,12}$/).optional(),
  label: z.string().trim().min(1, "Every field needs a label").max(60),
  kind: z.enum(FIELD_KINDS),
  options: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  required: z.boolean().default(false),
});
const typeSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(60),
  description: z.string().trim().max(300).default(""),
  fields: z.array(fieldSchema).max(30, "Use 30 fields or fewer").default([]),
});

/** Gives new fields a stable id so renaming a label never loses saved answers. */
function normaliseFields(input: z.infer<typeof fieldSchema>[]): Field[] | string {
  const seen = new Set<string>(), labels = new Set<string>(), out: Field[] = [];
  for (const f of input) {
    if (labels.has(f.label.toLowerCase())) return `Two fields are both called "${f.label}"`;
    labels.add(f.label.toLowerCase());
    if (f.kind === "choice" && f.options.length < 2) return `"${f.label}" needs at least two choices`;
    let id = f.id;
    while (!id || seen.has(id)) id = "f" + crypto.randomBytes(3).toString("hex");
    seen.add(id);
    out.push({ id, label: f.label, kind: f.kind, options: f.kind === "choice" ? Array.from(new Set(f.options)) : [], required: f.required });
  }
  return out;
}

const typeOf = (id: number) => sqlite.prepare("SELECT * FROM doc_types WHERE id=?").get(id) as TypeRow | undefined;
const fieldsOf = (t: TypeRow) => JSON.parse(t.fields) as Field[];

/** Checks the answers against the type. Returns the cleaned answers, or a sentence saying what is wrong. */
export function checkData(fields: Field[], raw: unknown): Record<string, string | number | boolean> | string {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, string | number | boolean> = {};
  for (const f of fields) {
    let v = data[f.id];
    if (v === undefined || v === null || v === "") {
      if (f.required && f.kind !== "yesno") return `${f.label}: This is required`;
      if (f.kind === "yesno") out[f.id] = false;
      continue;
    }
    switch (f.kind) {
      case "text": if (typeof v !== "string" || v.length > 300) return `${f.label}: Use 300 characters or fewer`; out[f.id] = v.trim(); break;
      case "longtext": if (typeof v !== "string" || v.length > 6000) return `${f.label}: Use 6000 characters or fewer`; out[f.id] = v.trim(); break;
      case "date": if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) return `${f.label}: Use a date such as 2027-03-31`; out[f.id] = v; break;
      case "number": { const n = typeof v === "number" ? v : Number(v); if (!Number.isFinite(n) || Math.abs(n) > 1e12) return `${f.label}: Enter a number`; out[f.id] = n; break; }
      case "choice": if (typeof v !== "string" || !f.options.includes(v)) return `${f.label}: Choose one of the listed options`; out[f.id] = v; break;
      case "yesno": out[f.id] = v === true || v === "true"; break;
      case "link": if (typeof v !== "string" || v.length > 500 || !/^https?:\/\/\S+$/i.test(v)) return `${f.label}: Use a web address that starts with http:// or https://`; out[f.id] = v; break;
    }
  }
  return out;
}
const empty = (v: unknown) => v === undefined || v === "" || v === false;

const STARTERS: { name: string; description: string; fields: [string, Kind, string[]?, boolean?][] }[] = [
  { name: "Network configuration", description: "A switch, router, firewall or wireless controller and how it is set up.", fields: [["Device role", "choice", ["Core switch", "Access switch", "Router", "Firewall", "Wireless controller", "Other"], true], ["Management IP address", "text"], ["Location", "text"], ["VLANs and subnets", "longtext"], ["Firmware version", "text"], ["Where the config backup is kept", "text"], ["Last reviewed", "date"], ["Notes", "longtext"]] },
  { name: "Vendor record", description: "Who to call, what is under contract and how to escalate.", fields: [["Account number", "text"], ["Support phone", "text"], ["Support email", "text"], ["Account rep", "text"], ["Rep phone or email", "text"], ["Contract end date", "date"], ["Support portal", "link"], ["Escalation steps", "longtext"]] },
  { name: "Server", description: "A physical or virtual server, what it does and how it is protected.", fields: [["Purpose", "text", undefined, true], ["Operating system", "text"], ["IP address", "text"], ["Owner", "text"], ["Backed up", "yesno"], ["Backup location", "text"], ["Maintenance window", "text"], ["Notes", "longtext"]] },
  { name: "Procedure", description: "Steps to do or fix something, so anyone on the team can follow them. Do not store passwords.", fields: [["Purpose", "text", undefined, true], ["Steps", "longtext", undefined, true], ["Who to call if it fails", "text"], ["Last tested", "date"]] },
];

export function registerDocuments(app: Express, agent: RequestHandler, admin: RequestHandler) {
  // Starter types, once. Deleting them later is respected.
  if (!lastRun("doc-types-seeded")) {
    if (!(sqlite.prepare("SELECT COUNT(*) n FROM doc_types").get() as { n: number }).n) {
      for (const t of STARTERS) {
        const f = normaliseFields(t.fields.map(([label, kind, options, required]) => ({ label, kind, options: options ?? [], required: !!required }))) as Field[];
        sqlite.prepare("INSERT INTO doc_types(name,description,fields,created) VALUES(?,?,?,?)").run(t.name, t.description, JSON.stringify(f), now());
      }
    }
    markRun("doc-types-seeded");
  }

  const count = (id: number) => (sqlite.prepare("SELECT COUNT(*) n FROM documents WHERE type_id=?").get(id) as { n: number }).n;
  const typeView = (t: TypeRow) => ({ id: t.id, name: t.name, description: t.description, fields: fieldsOf(t), documents: count(t.id) });
  const bad = (res: any, m: string) => res.status(400).json({ message: m });

  // ---- Document types (administrators)
  app.get("/api/doc-types", agent, (_req, res) => res.json((sqlite.prepare("SELECT * FROM doc_types ORDER BY name").all() as TypeRow[]).map(typeView)));
  const writeType = (id: number | null): RequestHandler => (req, res) => {
    const p = typeSchema.safeParse(req.body);
    if (!p.success) return bad(res, `${p.error.issues[0].path.join(".") || "name"}: ${p.error.issues[0].message}`);
    const fields = normaliseFields(p.data.fields);
    if (typeof fields === "string") return bad(res, `fields: ${fields}`);
    if (id !== null && !typeOf(id)) return res.status(404).json({ message: "Document type not found" });
    if (sqlite.prepare("SELECT 1 FROM doc_types WHERE name=? AND id<>?").get(p.data.name, id ?? 0)) return res.status(409).json({ message: "A document type with that name already exists." });
    let rid = id;
    if (id === null) rid = Number(sqlite.prepare("INSERT INTO doc_types(name,description,fields,created) VALUES(?,?,?,?)").run(p.data.name, p.data.description, JSON.stringify(fields), now()).lastInsertRowid);
    else sqlite.prepare("UPDATE doc_types SET name=?,description=?,fields=? WHERE id=?").run(p.data.name, p.data.description, JSON.stringify(fields), id);
    audit(req.user, id === null ? "doctype.add" : "doctype.edit", p.data.name, req.ip);
    res.status(id === null ? 201 : 200).json(typeView(typeOf(rid!)!));
  };
  app.post("/api/doc-types", admin, writeType(null));
  app.put("/api/doc-types/:id", admin, (req, res, next) => writeType(Number(req.params.id))(req, res, next));
  app.delete("/api/doc-types/:id", admin, (req, res) => {
    const t = typeOf(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Document type not found" });
    if (count(t.id)) return res.status(409).json({ message: `${count(t.id)} document(s) use this type. Delete or move them first.` });
    sqlite.prepare("DELETE FROM doc_types WHERE id=?").run(t.id);
    audit(req.user, "doctype.remove", t.name, req.ip);
    res.json({ ok: true });
  });

  // ---- Documents
  const svcName = (id: number | null) => (id ? (sqlite.prepare("SELECT name FROM tech_services WHERE id=?").get(id) as { name: string } | undefined)?.name ?? "" : "");
  const docView = (d: DocRow, full = false) => {
    const t = typeOf(d.type_id), fields = t ? fieldsOf(t) : [], data = JSON.parse(d.data) as Record<string, unknown>;
    const base = { id: d.id, typeId: d.type_id, typeName: t?.name ?? "", title: d.title, serviceId: svcName(d.service_id) ? d.service_id : null, serviceName: svcName(d.service_id), updated: d.updated, updatedBy: d.updated_by };
    if (!full) return { ...base, summary: fields.filter((f) => !empty(data[f.id]) && f.kind !== "longtext").slice(0, 3).map((f) => `${f.label}: ${f.kind === "yesno" ? (data[f.id] ? "Yes" : "No") : data[f.id]}`).join(" · ") };
    return { ...base, created: d.created, createdBy: d.created_by, data, fields };
  };
  const getDoc = (id: number) => sqlite.prepare("SELECT * FROM documents WHERE id=?").get(id) as DocRow | undefined;
  const input = z.object({ typeId: z.number().int().positive().optional(), title: z.string().trim().min(2, "Enter a title").max(120), data: z.record(z.string(), z.unknown()).default({}), serviceId: z.number().int().positive().nullable().default(null) });

  app.get("/api/documents", agent, (req, res) => {
    const type = Number(req.query.type) || 0, svc = Number(req.query.service) || 0;
    const words = String(req.query.q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    let rows = sqlite.prepare("SELECT * FROM documents ORDER BY updated DESC").all() as DocRow[];
    if (type) rows = rows.filter((d) => d.type_id === type);
    if (svc) rows = rows.filter((d) => d.service_id === svc);
    if (words.length) rows = rows.filter((d) => { const hay = `${d.title} ${Object.values(JSON.parse(d.data)).join(" ")}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
    res.json(rows.slice(0, 300).map((d) => docView(d)));
  });
  app.get("/api/documents/:id", agent, (req, res) => {
    const d = getDoc(Number(req.params.id));
    d ? res.json(docView(d, true)) : res.status(404).json({ message: "Document not found" });
  });
  const serviceOk = (id: number | null) => id === null || !!sqlite.prepare("SELECT 1 FROM tech_services WHERE id=?").get(id);
  app.post("/api/documents", agent, (req, res) => {
    const p = input.safeParse(req.body);
    if (!p.success) return bad(res, `${p.error.issues[0].path.join(".") || "title"}: ${p.error.issues[0].message}`);
    const t = p.data.typeId ? typeOf(p.data.typeId) : undefined;
    if (!t) return bad(res, "typeId: Choose a document type");
    if (!serviceOk(p.data.serviceId)) return bad(res, "serviceId: Choose a service from the list");
    const data = checkData(fieldsOf(t), p.data.data);
    if (typeof data === "string") return bad(res, data);
    const id = Number(sqlite.prepare("INSERT INTO documents(type_id,title,data,service_id,created_by,created,updated_by,updated) VALUES(?,?,?,?,?,?,?,?)").run(t.id, p.data.title, JSON.stringify(data), p.data.serviceId, req.user!.name, now(), req.user!.name, now()).lastInsertRowid);
    audit(req.user, "document.add", `${t.name}: ${p.data.title}`, req.ip);
    res.status(201).json(docView(getDoc(id)!, true));
  });
  const snapshotOf = (d: DocRow) => ({ title: d.title, data: JSON.parse(d.data), serviceId: d.service_id });
  app.put("/api/documents/:id", agent, (req, res) => {
    const d = getDoc(Number(req.params.id));
    if (!d) return res.status(404).json({ message: "Document not found" });
    const p = input.safeParse(req.body);
    if (!p.success) return bad(res, `${p.error.issues[0].path.join(".") || "title"}: ${p.error.issues[0].message}`);
    const t = typeOf(d.type_id)!;
    if (!serviceOk(p.data.serviceId)) return bad(res, "serviceId: Choose a service from the list");
    const data = checkData(fieldsOf(t), p.data.data);
    if (typeof data === "string") return bad(res, data);
    saveVersion("doc", d.id, d.title, snapshotOf(d), req.user!.name);
    sqlite.prepare("UPDATE documents SET title=?,data=?,service_id=?,updated_by=?,updated=? WHERE id=?").run(p.data.title, JSON.stringify(data), p.data.serviceId, req.user!.name, now(), d.id);
    audit(req.user, "document.edit", `${t.name}: ${p.data.title}`, req.ip);
    res.json(docView(getDoc(d.id)!, true));
  });
  app.delete("/api/documents/:id", admin, (req, res) => {
    const d = getDoc(Number(req.params.id));
    if (!d) return res.status(404).json({ message: "Document not found" });
    sqlite.prepare("DELETE FROM documents WHERE id=?").run(d.id);
    dropVersions("doc", d.id);
    audit(req.user, "document.remove", d.title, req.ip);
    res.json({ ok: true });
  });

  // ---- Version history
  app.get("/api/documents/:id/versions", agent, (req, res) => {
    const d = getDoc(Number(req.params.id));
    if (!d) return res.status(404).json({ message: "Document not found" });
    res.json(listVersions("doc", d.id, snapshotOf(d)));
  });
  app.get("/api/documents/:id/versions/:vid", agent, (req, res) => {
    const d = getDoc(Number(req.params.id)), v = d && readVersion("doc", d.id, Number(req.params.vid));
    if (!d || !v) return res.status(404).json({ message: "Version not found" });
    res.json({ ...v, fields: fieldsOf(typeOf(d.type_id)!) });
  });
  app.post("/api/documents/:id/versions/:vid/restore", agent, (req, res) => {
    const d = getDoc(Number(req.params.id)), v = d && readVersion("doc", d.id, Number(req.params.vid));
    if (!d || !v) return res.status(404).json({ message: "Version not found" });
    saveVersion("doc", d.id, d.title, snapshotOf(d), req.user!.name, "Before a restore");
    const x = v.snapshot;
    sqlite.prepare("UPDATE documents SET title=?,data=?,service_id=?,updated_by=?,updated=? WHERE id=?").run(x.title, JSON.stringify(x.data ?? {}), serviceOk(x.serviceId ?? null) ? x.serviceId ?? null : null, req.user!.name, now(), d.id);
    audit(req.user, "document.restore", `${d.title} (version from ${v.changedAt})`, req.ip);
    res.json(docView(getDoc(d.id)!, true));
  });
}

/** Unlinks documents from a deleted technical service. */
export const unlinkService = (id: number) => sqlite.prepare("UPDATE documents SET service_id=NULL WHERE service_id=?").run(id);
