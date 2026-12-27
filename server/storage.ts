import { emit } from "./events";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import { and, desc, eq, inArray, like, or, sql, isNull, asc } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  users,
  sessions,
  tickets,
  comments,
  settings,
  cannedResponses,
  DEFAULT_CATEGORIES,
  DEFAULT_DEPARTMENTS,
  DEFAULT_SUPPORT_TEAMS,
  DEFAULT_CATEGORY_TEAMS,
  OPEN_STATUSES,
  type User,
  type PublicUser,
  type Ticket,
  type TicketWithAssignee,
  type Comment,
  type AppSettings,
  type CannedResponse,
} from "@shared/schema";
import { slaStates } from "./sla";
import { seal, unseal, isSealed, sha256 } from "./secrets";

export const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

// A restore staged from the admin page is applied here, before the database opens.
{
  const staged = path.join(DATA_DIR, "restore.pending");
  if (fs.existsSync(path.join(staged, "helpdesk.db"))) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const keep = path.join(DATA_DIR, `before-restore-${stamp}`);
    fs.mkdirSync(keep, { recursive: true });
    // The encryption key that goes with the restored data replaces the current one (the old one is kept).
    const stagedKey = path.join(staged, "mail.key");
    if (fs.existsSync(stagedKey)) {
      const cur = path.join(DATA_DIR, "mail.key");
      if (fs.existsSync(cur)) fs.renameSync(cur, path.join(keep, "mail.key"));
      fs.renameSync(stagedKey, cur);
      fs.chmodSync(cur, 0o600);
    }
    for (const f of ["helpdesk.db", "helpdesk.db-wal", "helpdesk.db-shm"]) { const p = path.join(DATA_DIR, f); if (fs.existsSync(p)) fs.renameSync(p, path.join(keep, f)); }
    const att = path.join(DATA_DIR, "attachments");
    if (fs.existsSync(att)) fs.renameSync(att, path.join(keep, "attachments"));
    fs.renameSync(path.join(staged, "helpdesk.db"), path.join(DATA_DIR, "helpdesk.db"));
    if (fs.existsSync(path.join(staged, "attachments"))) fs.renameSync(path.join(staged, "attachments"), att);
    fs.rmSync(staged, { recursive: true, force: true });
    console.log(`[restore] applied. The previous data is kept in ${keep}`);
  }
}
export const sqlite = new Database(path.join(DATA_DIR, "helpdesk.db"));
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

// Schema bootstrap. Additive only, so upgrades never drop data.
sqlite.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'agent',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT NOT NULL DEFAULT 'Other',
  requester_name TEXT NOT NULL DEFAULT '',
  requester_email TEXT NOT NULL DEFAULT '',
  assignee_id INTEGER,
  asset_id INTEGER,
  asset_tag TEXT,
  asset_name TEXT,
  source TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_asset ON tickets(asset_id);
CREATE INDEX IF NOT EXISTS idx_tickets_requester ON tickets(requester_email);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'reply',
  author_id INTEGER,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_ticket ON comments(ticket_id);
