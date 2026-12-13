// Custom fields: admin-defined extra details on tickets (text, number, date, dropdown, checkbox).
// Fields are optional and never required. A field only shows on the technician new-ticket form when the admin turns that on.
import { trimEnd, trimBoth } from "./text";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore } from "./storage";
import { audit } from "./audit";

export const FIELD_TYPES = ["text", "number", "date", "dropdown", "checkbox"] as const;
export const MAX_FIELDS = 20;
type Def = { id: number; key: string; label: string; type: (typeof FIELD_TYPES)[number]; options: string[]; onForm: boolean; position: number };
type Row = { id: number; key: string; label: string; type: Def["type"]; options: string; on_form: number; position: number };
const toDef = (r: Row): Def => ({ id: r.id, key: r.key, label: r.label, type: r.type, options: JSON.parse(r.options || "[]"), onForm: !!r.on_form, position: r.position });
export const defs = (): Def[] => (sqlite.prepare("SELECT * FROM custom_fields ORDER BY position, id").all() as Row[]).map(toDef);
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

function normalize(def: Def, raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  switch (def.type) {
    case "text": { const v = String(raw).trim(); if (v.length > 500) throw fail(`${def.label}: Keep it under 500 characters`); return v || null; }
    case "number": { const n = typeof raw === "number" ? raw : Number(String(raw).trim()); if (!Number.isFinite(n)) throw fail(`${def.label}: Enter a number`); return String(n); }
    case "date": { const v = String(raw).trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw fail(`${def.label}: Use the date format YYYY-MM-DD`); return v; }
    case "dropdown": { const v = String(raw).trim(); if (!def.options.includes(v)) throw fail(`${def.label}: Choose one of ${def.options.join(", ")}`); return v; }
    case "checkbox": { if (raw === true || raw === "true") return "true"; if (raw === false || raw === "false") return "false"; throw fail(`${def.label}: Use true or false`); }
  }
}

/** Validate a { key: value } object against the definitions. Unknown keys are rejected. Returns field id to value (null clears). */
export function checkFields(input: unknown): Map<number, string | null> {
  const out = new Map<number, string | null>();
  if (input === undefined || input === null) return out;
  if (typeof input !== "object" || Array.isArray(input)) throw fail("customFields: Send an object of field keys and values");
  const all = defs();
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const d = all.find((x) => x.key === k);
    if (!d) throw fail(`customFields: Unknown field "${k}"`);
    out.set(d.id, normalize(d, v));
  }
  return out;
}

export function saveFields(ticketId: number, values: Map<number, string | null>, actorName: string, quietCreate = false) {
  if (!values.size) return;
  const all = defs();
  const cur = new Map((sqlite.prepare("SELECT field_id, value FROM ticket_field_values WHERE ticket_id=?").all(ticketId) as { field_id: number; value: string }[]).map((r) => [r.field_id, r.value]));
  const lines: string[] = [];
  sqlite.transaction(() => {
    for (const [fid, val] of Array.from(values)) {
      const d = all.find((x) => x.id === fid)!;
      const old = cur.get(fid) ?? null;
      if (old === val) continue;
      if (val === null) sqlite.prepare("DELETE FROM ticket_field_values WHERE ticket_id=? AND field_id=?").run(ticketId, fid);
      else sqlite.prepare("INSERT INTO ticket_field_values(ticket_id,field_id,value) VALUES(?,?,?) ON CONFLICT(ticket_id,field_id) DO UPDATE SET value=excluded.value").run(ticketId, fid, val);
      lines.push(`${d.label}: ${old ?? "empty"} \u2192 ${val ?? "empty"}`);
    }
  })();
  if (lines.length && !quietCreate) {
    commentStore.add({ ticketId, kind: "system", authorId: null, authorName: actorName, body: lines.join("\n"), minutes: 0 });
    ticketStore.update(ticketId, {});
  }
}

/** Values keyed by field key, for the API. */
export function valuesByKey(ticketId: number): Record<string, string | number | boolean> {
  const rows = sqlite.prepare("SELECT d.key, d.type, v.value FROM ticket_field_values v JOIN custom_fields d ON d.id=v.field_id WHERE v.ticket_id=?").all(ticketId) as { key: string; type: string; value: string }[];
  const out: Record<string, string | number | boolean> = {};
  for (const r of rows) out[r.key] = r.type === "number" ? Number(r.value) : r.type === "checkbox" ? r.value === "true" : r.value;
  return out;
}

