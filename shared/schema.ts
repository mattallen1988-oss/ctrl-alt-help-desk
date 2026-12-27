import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { z } from "zod";

// ---------- Constants shared by client and server ----------
export const STATUSES = ["new", "open", "pending", "resolved", "closed"] as const;
export const OPEN_STATUSES = ["new", "open", "pending"] as const;
export const PRIORITIES = ["low", "normal", "high", "critical"] as const;
export const ROLES = ["admin", "agent"] as const;
export const SOURCES = ["portal", "agent", "teams", "api", "email"] as const;
export const COMMENT_KINDS = ["reply", "note", "system"] as const;
// ITIL-style ticket types (borrowed from Jira Service Management / Freshservice)
export const TICKET_TYPES = ["incident", "request"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type Role = (typeof ROLES)[number];

export const DEFAULT_CATEGORIES = [
  "Hardware",
  "Software",
  "Network",
  "Account / Access",
  "Printer",
  "Phone",
  "Radio / MDT",
  "Other",
];

// Departments offered in the intake drop-down (editable in Settings)
export const DEFAULT_DEPARTMENTS = [
  "Administration",
  "Communications",
  "Finance",
  "Fire / Rescue",
  "Human Resources",
  "Information Technology",
  "Parks and Recreation",
  "Planning and Inspections",
  "Police",
  "Public Works",
  "Clerk",
  "Utilities",
];

// Support teams (assignment groups, like Jira Service Management / ServiceNow)
export const DEFAULT_SUPPORT_TEAMS: { name: string; members: number[] }[] = [
  { name: "Help Desk", members: [] },
  { name: "GIS", members: [] },
  { name: "Network and Infrastructure", members: [] },
  { name: "Public Safety Technology", members: [] },
  { name: "Applications", members: [] },
  { name: "Telecom", members: [] },
  { name: "Security", members: [] },
];
export const DEFAULT_CATEGORY_TEAMS: Record<string, string> = {
  Hardware: "Help Desk",
  Software: "Applications",
  Network: "Network and Infrastructure",
  "Account / Access": "Help Desk",
  Printer: "Help Desk",
  Phone: "Telecom",
  "Radio / MDT": "Public Safety Technology",
  Other: "Help Desk",
};

// ---------- Tables ----------
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("agent"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  token: text("token").primaryKey(),
  userId: integer("user_id").notNull(),
  expiresAt: text("expires_at").notNull(),
});

export const tickets = sqliteTable("tickets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subject: text("subject").notNull(),
  description: text("description").notNull().default(""),
  status: text("status").notNull().default("new"),
  priority: text("priority").notNull().default("normal"),
  category: text("category").notNull().default("Other"),
  requesterName: text("requester_name").notNull().default(""),
  phone: text("phone").notNull().default(""),
  department: text("department").notNull().default(""),
  workShift: text("work_shift").notNull().default(""),
  requesterEmail: text("requester_email").notNull().default(""),
  team: text("team").notNull().default(""),
  assigneeId: integer("assignee_id"),
  assetId: integer("asset_id"),
  assetTag: text("asset_tag"),
  assetName: text("asset_name"),
  source: text("source").notNull().default("agent"),
  type: text("type").notNull().default("incident"),
  // Secret used for the requester status link (osTicket / JSM style request tracking)
  accessKey: text("access_key").notNull().default(""),
  // SLA clock
  firstResponseAt: text("first_response_at"),
  firstResponseDue: text("first_response_due"),
  resolutionDue: text("resolution_due"),
  slaPausedAt: text("sla_paused_at"),
  slaWarned: integer("sla_warned", { mode: "boolean" }).notNull().default(false),
  slaBreachNotified: integer("sla_breach_notified", { mode: "boolean" }).notNull().default(false),
  // Satisfaction survey (Freshservice / Zendesk CSAT)
  csat: integer("csat"),
  csatComment: text("csat_comment"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  resolvedAt: text("resolved_at"),
  // Set when this ticket was merged into another (always the final, main ticket)
  mergedInto: integer("merged_into"),
  mergedAt: text("merged_at"),
  // Major incident mode: one parent incident with linked child tickets
  major: integer("major", { mode: "boolean" }).notNull().default(false),
  majorNote: text("major_note"),
  linkedMajor: integer("linked_major"),
});

