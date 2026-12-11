// Ticket templates: ready-made request types with only the questions that request needs.
// Staff pick a template on the portal; the server builds the subject and description from the answers.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings } from "./storage";
import { audit } from "./audit";
import { PRIORITIES, TICKET_TYPES } from "@shared/schema";

export const FIELD_KINDS = ["text", "longtext", "choice", "yesno", "date"] as const;
export const TEMPLATE_ICONS = ["help", "laptop", "printer", "phone", "key", "wifi", "package", "shield", "user", "wrench"] as const;

const fieldSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, "Each question needs a short id"),
  label: z.string().trim().min(1, "Every question needs a label").max(80),
  kind: z.enum(FIELD_KINDS),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  help: z.string().trim().max(200).default(""),
});
export type TemplateField = z.infer<typeof fieldSchema>;

export const templateSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  description: z.string().trim().max(200).default(""),
  icon: z.enum(TEMPLATE_ICONS).default("help"),
  active: z.boolean().default(true),
  type: z.enum(TICKET_TYPES).default("request"),
  priority: z.enum(PRIORITIES).default("normal"),
  category: z.string().trim().min(1).max(60),
  team: z.string().trim().max(60).default(""),
  subjectField: z.string().trim().max(30).default(""),
  fields: z.array(fieldSchema).max(12, "Use 12 questions or fewer").default([]),
  // Service catalog details shown beside the request type on the portal
  serviceGroup: z.string().trim().max(40).default(""),
  eta: z.string().trim().max(60).default(""),
  cost: z.string().trim().max(60).default(""),
  includes: z.string().trim().max(300).default(""),
  keywords: z.string().trim().max(120).default(""),
  // A portal workflow that starts on its own when this item is requested
  workflowId: z.number().int().positive().nullable().default(null),
});
type TemplateInput = z.infer<typeof templateSchema>;

export type TicketTemplate = TemplateInput & { id: number; sort: number };

type Row = { id: number; name: string; description: string; icon: string; active: number; sort: number; type: string; priority: string; category: string; team: string; subject_field: string; fields: string; service_group: string; eta: string; cost: string; includes: string; keywords: string; workflow_id: number | null };