CREATE TABLE IF NOT EXISTS ticket_watchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  user_id INTEGER,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  added_by TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS watchers_user ON ticket_watchers(ticket_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS watchers_email ON ticket_watchers(ticket_id, lower(email)) WHERE email<>'';
CREATE TABLE IF NOT EXISTS ticket_snoozes (
  ticket_id INTEGER PRIMARY KEY,
  until_date TEXT,
  by_id INTEGER,
  by_name TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_tags (
  ticket_id INTEGER NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (ticket_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_ticket_tags_tag ON ticket_tags(tag);
CREATE TABLE IF NOT EXISTS ticket_parents (
  child_id INTEGER PRIMARY KEY,
  parent_id INTEGER NOT NULL,
  created TEXT NOT NULL,
  by_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_ticket_parents_parent ON ticket_parents(parent_id);
CREATE TABLE IF NOT EXISTS custom_fields (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  on_form INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ticket_field_values (
  ticket_id INTEGER NOT NULL,
  field_id INTEGER NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (ticket_id, field_id)
);
CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id INTEGER NOT NULL,
  event TEXT NOT NULL,
  ticket_id INTEGER,
  attempt INTEGER NOT NULL DEFAULT 1,
  http_status INTEGER,
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  ms INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries ON webhook_deliveries(webhook_id, id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canned_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_approvals (
  id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES tickets(id), item TEXT NOT NULL,
  cents INTEGER NOT NULL, requester INTEGER NOT NULL REFERENCES users(id), reviewer INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'Pending', created TEXT NOT NULL, decided TEXT, reason TEXT,
  CHECK(requester != reviewer)
);
CREATE INDEX IF NOT EXISTS approval_inbox ON purchase_approvals(reviewer,status);
CREATE TABLE IF NOT EXISTS consumable_issues (
  ref TEXT PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES tickets(id), item INTEGER NOT NULL,
  name TEXT NOT NULL, qty INTEGER NOT NULL, recipient INTEGER NOT NULL, recipient_name TEXT NOT NULL,
  actor INTEGER NOT NULL REFERENCES users(id), created TEXT NOT NULL, status TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS issue_unconfirmed ON consumable_issues(ticket,item)
  WHERE status IN ('Sending','Verify in Snipe-IT');
`);

// Additive column migrations: safe to run on every start.
function addColumn(table: string, column: string, ddl: string) {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
addColumn("tickets", "type", "TEXT NOT NULL DEFAULT 'incident'");
for(const column of ["phone","department","work_shift","team"]) addColumn("tickets",column,"TEXT NOT NULL DEFAULT ''");
addColumn("tickets", "access_key", "TEXT NOT NULL DEFAULT ''");
addColumn("tickets", "first_response_at", "TEXT");
addColumn("tickets", "first_response_due", "TEXT");
addColumn("tickets", "resolution_due", "TEXT");
addColumn("tickets", "sla_paused_at", "TEXT");
addColumn("tickets", "sla_warned", "INTEGER NOT NULL DEFAULT 0");
addColumn("tickets", "sla_breach_notified", "INTEGER NOT NULL DEFAULT 0");
addColumn("tickets", "csat", "INTEGER");
addColumn("tickets", "csat_comment", "TEXT");
addColumn("comments", "minutes", "INTEGER NOT NULL DEFAULT 0");
addColumn("tickets", "merged_into", "INTEGER");
// Approvals cover purchase requests and permission requests (access to a system)
addColumn("purchase_approvals", "kind", "TEXT NOT NULL DEFAULT 'purchase'");
addColumn("purchase_approvals", "access_level", "TEXT");
addColumn("purchase_approvals", "for_user", "TEXT");
addColumn("purchase_approvals", "granted", "TEXT");
addColumn("purchase_approvals", "granted_by", "INTEGER");
addColumn("tickets", "merged_at", "TEXT");
addColumn("comments", "merged_from", "INTEGER");
addColumn("comments", "merge_copy", "INTEGER NOT NULL DEFAULT 0");
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_tickets_merged ON tickets(merged_into)");
// Speeds up the counters, reports and queues once a help desk has many thousands of tickets
for (const ddl of [
  "CREATE INDEX IF NOT EXISTS idx_tickets_created ON tickets(created_at)",
  "CREATE INDEX IF NOT EXISTS idx_tickets_resolved ON tickets(resolved_at)",
  "CREATE INDEX IF NOT EXISTS idx_tickets_updated ON tickets(updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_tickets_assignee_status ON tickets(assignee_id, status)",
]) sqlite.exec(ddl);
addColumn("consumable_issues", "verified_by", "INTEGER REFERENCES users(id)");
addColumn("consumable_issues", "verified_at", "TEXT");
addColumn("consumable_issues", "unit_cost", "INTEGER NOT NULL DEFAULT 0");
// Approvals by someone without a help desk login (emailed link), temporary access and license seats
for (const c of ["approver_email", "approver_name", "token_hash", "token_expires", "remove_on", "removed", "license_name"]) addColumn("purchase_approvals", c, "TEXT");
for (const c of ["removal_ticket", "removed_by", "license_id", "seat_id"]) addColumn("purchase_approvals", c, "INTEGER");
// reviewer becomes optional (external approvers have no account). SQLite needs a table rebuild for that.
{
  const cols = sqlite.prepare("PRAGMA table_info(purchase_approvals)").all() as { name: string; notnull: number }[];
  if (cols.find((c) => c.name === "reviewer")?.notnull) {
    const names = cols.map((c) => c.name).join(",");
    sqlite.pragma("foreign_keys = OFF");
    sqlite.transaction(() => {
      sqlite.exec(`CREATE TABLE purchase_approvals_new (
        id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES tickets(id), item TEXT NOT NULL,
        cents INTEGER NOT NULL, requester INTEGER NOT NULL REFERENCES users(id), reviewer INTEGER REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'Pending', created TEXT NOT NULL, decided TEXT, reason TEXT,
        kind TEXT NOT NULL DEFAULT 'purchase', access_level TEXT, for_user TEXT, granted TEXT, granted_by INTEGER,
        approver_email TEXT, approver_name TEXT, token_hash TEXT, token_expires TEXT, remove_on TEXT, removed TEXT, license_name TEXT,
        removal_ticket INTEGER, removed_by INTEGER, license_id INTEGER, seat_id INTEGER,
        CHECK(requester != reviewer), CHECK(reviewer IS NOT NULL OR approver_email IS NOT NULL)
      );
      INSERT INTO purchase_approvals_new(${names}) SELECT ${names} FROM purchase_approvals;
      DROP TABLE purchase_approvals;
      ALTER TABLE purchase_approvals_new RENAME TO purchase_approvals;
      CREATE INDEX IF NOT EXISTS approval_inbox ON purchase_approvals(reviewer,status);`);
    })();
    sqlite.pragma("foreign_keys = ON");
  }
}
sqlite.exec("CREATE INDEX IF NOT EXISTS approval_access ON purchase_approvals(kind,status)");
addColumn("tickets", "major", "INTEGER NOT NULL DEFAULT 0");
addColumn("tickets", "major_note", "TEXT");
addColumn("tickets", "major_public", "INTEGER NOT NULL DEFAULT 1");
addColumn("tickets", "linked_major", "INTEGER");
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_tickets_linked_major ON tickets(linked_major)");
// How the session signed in (password or entra) and when it was last used (idle timeout)
addColumn("sessions", "method", "TEXT NOT NULL DEFAULT 'password'");
addColumn("sessions", "last_seen", "TEXT");

export const db = drizzle(sqlite);
sqlite.exec(`
CREATE TABLE IF NOT EXISTS email_receipts (
  mailbox TEXT NOT NULL, message_key TEXT NOT NULL, ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  PRIMARY KEY(mailbox,message_key)
);
CREATE TABLE IF NOT EXISTS email_sync (
  mailbox TEXT PRIMARY KEY, activated TEXT NOT NULL, checkpoint TEXT NOT NULL, next_page TEXT,
  window_end TEXT, last_success TEXT
);
CREATE TABLE IF NOT EXISTS imap_sync (
  scope TEXT PRIMARY KEY, activated TEXT NOT NULL, uid_validity TEXT, last_uid INTEGER NOT NULL DEFAULT 0, last_success TEXT
);
`);
export const now = () => new Date().toISOString();

// ---------- Passwords (scrypt, no native deps) ----------
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64);
  const known = Buffer.from(hash, "hex");
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

export function toPublicUser(u: User): PublicUser {
  const { passwordHash: _ph, ...rest } = u;
  return rest;
}

// ---------- Settings ----------
function envBool(name: string, fallback: boolean) {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function defaultSettings(): AppSettings {
  return {
    appName: process.env.APP_NAME || "Ctrl-Alt-Help Desk",
    publicUrl: process.env.PUBLIC_URL || "",
    categories: DEFAULT_CATEGORIES,
    departments: DEFAULT_DEPARTMENTS,
    supportTeams: DEFAULT_SUPPORT_TEAMS,
    defaultTeam: "Help Desk",
    categoryTeams: DEFAULT_CATEGORY_TEAMS,
    portalEnabled: envBool("PORTAL_ENABLED", true),
    requireSignIn: envBool("REQUIRE_SIGNIN", false),
    requireRegistration: false,
    approveRegistrations: false,
    signInDomains: "",
    signInHelp: "",
    separateClients: false,
    helpUrl: process.env.HELP_URL ?? "https://github.com/mattallen1988-oss/ctrl-alt-help-desk/wiki",
    snipeitUrl: process.env.SNIPEIT_URL || "",
    snipeitToken: process.env.SNIPEIT_API_TOKEN || "",
    snipeitWriteNotes: envBool("SNIPEIT_WRITE_NOTES", false),
    teamsWebhookUrl: process.env.TEAMS_WEBHOOK_URL || "",
    teamsNotifyCreated: true,
    teamsNotifyEmail: true,
    teamsNotifyWorkflow: true,
    teamChannels: {},
    teamsNotifyAssigned: true,
    teamsNotifyResolved: true,
    teamsNotifyReplies: false,
    teamsNotifyFeedback: true,
    teamsOutgoingSecret: process.env.TEAMS_OUTGOING_SECRET || "",
    apiKey: process.env.HELPDESK_API_KEY || "",
    sla: {
      critical: { response: 1, resolve: 4 },
      high: { response: 4, resolve: 24 },
      normal: { response: 8, resolve: 72 },
      low: { response: 24, resolve: 120 },
    },
    slaWarnMinutes: 60,
    businessHours: { enabled: true, start: 8, end: 17, days: [1, 2, 3, 4, 5], holidays: [] },
    teamsNotifySla: true,
    assignmentMode: "none",
    categoryAssignees: {},
    emailRequesterCreated: true,
    emailRequesterReplies: true,
    emailRequesterResolved: true,
    accessReviewDays: 0,
    accessReviewTeam: "",
    requireMfa: false,
    passwordLogin: "all",
    idleTimeoutMinutes: 0,
    assetAlerts: { warrantyDays: 0, eolDays: 0, auditDue: false, returnsDue: false, licenseDays: 0, team: "" },
    weeklyReport: { enabled: false, day: 1, hour: 7, emails: [], teams: true },
  };
}

// Settings that hold secrets. The API key is stored as a one-way hash; the rest are encrypted.
const SEALED_KEYS = ["snipeitToken", "teamsOutgoingSecret", "teamsWebhookUrl", "teamChannels"];
const HASH_PREFIX = "sha256:";
let unreadable = false;
export const secretsUnreadable = () => unreadable;
function sealValue(key: string, v: unknown): unknown {
  if (!SEALED_KEYS.includes(key)) return v;
  const empty = v === "" || v === undefined || v === null || (typeof v === "object" && Object.keys(v as object).length === 0);
  return empty ? v : seal(typeof v === "string" ? v : JSON.stringify(v));
}
function openValue(key: string, v: unknown, fallback: unknown): unknown {
  if (!SEALED_KEYS.includes(key) || !isSealed(v)) return v;
  const t = unseal(v);
  if (t === null) { unreadable = true; return fallback; }
  if (key === "teamChannels") { try { return JSON.parse(t); } catch { return fallback; } }
  return t;
}
/** True when the given API key matches the saved one (hashed, or plain text from the environment). */
export function apiKeyMatches(given: string): boolean {
  const key = getSettings().apiKey;
  if (!key || !given) return false;
  const want = key.startsWith(HASH_PREFIX) ? key : HASH_PREFIX + sha256(key);
  const have = HASH_PREFIX + sha256(given);
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(have));
}
export const hashApiKey = (key: string) => (key ? HASH_PREFIX + sha256(key) : "");

export function getSettings(): AppSettings {
  const rows = db.select().from(settings).all();
  const base = defaultSettings() as Record<string, unknown>;
  for (const r of rows) {
    try {
      base[r.key] = openValue(r.key, JSON.parse(r.value), base[r.key]);
    } catch {
      /* ignore bad row */
    }
  }
  return base as AppSettings;
}

export function saveSettings(patch: Partial<AppSettings>) {
  const stmt = sqlite.prepare(
    "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const tx = sqlite.transaction((entries: [string, unknown][]) => {
    for (const [k, v] of entries) stmt.run(k, JSON.stringify(sealValue(k, v)));
  });
  tx(Object.entries(patch).filter(([, v]) => v !== undefined));
  return getSettings();
}

// ---------- Users ----------
export const userStore = {
  count: () => db.select({ c: sql<number>`count(*)` }).from(users).get()!.c,
  list: () => db.select().from(users).orderBy(asc(users.name)).all().map(toPublicUser),
  get: (id: number) => db.select().from(users).where(eq(users.id, id)).get(),
  byEmail: (email: string) =>
    db.select().from(users).where(eq(users.email, email.toLowerCase())).get(),
  create: (data: { email: string; name: string; password: string; role: string }) =>
    db
      .insert(users)
      .values({
        email: data.email.toLowerCase(),
        name: data.name,
        passwordHash: hashPassword(data.password),
        role: data.role,
        active: true,
        createdAt: now(),
      })
      .returning()
      .get(),
  update: (id: number, patch: Partial<User>) =>
    db.update(users).set(patch).where(eq(users.id, id)).returning().get(),
};

// Protect secrets saved by older versions: encrypt settings, hash the API key and the session tokens.
{
  const rows = sqlite.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const upd = sqlite.prepare("UPDATE settings SET value=? WHERE key=?");
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value);
      if (SEALED_KEYS.includes(r.key) && !isSealed(v) && sealValue(r.key, v) !== v) upd.run(JSON.stringify(sealValue(r.key, v)), r.key);
      if (r.key === "apiKey" && typeof v === "string" && v && !v.startsWith(HASH_PREFIX)) upd.run(JSON.stringify(hashApiKey(v)), r.key);
    } catch { /* leave odd rows alone */ }
  }
  for (const r of sqlite.prepare("SELECT token FROM sessions").all() as { token: string }[]) {
    if (!/^[a-f0-9]{64}$/.test(r.token)) sqlite.prepare("UPDATE OR REPLACE sessions SET token=? WHERE token=?").run(sha256(r.token), r.token);
  }
}

// ---------- Sessions ----------
// Only a hash of each session token is stored, so a copy of the database cannot be used to sign in.
const SESSION_DAYS = 14;
export const sessionStore = {
  create(userId: number, method: "password" | "entra" = "password") {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    db.insert(sessions).values({ token: sha256(token), userId, expiresAt }).run();
    sqlite.prepare("UPDATE sessions SET method=?, last_seen=? WHERE token=?").run(method, now(), sha256(token));
    return { token, expiresAt };
  },
  method(token: string): string {
    return (sqlite.prepare("SELECT method FROM sessions WHERE token=?").get(sha256(token)) as { method: string } | undefined)?.method ?? "password";
  },
  resolve(raw: string): User | undefined {
    const token = sha256(raw);
    const s = sqlite.prepare("SELECT user_id AS userId, expires_at AS expiresAt, last_seen AS lastSeen FROM sessions WHERE token=?").get(token) as
      | { userId: number; expiresAt: string; lastSeen: string | null }
      | undefined;
    if (!s) return undefined;
    const idle = getSettings().idleTimeoutMinutes;
    const seen = s.lastSeen ? Date.parse(s.lastSeen) : 0;
    if (s.expiresAt < now() || (idle > 0 && seen && Date.now() - seen > idle * 60000)) {
      db.delete(sessions).where(eq(sessions.token, token)).run();
      return undefined;
    }
    // Write at most once a minute
    if (Date.now() - seen > 60000) sqlite.prepare("UPDATE sessions SET last_seen=? WHERE token=?").run(now(), token);
    const u = userStore.get(s.userId);
    return u && u.active ? u : undefined;
  },
  destroy: (token: string) => db.delete(sessions).where(eq(sessions.token, sha256(token))).run(),
  destroyForUser: (userId: number) => db.delete(sessions).where(eq(sessions.userId, userId)).run(),
  purgeExpired: () => db.delete(sessions).where(sql`${sessions.expiresAt} < ${now()}`).run(),
};

// ---------- Tickets ----------
/** A snoozed ticket wakes at 6 AM on its date, so "today" for snoozing purposes starts at 6 AM local time. */
export const wakeDay = () => new Date(Date.now() - 6 * 3600000).toLocaleDateString("en-CA");
export type TicketFilter = {
  view?: "open" | "mine" | "myteams" | "unassigned" | "breaching" | "overdue" | "teamoverdue" | "resolved" | "all" | "snoozed" | "watching";
  type?: string;
  team?: string;
  category?: string;
  tag?: string;
  q?: string;
  priority?: string;
  assetId?: number;
  requesterEmail?: string;
  userId?: number;
  /** Ticket ids the viewer must not see (see visibility.ts). */
  hide?: number[];
  /** How many rows to return (default 100, at most 500). */
  limit?: number;
};

function withAssignee(rows: Ticket[]): TicketWithAssignee[] {
  const ids = Array.from(new Set(rows.map((r) => r.assigneeId).filter((x): x is number => !!x)));
  const names = new Map<number, string>();
  if (ids.length) {
    for (const u of db.select().from(users).where(inArray(users.id, ids)).all()) names.set(u.id, u.name);
  }
  const minutes = new Map<number, number>();
  if (rows.length) {
    const ticketIds = rows.map((r) => r.id);
    const m = sqlite
      .prepare(
        `SELECT ticket_id AS id, SUM(minutes) AS m FROM comments WHERE ticket_id IN (${ticketIds.map(() => "?").join(",")}) GROUP BY ticket_id`,
      )
      .all(...ticketIds) as { id: number; m: number }[];
    for (const r of m) minutes.set(r.id, r.m ?? 0);
  }
  const warn = getSettings().slaWarnMinutes;
  return rows.map(({ accessKey: _k, ...r }) => ({
    ...r,
    assigneeName: r.assigneeId ? names.get(r.assigneeId) ?? null : null,
    ...slaStates({ ...r, accessKey: "" }, warn),
    minutesSpent: minutes.get(r.id) ?? 0,
  }));
}

const PRIORITY_ORDER = sql`CASE ${tickets.priority} WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;

const statsCache = new Map<string, { wc: number; at: number; value: ReturnType<typeof ticketStore.statsFresh> }>();
export const ticketStore = {
  list(f: TicketFilter): TicketWithAssignee[] {
    const conds = [];
    const open = inArray(tickets.status, [...OPEN_STATUSES]);
    const snoozed = sql`EXISTS (SELECT 1 FROM ticket_snoozes s WHERE s.ticket_id = ${tickets.id} AND (s.until_date IS NULL OR s.until_date > ${wakeDay()}))`;
    // Snoozed tickets stay out of the working queues. Search, All tickets and the Snoozed view still show them.
    if (["open", "mine", "myteams", "unassigned", "breaching", "overdue", "teamoverdue", undefined].includes(f.view)) conds.push(sql`NOT ${snoozed}`);
    switch (f.view) {
      case "snoozed":
        conds.push(open, snoozed);
        break;
      case "mine":
        conds.push(open, eq(tickets.assigneeId, f.userId ?? -1));
        break;
      case "watching":
        conds.push(open, sql`EXISTS (SELECT 1 FROM ticket_watchers w WHERE w.ticket_id = ${tickets.id} AND w.user_id = ${f.userId ?? -1})`);
        break;
      case "unassigned":
        conds.push(open, isNull(tickets.assigneeId));
        break;
      case "myteams": {
        const mine = getSettings().supportTeams.filter((t) => t.members.includes(f.userId ?? -1)).map((t) => t.name);
        conds.push(open, inArray(tickets.team, mine.length ? mine : ["\u0000"]));
        break;
      }
      case "breaching": {
        const soon = new Date(Date.now() + getSettings().slaWarnMinutes * 60000).toISOString();
        conds.push(
          open,
          or(
            and(isNull(tickets.firstResponseAt), sql`${tickets.firstResponseDue} <= ${soon}`),
            and(sql`${tickets.status} != 'pending'`, sql`${tickets.resolutionDue} <= ${soon}`),
          )!,
        );
        break;
      }
      // Overdue: a due date has already passed. teamoverdue limits that to teams the user belongs to.
      case "overdue":
      case "teamoverdue": {
        const nowIso = new Date().toISOString();
        conds.push(
          open,
          or(
            and(isNull(tickets.firstResponseAt), sql`${tickets.firstResponseDue} <= ${nowIso}`),
            and(sql`${tickets.status} != 'pending'`, sql`${tickets.resolutionDue} <= ${nowIso}`),
          )!,
        );
        if (f.view === "teamoverdue") {
          const mine = getSettings().supportTeams.filter((t) => t.members.includes(f.userId ?? -1)).map((t) => t.name);
          conds.push(inArray(tickets.team, mine.length ? mine : ["\u0000"]));
        }
        break;
      }
      case "resolved":
        conds.push(inArray(tickets.status, ["resolved", "closed"]));
        break;
      case "all":
        break;
      default:
        conds.push(open);
    }
    if (f.hide?.length) conds.push(sql`${tickets.id} NOT IN (${sql.join(f.hide.map((n) => sql`${Math.trunc(n)}`), sql`, `)})`);
    if (f.priority) conds.push(eq(tickets.priority, f.priority));
    if (f.type) conds.push(eq(tickets.type, f.type));
    if (f.category) conds.push(eq(tickets.category, f.category));
    if (f.tag) conds.push(sql`EXISTS (SELECT 1 FROM ticket_tags g WHERE g.ticket_id = ${tickets.id} AND g.tag = ${f.tag})`);
    if (f.team) conds.push(eq(tickets.team, f.team));
    if (f.assetId) conds.push(eq(tickets.assetId, f.assetId));
    if (f.requesterEmail) conds.push(eq(tickets.requesterEmail, f.requesterEmail.toLowerCase()));
    if (f.q) {
      const q = f.q.trim();
      const asNum = Number(q.replace(/^#/, ""));
      const pat = `%${q}%`;
      conds.push(
        or(
          like(tickets.subject, pat),
          like(tickets.description, pat),
          like(tickets.requesterName, pat),
          like(tickets.requesterEmail, pat),
          like(tickets.assetTag, pat),
          like(tickets.assetName, pat),
          Number.isInteger(asNum) && asNum > 0 ? eq(tickets.id, asNum) : sql`0`,
        )!,
      );
    }
    const isClosedView = f.view === "resolved" || f.view === "all";
    const rows = db
      .select()
      .from(tickets)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(...(isClosedView ? [desc(tickets.updatedAt)] : [PRIORITY_ORDER, asc(tickets.createdAt)]))
      .limit(Math.min(500, Math.max(1, Math.trunc(f.limit ?? 100))))
      .all();
    return withAssignee(rows);
  },
  get(id: number): TicketWithAssignee | undefined {
    const t = db.select().from(tickets).where(eq(tickets.id, id)).get();
    return t ? withAssignee([t])[0] : undefined;
  },
  raw: (id: number): Ticket | undefined => db.select().from(tickets).where(eq(tickets.id, id)).get(),
  decorate: (t: Ticket) => withAssignee([t])[0],
  create(data: Partial<Ticket> & Pick<Ticket, "subject" | "requesterEmail">): Ticket {
    const ts = data.createdAt ?? now();
    const made = db
      .insert(tickets)
      .values({
        ...data,
        requesterEmail: data.requesterEmail.toLowerCase(),
        accessKey: crypto.randomBytes(18).toString("base64url"),
        createdAt: ts,
        updatedAt: ts,
      } as typeof tickets.$inferInsert)
      .returning()
      .get();
    emit("ticket.created", { ticketId: made.id });
    return made;
  },
  /** Agent with the fewest open tickets (Freshservice load-balanced assignment). */
  /** Active agent with the fewest open tickets, optionally limited to a team's members. */
  leastLoadedAgent(among?: number[]): number | null {
    if (among && !among.length) return null;
    const only = among ? `AND u.id IN (${among.map(() => "?").join(",")})` : "";
    const row = sqlite
      .prepare(
        `SELECT u.id FROM users u
         LEFT JOIN tickets t ON t.assignee_id = u.id AND t.status IN ('new','open','pending')
         WHERE u.active = 1 ${only} GROUP BY u.id ORDER BY COUNT(t.id) ASC, u.id ASC LIMIT 1`,
      )
      .get(...(among ?? [])) as { id: number } | undefined;
    return row?.id ?? null;
  },
  /** Open tickets whose SLA needs a warning or breach notification. */
  slaCandidates(): Ticket[] {
    const soon = new Date(Date.now() + getSettings().slaWarnMinutes * 60000).toISOString();
    return db
      .select()
      .from(tickets)
      .where(
        and(
          inArray(tickets.status, ["new", "open"]),
          or(
            and(isNull(tickets.firstResponseAt), sql`${tickets.firstResponseDue} <= ${soon}`),
            sql`${tickets.resolutionDue} <= ${soon}`,
          ),
          or(eq(tickets.slaWarned, false), eq(tickets.slaBreachNotified, false)),
        ),
      )
      .all();
  },
  update(id: number, patch: Partial<Ticket>): Ticket | undefined {
    const before = db.select().from(tickets).where(eq(tickets.id, id)).get();
    const after = db
      .update(tickets)
      .set({ ...patch, updatedAt: now() })
      .where(eq(tickets.id, id))
      .returning()
      .get();
    if (before && after) {
      if (before.status !== after.status) emit("ticket.status_changed", { ticketId: id, from: before.status, to: after.status });
      if ((before.assigneeId ?? null) !== (after.assigneeId ?? null)) emit("ticket.assigned", { ticketId: id, from: before.assigneeId ?? null, to: after.assigneeId ?? null });
      if (before.priority !== after.priority) emit("ticket.priority_changed", { ticketId: id, from: before.priority, to: after.priority });
    }
    return after;
  },
  stats(userId: number, hide: number[] = []) {
    // Counters are re-used while nothing has been written and for at most 5 seconds (SLA and snooze counts depend on the clock)
    const ck = `${userId}:${hide.length}:${hide.length ? hide.reduce((a, b) => a + b, 0) : 0}`;
    const wc = (sqlite.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const hit = statsCache.get(ck);
    if (hit && hit.wc === wc && Date.now() - hit.at < 5000) return hit.value;
    const value = this.statsFresh(userId, hide);
    if (statsCache.size > 200) statsCache.clear();
    statsCache.set(ck, { wc, at: Date.now(), value });
    return value;
  },
  statsFresh(userId: number, hide: number[] = []) {
    const nh = hide.length ? ` AND tickets.id NOT IN (${hide.map((n) => Math.trunc(n)).join(",")})` : "";
    const row = sqlite
      .prepare(
        `SELECT
          SUM(CASE WHEN status IN ('new','open','pending') THEN 1 ELSE 0 END) AS open,
          SUM(CASE WHEN status IN ('new','open','pending') AND assignee_id IS NULL THEN 1 ELSE 0 END) AS unassigned,
          SUM(CASE WHEN status IN ('new','open','pending') AND assignee_id = ? THEN 1 ELSE 0 END) AS mine,
          SUM(CASE WHEN status IN ('new','open','pending') AND priority IN ('critical','high') THEN 1 ELSE 0 END) AS urgent,
          SUM(CASE WHEN resolved_at >= ? THEN 1 ELSE 0 END) AS resolvedWeek,
          SUM(CASE WHEN status IN ('new','open','pending') AND (
              (first_response_at IS NULL AND first_response_due <= ?) OR
              (status != 'pending' AND resolution_due <= ?)) THEN 1 ELSE 0 END) AS breaching
        FROM tickets WHERE NOT EXISTS (SELECT 1 FROM ticket_snoozes s WHERE s.ticket_id = tickets.id AND (s.until_date IS NULL OR s.until_date > ?))${nh}`,
      )
      .get(userId, new Date(Date.now() - 7 * 864e5).toISOString(), ...Array(2).fill(new Date(Date.now() + getSettings().slaWarnMinutes * 60000).toISOString()), wakeDay()) as Record<string, number | null>;
    const snoozedCount = (sqlite.prepare("SELECT COUNT(*) c FROM ticket_snoozes s JOIN tickets t ON t.id=s.ticket_id WHERE t.status IN ('new','open','pending') AND (s.until_date IS NULL OR s.until_date > ?)" + nh.replace(/tickets\.id/g, "t.id")).get(wakeDay()) as { c: number }).c;
    return {
      open: row.open ?? 0,
      unassigned: row.unassigned ?? 0,
      mine: row.mine ?? 0,
      urgent: row.urgent ?? 0,
      resolvedWeek: row.resolvedWeek ?? 0,
      breaching: row.breaching ?? 0,
      snoozed: snoozedCount,
      watching: (sqlite.prepare("SELECT COUNT(*) c FROM ticket_watchers w JOIN tickets t ON t.id=w.ticket_id WHERE w.user_id=? AND t.status IN ('new','open','pending')" + nh.replace(/tickets\.id/g, "t.id")).get(userId) as { c: number }).c,
      myTeams: (() => {
        const mine = getSettings().supportTeams.filter((t) => t.members.includes(userId)).map((t) => t.name);
        if (!mine.length) return 0;
        const r = sqlite
          .prepare(`SELECT COUNT(*) AS c FROM tickets WHERE status IN ('new','open','pending') AND team IN (${mine.map(() => "?").join(",")}) AND NOT EXISTS (SELECT 1 FROM ticket_snoozes s WHERE s.ticket_id = tickets.id AND (s.until_date IS NULL OR s.until_date > ?))${nh}`)
          .get(...mine, wakeDay()) as { c: number };
        return r.c;
      })(),
    };
  },
  report(days: number) {
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const q = (sqlText: string, ...args: unknown[]) => sqlite.prepare(sqlText).all(...args) as any[];
    const one = (sqlText: string, ...args: unknown[]) => sqlite.prepare(sqlText).get(...args) as any;
    const created = one(`SELECT COUNT(*) AS c FROM tickets WHERE merged_into IS NULL AND created_at >= ?`, since).c as number;
    const resolved = one(`SELECT COUNT(*) AS c FROM tickets WHERE merged_into IS NULL AND resolved_at >= ?`, since).c as number;
    const resp = one(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN first_response_at <= first_response_due THEN 1 ELSE 0 END) AS met,
         AVG((julianday(first_response_at) - julianday(created_at)) * 1440) AS avgMins
       FROM tickets WHERE merged_into IS NULL AND created_at >= ? AND first_response_at IS NOT NULL AND first_response_due IS NOT NULL`,
      since,
    );
    const resol = one(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN resolved_at <= resolution_due THEN 1 ELSE 0 END) AS met,
         AVG((julianday(resolved_at) - julianday(created_at)) * 24) AS avgHours
       FROM tickets WHERE merged_into IS NULL AND resolved_at >= ? AND resolution_due IS NOT NULL`,
      since,
    );
    const csat = one(
      `SELECT COUNT(csat) AS total, SUM(CASE WHEN csat = 1 THEN 1 ELSE 0 END) AS good FROM tickets WHERE merged_into IS NULL AND resolved_at >= ?`,
      since,
    );
    const minutes = one(`SELECT COALESCE(SUM(minutes),0) AS m FROM comments WHERE created_at >= ?`, since).m as number;
    const merged = one(`SELECT COUNT(*) AS c FROM tickets WHERE merged_at >= ?`, since).c as number;
    return {
      days,
      merged,
      created,
      resolved,
      minutesLogged: minutes,
      responseSla: { total: resp.total ?? 0, met: resp.met ?? 0, avgMinutes: resp.avgMins ?? null },
      resolutionSla: { total: resol.total ?? 0, met: resol.met ?? 0, avgHours: resol.avgHours ?? null },
      csat: { total: csat.total ?? 0, good: csat.good ?? 0 },
      byTeam: q(`SELECT CASE team WHEN '' THEN 'No team' ELSE team END AS name, COUNT(*) AS count FROM tickets WHERE merged_into IS NULL AND created_at >= ? GROUP BY team ORDER BY count DESC`, since),
      byCategory: q(`SELECT category AS name, COUNT(*) AS count FROM tickets WHERE merged_into IS NULL AND created_at >= ? GROUP BY category ORDER BY count DESC`, since),
      byPriority: q(`SELECT priority AS name, COUNT(*) AS count FROM tickets WHERE merged_into IS NULL AND created_at >= ? GROUP BY priority`, since),
      bySource: q(`SELECT source AS name, COUNT(*) AS count FROM tickets WHERE merged_into IS NULL AND created_at >= ? GROUP BY source ORDER BY count DESC`, since),
      byAgent: q(
        `SELECT COALESCE(u.name, 'Unassigned') AS name, COUNT(*) AS count FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id
         WHERE t.merged_into IS NULL AND t.resolved_at >= ? GROUP BY t.assignee_id ORDER BY count DESC`,
        since,
      ),
      topAssets: q(
        `SELECT asset_id AS id, asset_tag AS tag, asset_name AS name, COUNT(*) AS count FROM tickets
         WHERE merged_into IS NULL AND created_at >= ? AND asset_id IS NOT NULL GROUP BY asset_id ORDER BY count DESC LIMIT 8`,
        since,
      ),
      daily: q(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count FROM tickets WHERE merged_into IS NULL AND created_at >= ? GROUP BY day ORDER BY day`,
        since,
      ),
    };
  },
  countsByAsset(assetIds: number[]) {
    if (!assetIds.length) return new Map<number, { open: number; total: number }>();
    const rows = sqlite
      .prepare(
        `SELECT asset_id AS id, COUNT(*) AS total,
          SUM(CASE WHEN status IN ('new','open','pending') THEN 1 ELSE 0 END) AS open
         FROM tickets WHERE asset_id IN (${assetIds.map(() => "?").join(",")}) GROUP BY asset_id`,
      )
      .all(...assetIds) as { id: number; total: number; open: number }[];
    return new Map(rows.map((r) => [r.id, { open: r.open, total: r.total }]));
  },
};

// ---------- Comments ----------
export const commentStore = {
  list: (ticketId: number): Comment[] =>
    db.select().from(comments).where(eq(comments.ticketId, ticketId)).orderBy(asc(comments.createdAt), asc(comments.id)).all(),
  add: (c: Omit<Comment, "id" | "createdAt" | "mergedFrom" | "mergeCopy"> & Partial<Pick<Comment, "mergedFrom" | "mergeCopy">>): Comment => {
    const made = db.insert(comments).values({ ...c, createdAt: now() }).returning().get();
    if (made.kind !== "system") emit("ticket.commented", { ticketId: made.ticketId, kind: made.kind, author: made.authorName });
    return made;
  },
};

export const cannedStore = {
  list: (): CannedResponse[] => db.select().from(cannedResponses).orderBy(asc(cannedResponses.title)).all(),
  create: (c: { title: string; body: string }) => db.insert(cannedResponses).values(c).returning().get(),
  update: (id: number, c: { title: string; body: string }) =>
    db.update(cannedResponses).set(c).where(eq(cannedResponses.id, id)).returning().get(),
  remove: (id: number) => db.delete(cannedResponses).where(eq(cannedResponses.id, id)).run(),
};

export const rawDb = sqlite;