const defInput = z.object({
  label: z.string().trim().min(1).max(60),
  type: z.enum(FIELD_TYPES),
  options: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  onForm: z.boolean().default(false),
});
const makeKey = (label: string) => trimBoth(label.slice(0, 200).toLowerCase().replace(/[^a-z0-9]+/g, "_"), "_").slice(0, 40) || "field";

export function registerFields(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/custom-fields", agent, (_req, res) => res.json({ fields: defs(), max: MAX_FIELDS }));

  app.post("/api/settings/custom-fields", admin, (req, res) => {
    const b = defInput.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Give the field a name and a type." });
    if (b.data.type === "dropdown" && !b.data.options.length) return res.status(400).json({ message: "Add at least one choice for a dropdown." });
    const existing = defs();
    if (existing.length >= MAX_FIELDS) return res.status(409).json({ message: `You can have up to ${MAX_FIELDS} custom fields.` });
    let key = makeKey(b.data.label), n = 2;
    while (existing.some((d) => d.key === key)) key = `${makeKey(b.data.label)}_${n++}`;
    const id = sqlite.prepare("INSERT INTO custom_fields(key,label,type,options,on_form,position) VALUES(?,?,?,?,?,?)")
      .run(key, b.data.label, b.data.type, JSON.stringify(b.data.type === "dropdown" ? b.data.options : []), b.data.onForm ? 1 : 0, existing.length).lastInsertRowid;
    audit(req.user, "customfield.create", `${b.data.label} (${b.data.type})`, req.ip);
    res.status(201).json(defs().find((d) => d.id === Number(id)));
  });

  // Label, choices and form switch can change. The key and the type stay fixed so stored values stay valid.
  app.put("/api/settings/custom-fields/:id", admin, (req, res) => {
    const cur = defs().find((d) => d.id === Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Field not found" });
    const b = defInput.pick({ label: true, options: true, onForm: true }).partial().safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Check the field details." });
    const label = b.data.label ?? cur.label, options = cur.type === "dropdown" ? (b.data.options ?? cur.options) : [], onForm = b.data.onForm ?? cur.onForm;
    if (cur.type === "dropdown" && !options.length) return res.status(400).json({ message: "Add at least one choice for a dropdown." });
    sqlite.prepare("UPDATE custom_fields SET label=?, options=?, on_form=? WHERE id=?").run(label, JSON.stringify(options), onForm ? 1 : 0, cur.id);
    audit(req.user, "customfield.update", label, req.ip);
    res.json(defs().find((d) => d.id === cur.id));
  });

  app.delete("/api/settings/custom-fields/:id", admin, (req, res) => {
    const cur = defs().find((d) => d.id === Number(req.params.id));
    if (!cur) return res.status(404).json({ message: "Field not found" });
    sqlite.transaction(() => {
      sqlite.prepare("DELETE FROM ticket_field_values WHERE field_id=?").run(cur.id);
      sqlite.prepare("DELETE FROM custom_fields WHERE id=?").run(cur.id);
    })();
    audit(req.user, "customfield.delete", cur.label, req.ip);
    res.json({ ok: true });
  });

  const ticketFields = (ticketId: number) => {
    const vals = new Map((sqlite.prepare("SELECT field_id, value FROM ticket_field_values WHERE ticket_id=?").all(ticketId) as { field_id: number; value: string }[]).map((r) => [r.field_id, r.value]));
    return defs().map((d) => ({ ...d, value: vals.get(d.id) ?? null }));
  };

  app.get("/api/tickets/:id/fields", agent, (req, res) => {
    const t = ticketStore.raw(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json({ fields: ticketFields(t.id) });
  });

  app.put("/api/tickets/:id/fields", agent, (req, res, next) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      if (t.mergedInto) return res.status(409).json({ message: `Ticket #${t.id} was merged into #${t.mergedInto}. Work it there.` });
      const vals = checkFields((req.body as any)?.values);
      saveFields(t.id, vals, req.user!.name);
      audit(req.user, "ticket.fields", `#${t.id}`, req.ip);
      res.json({ fields: ticketFields(t.id) });
    } catch (e) { next(e); }
  });
}