export const comments = sqliteTable("comments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticketId: integer("ticket_id").notNull(),
  kind: text("kind").notNull().default("reply"),
  authorId: integer("author_id"),
  authorName: text("author_name").notNull(),
  body: text("body").notNull(),
  minutes: integer("minutes").notNull().default(0),
  // Original ticket for comments moved in by a merge; mergeCopy marks the copied original request
  mergedFrom: integer("merged_from"),
  mergeCopy: integer("merge_copy", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
});

// Canned responses (osTicket / Freshservice / Zendesk macros)
export const cannedResponses = sqliteTable("canned_responses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  body: text("body").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type User = typeof users.$inferSelect;
export type PublicUser = Omit<User, "passwordHash">;
export type Ticket = typeof tickets.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type CannedResponse = typeof cannedResponses.$inferSelect;

// Ticket returned by the API with derived fields joined in
export type SlaState = "ok" | "warning" | "breached" | "paused" | "met" | "none";
export type TicketWithAssignee = Omit<Ticket, "accessKey"> & {
  assigneeName: string | null;
  responseSla: SlaState;
  resolutionSla: SlaState;
  minutesSpent: number;
  snooze?: { until: string | null; by: string; since: string } | null;
};

// ---------- Validation ----------
const assetFields = {
  assetId: z.number().int().positive().nullable().optional(),
  assetTag: z.string().max(100).nullable().optional(),
  assetName: z.string().max(200).nullable().optional(),
};

/** Who a onboarding or offboarding checklist is for. Kept short on purpose. */
export const workflowPersonSchema = z.object({
  name: z.string().trim().min(2, "Enter the employee's name").max(120),
  email: z.union([z.string().trim().email("Enter a valid employee email"), z.literal("")]).default(""),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").refine((d) => !Number.isNaN(Date.parse(d + "T00:00:00Z")), "Choose a date"),
  supervisor: z.string().trim().max(120).default(""),
});
export type WorkflowPerson = z.infer<typeof workflowPersonSchema>;
export const createTicketSchema = z.object({
  phone: z.string({ error: "Enter a phone number" }).trim().min(7, "Enter a phone number").max(60),
  department: z.string({ error: "Enter a department" }).trim().min(1, "Enter a department").max(120),
  workShift: z.string({ error: "Enter a work shift" }).trim().min(1, "Enter a work shift").max(80),
  subject: z.string().trim().min(3, "Add a short subject").max(200),
  description: z.string().max(20000).default(""),
  priority: z.enum(PRIORITIES).default("normal"),
  type: z.enum(TICKET_TYPES).default("incident"),
  category: z.string().max(60).default("Other"),
  requesterName: z.string().trim().max(120).default(""),
  requesterEmail: z.union([z.string().trim().email(), z.literal("")]).default(""),
  team: z.string().trim().max(60).optional(),
  workflowId: z.number().int().positive().nullable().optional(),
  workflowPerson: workflowPersonSchema.nullable().optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
  ...assetFields,
});
export type CreateTicket = z.infer<typeof createTicketSchema>;
// External REST API stays backward compatible: contact fields are optional there
export const apiTicketSchema = createTicketSchema.extend({
  phone: z.string().trim().max(60).default(""),
  department: z.string().trim().max(120).default(""),
  workShift: z.string().trim().max(80).default(""),
});

// Public portal: intentionally short
export const portalTicketSchema = z.object({
  phone: z.string({ error: "Enter a phone number" }).trim().min(7, "Enter a phone number").max(60),
  department: z.string({ error: "Enter a department" }).trim().min(1, "Enter a department").max(120),
  workShift: z.string({ error: "Enter a work shift" }).trim().min(1, "Enter a work shift").max(80),
  name: z.string().trim().min(2, "Enter your name").max(120),
  email: z.string().trim().email("Enter a valid email"),
  type: z.enum(TICKET_TYPES).default("incident"),
  subject: z.string().trim().min(3, "Add a short subject").max(200),
  description: z.string().max(20000).default(""),
  workflowId: z.number().int().positive().nullable().optional(),
  workflowPerson: workflowPersonSchema.nullable().optional(),
  majorId: z.number().int().positive().nullable().optional(),
  ...assetFields,
});
export type PortalTicket = z.infer<typeof portalTicketSchema>;

export const updateTicketSchema = z.object({
  subject: z.string().trim().min(3).max(200).optional(),
  description: z.string().max(20000).optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  type: z.enum(TICKET_TYPES).optional(),
  category: z.string().max(60).optional(),
  requesterName: z.string().max(120).optional(),
  requesterEmail: z.union([z.string().trim().email(), z.literal("")]).optional(),
  phone: z.string({ error: "Enter a phone number" }).trim().min(7, "Enter a phone number").max(60).optional(),
  department: z.string({ error: "Enter a department" }).trim().min(1, "Enter a department").max(120).optional(),
  workShift: z.string({ error: "Enter a work shift" }).trim().min(1, "Enter a work shift").max(80).optional(),
  team: z.string().trim().min(1).max(60).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
  ...assetFields,
});
export type UpdateTicket = z.infer<typeof updateTicketSchema>;

export const createCommentSchema = z.object({
  body: z.string().trim().min(1, "Write something first").max(20000),
  kind: z.enum(["reply", "note"]).default("reply"),
  status: z.enum(STATUSES).optional(),
  minutes: z.number().int().min(0).max(24 * 60).default(0),
});

export const portalReplySchema = z.object({
  body: z.string().trim().min(1, "Write something first").max(20000),
});

export const csatSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().max(2000).default(""),
});