sqlite.exec(`CREATE TABLE IF NOT EXISTS ticket_templates (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT 'help',
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL DEFAULT 'request',
  priority TEXT NOT NULL DEFAULT 'normal', category TEXT NOT NULL, team TEXT NOT NULL DEFAULT '',
  subject_field TEXT NOT NULL DEFAULT '', fields TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS template_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
for (const ddl of [
  "ALTER TABLE ticket_templates ADD COLUMN service_group TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE ticket_templates ADD COLUMN eta TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE ticket_templates ADD COLUMN cost TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE ticket_templates ADD COLUMN includes TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE ticket_templates ADD COLUMN keywords TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE ticket_templates ADD COLUMN workflow_id INTEGER",
]) { try { sqlite.exec(ddl); } catch { /* column already there */ } }

const view = (r: Row): TicketTemplate => ({
  id: r.id, name: r.name, description: r.description, icon: (TEMPLATE_ICONS as readonly string[]).includes(r.icon) ? (r.icon as TicketTemplate["icon"]) : "help",
  active: !!r.active, sort: r.sort, type: r.type as TicketTemplate["type"], priority: r.priority as TicketTemplate["priority"],
  category: r.category, team: r.team, subjectField: r.subject_field, fields: JSON.parse(r.fields) as TemplateField[],
  serviceGroup: r.service_group, eta: r.eta, cost: r.cost, includes: r.includes, keywords: r.keywords, workflowId: r.workflow_id,
});

const all = () => (sqlite.prepare("SELECT * FROM ticket_templates ORDER BY sort, id").all() as Row[]).map(view);
const one = (id: number) => {
  const r = sqlite.prepare("SELECT * FROM ticket_templates WHERE id=?").get(id) as Row | undefined;
  return r ? view(r) : undefined;
};

/** What the public portal may see: no routing details. */
const publicView = (t: TicketTemplate) => ({ id: t.id, name: t.name, description: t.description, icon: t.icon, type: t.type, fields: t.fields, serviceGroup: t.serviceGroup, eta: t.eta, cost: t.cost, includes: t.includes, keywords: t.keywords });

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });

/** Validates a template against the live settings. Throws a 400 with a plain message. */
function check(t: TemplateInput) {
  const s = getSettings();
  if (!s.categories.includes(t.category)) throw bad(`category: Choose one of your categories (${s.categories.join(", ")})`);
  if (t.team && !s.supportTeams.some((x) => x.name === t.team)) throw bad("team: Choose a support team from the list, or leave it on default routing");
  const ids = new Set<string>();
  for (const f of t.fields) {
    if (ids.has(f.id)) throw bad(`fields: Two questions share the id "${f.id}"`);
    ids.add(f.id);
    if (f.kind === "choice" && f.options.length < 2) throw bad(`fields: "${f.label}" needs at least two choices`);
    if (f.kind !== "choice" && f.options.length) f.options = [];
    if (f.kind === "choice" && new Set(f.options.map((o) => o.toLowerCase())).size !== f.options.length) throw bad(`fields: "${f.label}" has a repeated choice`);
  }
  if (t.workflowId) {
    const w = sqlite.prepare("SELECT active, portal, kind FROM workflow_templates WHERE id=?").get(t.workflowId) as { active: number; portal: number; kind: string } | undefined;
    if (!w) throw bad("workflowId: That workflow no longer exists");
    if (!w.portal) throw bad("workflowId: Turn on 'Show on the portal' for that workflow first");
    if (w.kind) throw bad("workflowId: Onboarding and offboarding workflows need employee details, so they cannot start from a catalog item");
  }
  if (t.subjectField && !ids.has(t.subjectField)) throw bad("subjectField: Pick one of the questions, or leave it empty");
  const sf = t.fields.find((f) => f.id === t.subjectField);
  if (sf && sf.kind === "longtext") throw bad("subjectField: Use a short answer question in the subject");
}

export interface BuiltTemplate {
  subject: string;
  description: string;
  type: string;
  priority: string;
  category: string;
  team: string;
  workflowId: number | null;
}

/**
 * Turns a template and its answers into ticket text. Answers are checked against the template, never trusted.
 * `extra` is free text the requester or agent added; it follows the answers.
 */
export function buildFromTemplate(templateId: number, answers: Record<string, string> | undefined, extra = ""): BuiltTemplate {
  const t = one(templateId);
  if (!t || !t.active) throw bad("templateId: That request type is not available. Choose another.");
  const given = answers ?? {};
  const lines: string[] = [];
  const clean: Record<string, string> = {};
  for (const f of t.fields) {
    let v = String(given[f.id] ?? "").trim();
    if (f.kind === "yesno" && v) v = /^(yes|true|1)$/i.test(v) ? "Yes" : /^(no|false|0)$/i.test(v) ? "No" : "";
    if (!v) {
      if (f.required) throw bad(`${f.label}: This is required`);
      continue;
    }
    if (f.kind === "choice") {
      const hit = f.options.find((o) => o.toLowerCase() === v.toLowerCase());
      if (!hit) throw bad(`${f.label}: Choose one of the listed options`);
      v = hit;
    } else if (f.kind === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw bad(`${f.label}: Enter a valid date`);
    } else if (f.kind === "text" && v.length > 300) throw bad(`${f.label}: Keep this under 300 characters`);
    else if (f.kind === "longtext" && v.length > 5000) throw bad(`${f.label}: Keep this under 5000 characters`);
    clean[f.id] = v;
    lines.push(f.kind === "longtext" ? `${f.label}:\n${v}` : `${f.label}: ${v}`);
  }
  let description = lines.join("\n");
  const more = extra.trim();
  if (more) description += `${description ? "\n\n" : ""}Additional details:\n${more}`;
  const tail = t.subjectField ? clean[t.subjectField] : "";
  const subject = (tail ? `${t.name}: ${tail}` : t.name).slice(0, 200);
  return { subject, description, type: t.type, priority: t.priority, category: t.category, team: t.team, workflowId: t.workflowId };
}

/** Optional fields for create schemas: the template to use and the answers to its questions. */
export const templateInput = {
  templateId: z.number().int().positive().nullable().optional(),
  answers: z.record(z.string().max(30), z.string().max(5000)).optional(),
};

const SEED: Omit<TicketTemplate, "id" | "sort" | "serviceGroup" | "eta" | "cost" | "includes" | "keywords" | "workflowId">[] = [
  {
    name: "Computer or laptop problem", description: "Slow, will not start, broken screen or keyboard", icon: "laptop", active: true, type: "incident", priority: "normal", category: "Hardware", team: "", subjectField: "",
    fields: [
      { id: "problem", label: "What is it doing?", kind: "longtext", required: true, options: [], help: "Include any error message you see" },
      { id: "started", label: "When did it start?", kind: "choice", required: false, options: ["Today", "This week", "Longer than a week"], help: "" },
      { id: "device", label: "Asset tag or computer name", kind: "text", required: false, options: [], help: "Usually on a sticker on the device" },
    ],
  },
  {
    name: "Install or request software", description: "A program, license or update you need", icon: "package", active: true, type: "request", priority: "normal", category: "Software", team: "", subjectField: "program",
    fields: [
      { id: "program", label: "Software name", kind: "text", required: true, options: [], help: "" },
      { id: "reason", label: "What will you use it for?", kind: "longtext", required: false, options: [], help: "" },
      { id: "needed", label: "Needed by", kind: "date", required: false, options: [], help: "" },
    ],
  },
  {
    name: "VPN or remote access", description: "Work from home, a field site or a new device", icon: "wifi", active: true, type: "request", priority: "normal", category: "Account / Access", team: "", subjectField: "need",
    fields: [
      { id: "need", label: "What do you need?", kind: "choice", required: true, options: ["New VPN access", "VPN is not working", "Access from a new device"], help: "" },
      { id: "where", label: "Where will you connect from?", kind: "text", required: false, options: [], help: "" },
    ],
  },
  {
    name: "Printer or copier problem", description: "Jams, will not print, poor quality or out of toner", icon: "printer", active: true, type: "incident", priority: "normal", category: "Printer", team: "", subjectField: "printer",
    fields: [
      { id: "printer", label: "Which printer or location?", kind: "text", required: true, options: [], help: "Name on the printer or the room" },
      { id: "issue", label: "What is happening?", kind: "choice", required: true, options: ["Paper jam", "Will not print", "Poor print quality", "Out of toner or paper", "Something else"], help: "" },
      { id: "error", label: "Message on the screen", kind: "text", required: false, options: [], help: "" },
    ],
  },
  {
    name: "Phone or voicemail", description: "New line, moved desk phone or voicemail help", icon: "phone", active: true, type: "request", priority: "normal", category: "Phone", team: "", subjectField: "need",
    fields: [
      { id: "need", label: "What do you need?", kind: "choice", required: true, options: ["New phone or line", "Move a phone", "Voicemail help", "Phone is not working"], help: "" },
      { id: "room", label: "Office or room number", kind: "text", required: true, options: [], help: "" },
    ],
  },
  {
    name: "Password reset or locked out", description: "You cannot sign in", icon: "key", active: true, type: "incident", priority: "high", category: "Account / Access", team: "", subjectField: "system",
    fields: [
      { id: "system", label: "Which system?", kind: "choice", required: true, options: ["Windows or email", "Records or dispatch system", "Another system"], help: "Never put your password in a ticket" },
      { id: "other", label: "Name of the other system", kind: "text", required: false, options: [], help: "" },
    ],
  },
];

function seed() {
  if (sqlite.prepare("SELECT v FROM template_meta WHERE k='seeded'").get()) return;
  const s = getSettings();
  const ins = sqlite.prepare("INSERT INTO ticket_templates(name,description,icon,active,sort,type,priority,category,team,subject_field,fields) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  sqlite.transaction(() => {
    SEED.forEach((t, i) => {
      // Skip a sample whose category was removed from the settings instead of failing startup
      const category = s.categories.includes(t.category) ? t.category : s.categories[s.categories.length - 1];
      ins.run(t.name, t.description, t.icon, 1, i, t.type, t.priority, category, t.team, t.subjectField, JSON.stringify(t.fields));
    });
    sqlite.prepare("INSERT INTO template_meta(k,v) VALUES('seeded','1')").run();
  })();
}

// One time: give the sample request types a service group and a typical time so the catalog is not empty.
const CATALOG_DEFAULTS: Record<string, { group: string; eta: string; includes: string; keywords: string }> = {
  "Computer or laptop problem": { group: "Computers and devices", eta: "1 business day", includes: "Troubleshooting, repair or replacement", keywords: "pc slow broken screen keyboard" },
  "Install or request software": { group: "Software", eta: "2 business days", includes: "Install of approved software, or a review of new software", keywords: "program license update app" },
  "VPN or remote access": { group: "Accounts and access", eta: "1 business day", includes: "Remote access setup and help", keywords: "work from home remote vpn" },
  "Printer or copier problem": { group: "Computers and devices", eta: "1 business day", includes: "Repair, toner and print queue help", keywords: "print copy toner jam scanner" },
  "Phone or voicemail": { group: "Phones", eta: "3 business days", includes: "New lines, moves and voicemail help", keywords: "desk phone extension line" },
  "Password reset or locked out": { group: "Accounts and access", eta: "30 minutes", includes: "Account unlock and password reset after identity check", keywords: "login sign in locked mfa" },
};
function catalogDefaults() {
  if (sqlite.prepare("SELECT v FROM template_meta WHERE k='catalog1'").get()) return;
  const up = sqlite.prepare("UPDATE ticket_templates SET service_group=?, eta=?, includes=?, keywords=? WHERE name=? AND service_group='' AND eta=''");
  sqlite.transaction(() => {
    for (const [name, d] of Object.entries(CATALOG_DEFAULTS)) up.run(d.group, d.eta, d.includes, d.keywords, name);
    sqlite.prepare("INSERT INTO template_meta(k,v) VALUES('catalog1','1')").run();
  })();
}

export function registerTemplates(app: Express, agent: RequestHandler, admin: RequestHandler) {
  seed();
  catalogDefaults();

  app.get("/api/portal/templates", (_req, res) => {
    if (!getSettings().portalEnabled) return res.json([]);
    res.json(all().filter((t) => t.active).map(publicView));
  });

  app.get("/api/templates", agent, (req, res) => {
    const list = all();
    res.json(req.user?.role === "admin" ? list : list.filter((t) => t.active));
  });

  const body = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]) => {
    const r = templateSchema.safeParse(req.body);
    if (!r.success) {
      const i = r.error.issues[0];
      res.status(400).json({ message: i ? `${i.path.join(".") || "input"}: ${i.message}` : "Invalid input" });
      return undefined;
    }
    try {
      check(r.data);
    } catch (e) {
      res.status(400).json({ message: (e as Error).message });
      return undefined;
    }
    return r.data;
  };

  const cols = (t: TemplateInput) => [t.name, t.description, t.icon, t.active ? 1 : 0, t.type, t.priority, t.category, t.team, t.subjectField, JSON.stringify(t.fields), t.serviceGroup, t.eta, t.cost, t.includes, t.keywords, t.workflowId] as const;

  app.post("/api/templates", admin, (req, res) => {
    const t = body(req, res);
    if (!t) return;
    const next = (sqlite.prepare("SELECT COALESCE(MAX(sort),-1)+1 AS n FROM ticket_templates").get() as { n: number }).n;
    const r = sqlite.prepare("INSERT INTO ticket_templates(name,description,icon,active,type,priority,category,team,subject_field,fields,service_group,eta,cost,includes,keywords,workflow_id,sort) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...cols(t), next);
    audit(req.user, "template.create", t.name, req.ip);
    res.status(201).json(one(Number(r.lastInsertRowid)));
  });

  app.put("/api/templates/order", admin, (req, res) => {
    const r = z.object({ ids: z.array(z.number().int().positive()).max(200) }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "ids: Send the template ids in the new order" });
    const set = sqlite.prepare("UPDATE ticket_templates SET sort=? WHERE id=?");
    sqlite.transaction(() => r.data.ids.forEach((id, i) => set.run(i, id)))();
    res.json(all());
  });

  app.put("/api/templates/:id", admin, (req, res) => {
    const id = Number(req.params.id);
    if (!one(id)) return res.status(404).json({ message: "Template not found" });
    const t = body(req, res);
    if (!t) return;
    sqlite.prepare("UPDATE ticket_templates SET name=?,description=?,icon=?,active=?,type=?,priority=?,category=?,team=?,subject_field=?,fields=?,service_group=?,eta=?,cost=?,includes=?,keywords=?,workflow_id=? WHERE id=?").run(...cols(t), id);
    audit(req.user, "template.update", t.name, req.ip);
    res.json(one(id));
  });

  app.delete("/api/templates/:id", admin, (req, res) => {
    const t = one(Number(req.params.id));
    if (!t) return res.status(404).json({ message: "Template not found" });
    sqlite.prepare("DELETE FROM ticket_templates WHERE id=?").run(t.id);
    audit(req.user, "template.delete", t.name, req.ip);
    res.json({ ok: true });
  });
}