/** Placeholders usable in canned replies. Each is filled from the ticket when a reply is inserted. */
export const CANNED_VARIABLES = [
  { key: "requester.first_name", label: "Requester first name", sample: "Dana" },
  { key: "requester.name", label: "Requester full name", sample: "Dana Morris" },
  { key: "requester.department", label: "Requester department", sample: "Fire" },
  { key: "ticket.id", label: "Ticket number", sample: "1042" },
  { key: "ticket.subject", label: "Ticket subject", sample: "MDT will not connect to CAD" },
  { key: "ticket.priority", label: "Priority", sample: "high" },
  { key: "ticket.status", label: "Status", sample: "open" },
  { key: "ticket.category", label: "Category", sample: "Hardware" },
  { key: "ticket.team", label: "Support team", sample: "Public Safety IT" },
  { key: "agent.name", label: "Your name", sample: "Alex Rivera" },
  { key: "agent.first_name", label: "Your first name", sample: "Alex" },
  { key: "asset.tag", label: "Asset tag", sample: "AST-01042" },
  { key: "asset.name", label: "Asset name", sample: "Getac F110 (Engine 2)" },
  { key: "today", label: "Today's date", sample: "December 4, 2026" },
  { key: "status.url", label: "Service status page address", sample: "https://it.example.org/#/service-status" },
  { key: "outage.title", label: "Current outage title", sample: "CAD is slow" },
  { key: "outage.update", label: "Current outage latest update", sample: "We are working with the vendor." },
] as const;
const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

export const cannedSchema = z.object({
  title: z.string().trim().min(2).max(100),
  body: z.string().trim().min(1).max(20000),
}).superRefine((v, ctx) => {
  const known = new Set<string>(CANNED_VARIABLES.map((c) => c.key));
  for (const m of Array.from(v.body.matchAll(PLACEHOLDER))) {
    if (!known.has(m[1])) { ctx.addIssue({ code: "custom", path: ["body"], message: `{{${m[1]}}} is not a known placeholder. Use the buttons under the box to add one.` }); return; }
  }
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const createUserSchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(2).max(120),
  password: z.string().min(10, "Use at least 10 characters"),
  role: z.string().trim().min(1).max(60).default("agent"),
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  role: z.string().trim().min(1).max(60).optional(),
  active: z.boolean().optional(),
  password: z.string().min(10, "Use at least 10 characters").optional(),
});

// ---------- Settings ----------
const slaTarget = z.object({
  response: z.number().min(0).max(720), // hours, 0 = no target
  resolve: z.number().min(0).max(2160),
});

export const settingsSchema = z.object({
  appName: z.string().max(80),
  publicUrl: z.string().max(300),
  categories: z.array(z.string().trim().min(1).max(60)).min(1),
  departments: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
  supportTeams: z.array(z.object({ name: z.string().trim().min(1).max(60), members: z.array(z.number().int().positive()).max(500) })).min(1).max(50),
  defaultTeam: z.string().trim().min(1).max(60),
  categoryTeams: z.record(z.string(), z.string().max(60)),
  portalEnabled: z.boolean(),
  requireSignIn: z.boolean(),
  requireRegistration: z.boolean(),
  approveRegistrations: z.boolean(),
  signInDomains: z.string().max(300),
  signInHelp: z.string().max(300),
  separateClients: z.boolean(),
  helpUrl: z.string().trim().max(300).refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), "Enter a web address that starts with http:// or https://, or leave it empty"),
  snipeitUrl: z.string().max(300),
  snipeitToken: z.string().max(5000),
  snipeitWriteNotes: z.boolean(),
  teamsWebhookUrl: z.string().max(2000),
  teamsNotifyCreated: z.boolean(),
  teamsNotifyEmail: z.boolean(),
  teamsNotifyWorkflow: z.boolean(),
  // Optional Teams channel (Workflows webhook URL) per support team. Secret: never sent to the browser.
  teamChannels: z.record(z.string(), z.string().max(2000)),
  teamsNotifyAssigned: z.boolean(),
  teamsNotifyResolved: z.boolean(),
  teamsNotifyReplies: z.boolean(),
  teamsNotifyFeedback: z.boolean(),
  teamsOutgoingSecret: z.string().max(500),
  apiKey: z.string().max(200),
  // SLA policy by priority (Jira Service Management / Freshservice style goals)
  sla: z.object({ critical: slaTarget, high: slaTarget, normal: slaTarget, low: slaTarget }),
  slaWarnMinutes: z.number().int().min(5).max(1440),
  // Business-hours calendar (Zammad / Freshservice). Critical tickets always run 24x7.
  businessHours: z.object({
    enabled: z.boolean(),
    start: z.number().int().min(0).max(23),
    end: z.number().int().min(1).max(24),
    days: z.array(z.number().int().min(0).max(6)),
    // Days when the SLA clock stops, like a weekend (Town holidays)
    holidays: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), name: z.string().trim().max(60) })).max(300).default([]),
  }),
  teamsNotifySla: z.boolean(),
  // Auto-assignment (Freshservice Dispatch'r / round robin)
  assignmentMode: z.enum(["none", "load_balanced"]),
  categoryAssignees: z.record(z.string(), z.number().int().positive()),
  // Emails to requesters (sent from the help desk mailbox)
  emailRequesterCreated: z.boolean(),
  emailRequesterReplies: z.boolean(),
  emailRequesterResolved: z.boolean(),
  // Periodic access reviews: 0 turns them off
  accessReviewDays: z.number().int().min(0).max(366),
  accessReviewTeam: z.string().max(60),
  // Agent sign-in hardening
  requireMfa: z.boolean(),
  passwordLogin: z.enum(["all", "admins"]),
  idleTimeoutMinutes: z.number().int().min(0).max(720),
  // Tickets raised from Snipe-IT asset data: 0 or false turns each one off
  assetAlerts: z.object({
    warrantyDays: z.number().int().min(0).max(365),
    eolDays: z.number().int().min(0).max(365),
    auditDue: z.boolean(),
    returnsDue: z.boolean().default(false),
    licenseDays: z.number().int().min(0).max(365).default(0),
    team: z.string().max(60),
  }),
  weeklyReport: z.object({
    enabled: z.boolean(),
    day: z.number().int().min(0).max(6),
    hour: z.number().int().min(0).max(23),
    emails: z.array(z.string().trim().email()).max(20),
    teams: z.boolean(),
  }),
});
export type AppSettings = z.infer<typeof settingsSchema>;

// What the browser sees: secrets masked
export type SettingsView = Omit<AppSettings, "snipeitToken" | "teamsOutgoingSecret" | "apiKey" | "teamsWebhookUrl" | "teamChannels"> & {
  /** Team name to the host of its saved channel URL. */
  teamChannelHints: Record<string, string>;
  secretsUnreadable: boolean;
  snipeitTokenSet: boolean;
  teamsOutgoingSecretSet: boolean;
  apiKeySet: boolean;
  teamsWebhookUrlSet: boolean;
  teamsWebhookUrlHint: string;
};

// ---------- Snipe-IT shapes (normalized) ----------
export type SnipeAsset = {
  id: number;
  assetTag: string;
  name: string;
  serial: string;
  model: string;
  category: string;
  status: string;
  assignedTo: string;
  location: string;
  url: string;
};

export type SnipeUser = {
  id: number;
  name: string;
  email: string;
  username: string;
  department: string;
  location: string;
  assetsCount: number;
};
