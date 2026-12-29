import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "node:http";
import crypto from "node:crypto";
import {registerEntra,entraReady} from "./entra";
import {registerWorkspace,supportUrl,intuneReady} from "./workspace-features";
import { registerWallboard } from "./wallboard";
import { registerUptime } from "./uptime";
import { loadMailConfig, registerMailConfig } from "./mail-config";
import { loadIdentityConfig, registerIdentityConfig } from "./identity-config";
import { registerTags, setTags } from "./tags";
import { registerFields, checkFields, saveFields, valuesByKey } from "./fields";
import { registerFamily, assertCanClose, familyCounts } from "./family";
import { registerWebhooks } from "./webhooks";
import { registerAlerts } from "./alerts";
import { registerViews } from "./views";
import { registerIntuneActions } from "./intune-actions";
import { registerApiV1 } from "./apiv1";
import { tagsFor, cleanTag } from "./tags";
import { visibilityGuard, registerVisibility, hiddenIds, teamRestricted, canSeeUser } from "./visibility";
import { registerAccessControl, enforceAccess, accessFor, roleExists } from "./access-control";
import { registerMaintenance, applyEndedWindows, slaPausedByMaintenance } from "./maintenance";
import { createEmailWorker, type MailReceipt, type MailFile } from "./email-intake";
import { imapSelected } from "./imap-intake";
import { registerAttachments, saveAttachment, portalAttachmentList } from "./attachments";
import { audit, registerAudit } from "./audit";
import { registerMfa, enforceMfa, mfaEnabled, verifyCode, mfaSetupRequired } from "./mfa";
import { registerAccess } from "./access";
import { registerOperations } from "./operations";
import { mailReady, mailbox, mailLog } from "./mailer";
import { mailCreated, mailReply, mailResolved, taggedTicket, stripQuoted } from "./requester-mail";
import { sqlite, apiKeyMatches, hashApiKey, secretsUnreadable } from "./storage";
import { registerProcurement } from "./procurement";
import { registerAutomation, applyRules, pageOnCall, supervisorNotice } from "./automation";
import { registerHandoff } from "./handoff";
import { registerManager } from "./manager";
import { registerCouncil } from "./council";
import { registerAi } from "./ai";
import { registerReview } from "./review";
import { registerHealth } from "./health";
import { registerOutages } from "./outages";
import { registerRelated } from "./related";
import { registerDiagnostics } from "./diagnostics";
import { registerKnowledge, kbTeamsReply } from "./knowledge";
import { registerGovernance } from "./governance";
import { registerItarianImport } from "./itarian-import";
import { registerPush, pushTo, pushToWatchers } from "./push";
import { registerSnooze, clearSnooze, snoozeFor } from "./snooze";
import { registerAssetLife } from "./assetlife";
import { registerItsm } from "./itsm";
import { registerClients, separateClients, clientByKey, clientKey, clientOfEmail } from "./clients";
import { registerPlanning, seedPlanningDemo } from "./planning";
import { registerQuotes } from "./quotes";
import { registerApprovers } from "./approvers";
import { registerWatchers, isCc, ccName } from "./watchers";
import { registerPublicSafety } from "./publicsafety";
import { registerTechServices, servicesForAsset } from "./tech-services";
import { registerTechExpiries } from "./tech-expiries";
import { registerDocuments } from "./documents";
import { registerSharePoint } from "./sharepoint";
import { registerTemplates, buildFromTemplate, templateInput } from "./templates";
import { registerRegistration } from "./registration";
import { accountOf, mustRegister, mustSignIn } from "./accounts";
import { registerRequester, requesterEmailOf, requesterProfile } from "./requester";
import { registerMerge, lockMerged, mergeInfo, portalComments, mainTicket } from "./merge";
import { registerWorkflows, startWorkflow, assertStartable, openTaskCount, seedDemoWorkflow } from "./workflows";
import { z } from "zod";
import {
  userStore,
  sessionStore,
  ticketStore,
  commentStore,
  cannedStore,
  getSettings,
  saveSettings,
  verifyPassword,
  hashPassword,
  toPublicUser,
  now,
  type TicketFilter,
} from "./storage";
import { snipeit, snipeConfigured, SnipeError } from "./snipeit";
import { notifyTeams, sendTeamsTest, sendTeamChannelTest, verifyOutgoingSignature, cleanTeamsText, teamsReply, ticketUrl } from "./teams";
import { initialDueDates, slaTransition, slaStates, planFor } from "./sla";
import { registerSlaPolicies, recordPolicy } from "./sla-policies";
import { seedIfEmpty } from "./seed";
import {
  createTicketSchema,
  portalTicketSchema,
  apiTicketSchema,
  updateTicketSchema,
  createCommentSchema,
  portalReplySchema,
  csatSchema,
  cannedSchema,
  loginSchema,
  createUserSchema,
  updateUserSchema,
  settingsSchema,
  type User,
  type Ticket,
  type AppSettings,
  type SettingsView,
  type WorkflowPerson,
} from "@shared/schema";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
      sessionToken?: string;
    }
  }
}

const COOKIE = "hd_session";

function readCookie(req: Request, name: string) {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function bearer(req: Request) {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : undefined;
}

function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = bearer(req) || readCookie(req, "__Host-" + COOKIE) || readCookie(req, COOKIE);
  if (token) {
    const u = sessionStore.resolve(token);
    if (u) {
      req.user = u;
      req.sessionToken = token;
    }
  }
  next();
}

function requireAgent(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ message: "Sign in required" });
  next();
}
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ message: "Sign in required" });
  if (req.user.role !== "admin") return res.status(403).json({ message: "Admins only" });
  next();
}

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown, res: Response): z.infer<T> | undefined {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    res.status(400).json({ message: first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input" });
    return undefined;
  }
  return r.data;
}

/** Tiny in-memory fixed-window rate limiter. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string) => {
    const t = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < t) {
      hits.set(key, { n: 1, reset: t + windowMs });
      return true;
    }
    h.n++;
    return h.n <= max;
  };
}
const loginLimit = limiter(10, 15 * 60000);
const accountLimit = limiter(8, 15 * 60000);
const portalLimit = limiter(10, 60 * 60000);
const lookupLimit = limiter(30, 15 * 60000);
// Alert senders: 120 a minute for each sender, and 60 a minute for each address that sends to the receiver
const reportCache = new Map<number, { at: number; value: unknown }>();
// ALERT_PER_SENDER_PER_MINUTE and ALERT_PER_ADDRESS_PER_MINUTE raise or lower these
const alertSrcLimit = limiter(Number(process.env.ALERT_PER_SENDER_PER_MINUTE) || 120, 60000), alertIpLimit = limiter(Number(process.env.ALERT_PER_ADDRESS_PER_MINUTE) || 300, 60000);
const alertLimit = (k: string) => (k.startsWith("alert-src:") ? alertSrcLimit(k) : alertIpLimit(k));

const id = (req: Request) => Number(req.params.id);
const ipOf = (req: Request) => req.ip || req.socket.remoteAddress || "unknown";

function settingsView(s: AppSettings): SettingsView {
  const { snipeitToken, teamsOutgoingSecret, apiKey, teamsWebhookUrl, teamChannels, ...rest } = s;
  const teamChannelHints: Record<string, string> = {};
  for (const [team, url] of Object.entries(teamChannels ?? {})) {
    if (!url) continue;
    try {
      teamChannelHints[team] = new URL(url).host;
    } catch {
      teamChannelHints[team] = "saved";
    }
  }
  let hint = "";
  try {
    hint = teamsWebhookUrl ? new URL(teamsWebhookUrl).host : "";
  } catch {
    hint = "saved";
  }
  return {
    ...rest,
    snipeitTokenSet: Boolean(snipeitToken),
    teamsOutgoingSecretSet: Boolean(teamsOutgoingSecret),
    apiKeySet: Boolean(apiKey),
    teamsWebhookUrlSet: Boolean(teamsWebhookUrl),
    teamsWebhookUrlHint: hint,
    teamChannelHints,
    secretsUnreadable: secretsUnreadable(),
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------
// Ticket service: shared by agents, portal, Teams, and the external API
// ---------------------------------------------------------------------------
type Actor = { id: number | null; name: string };

/** Team for a new ticket: explicit choice, then category routing, then the default team. */
function pickTeam(category: string, explicit?: string): string {
  const s = getSettings();
  const names = s.supportTeams.map((t) => t.name);
  if (explicit) {
    if (!names.includes(explicit)) throw Object.assign(new Error("Unknown support team"), { status: 400 });
    return explicit;
  }
  const routed = s.categoryTeams[category];
  if (routed && names.includes(routed)) return routed;
  return names.includes(s.defaultTeam) ? s.defaultTeam : names[0] ?? "";
}

function pickAssignee(category: string, team: string, explicit: number | null | undefined): number | null {
  if (explicit) return explicit;
  const s = getSettings();
  // A restricted team's tickets may only go to that team's members
  const only = teamRestricted(team) ? s.supportTeams.find((t) => t.name === team)?.members ?? [] : null;
  const byCat = s.categoryAssignees[category];
  if (byCat && userStore.get(byCat)?.active && (!only || only.includes(byCat))) return byCat;
  if (only) return s.assignmentMode === "load_balanced" && only.length ? ticketStore.leastLoadedAgent(only) : null;
  if (s.assignmentMode === "load_balanced") {
    // Prefer the team's members; fall back to everyone if the team has no active members
    const members = s.supportTeams.find((t) => t.name === team)?.members ?? [];
    return ticketStore.leastLoadedAgent(members.length ? members : undefined) ?? ticketStore.leastLoadedAgent();
  }
  return null;
}

/** Department must come from the managed list (case-insensitive match is normalized). */
function normalizeDepartment(value: string | undefined, required: boolean): string {
  const v = (value ?? "").trim();
  if (!v) {
    if (required) throw Object.assign(new Error("department: Choose a department"), { status: 400 });
    return "";
  }
  const hit = getSettings().departments.find((d) => d.toLowerCase() === v.toLowerCase());
  if (!hit) throw Object.assign(new Error("department: Choose a department from the list"), { status: 400 });
  return hit;
}

async function createTicketFlow(
  input: {
    subject: string;
    description: string;
    priority: string;
    type: string;
    category: string;
    requesterName: string;
    requesterEmail: string;
    phone?:string; department?:string; workShift?:string;
    team?: string;
    assigneeId?: number | null;
    assetId?: number | null;
    assetTag?: string | null;
    assetName?: string | null;
  },
  source: string,
  actor: Actor,
  mail?: MailReceipt,
) {
  const s = getSettings();
  // Resolve asset details from Snipe-IT when only an id or tag is supplied
  let { assetId, assetTag, assetName } = input;
  if (snipeConfigured() && (assetId || assetTag) && !(assetId && assetTag && assetName)) {
    try {
      const a = assetId ? await snipeit.getAsset(assetId) : await snipeit.getAssetByTag(assetTag!);
      if (a) ({ id: assetId, assetTag, name: assetName } = { id: a.id, assetTag: a.assetTag, name: a.name });
    } catch {
      /* keep what we were given */
    }
  }
  const category = s.categories.includes(input.category) ? input.category : s.categories[s.categories.length - 1];
  // Forms must use the managed department list; API, Teams and email keep whatever they send
  const strict = source === "portal" || source === "agent";
  const department = strict
    ? normalizeDepartment(input.department, true)
    : getSettings().departments.find((d) => d.toLowerCase() === (input.department ?? "").trim().toLowerCase()) ?? (input.department || clientOfEmail(input.requesterEmail) || "");
  const team = pickTeam(category, input.team);
  const assigneeId = pickAssignee(category, team, input.assigneeId);
  const created = new Date();
  const slaCtx = { category, team, department, type: input.type };
  const due = initialDueDates(input.priority, created, s, slaCtx);
  const saved = sqlite.transaction(() => {
    if(mail) {
      const existing=sqlite.prepare("SELECT ticket_id FROM email_receipts WHERE mailbox=? AND message_key=?").get(mail.mailbox,mail.key) as {ticket_id:number}|undefined;
      if(existing)return {t:ticketStore.raw(existing.ticket_id)!,duplicate:true};
    }
    const t = ticketStore.create({
    subject: input.subject,
    description: input.description,
    priority: input.priority,
    type: input.type,
    category,
    requesterName: input.requesterName,
    requesterEmail: input.requesterEmail,
    phone: input.phone||"", department, workShift:input.workShift||"",
    team,
    assigneeId,
    assetId: assetId ?? null,
    assetTag: assetTag ?? null,
    assetName: assetName ?? null,
    status: assigneeId ? "open" : "new",
    source,
    firstResponseDue: due.firstResponseDue,
    resolutionDue: due.resolutionDue,
    createdAt: created.toISOString(),
  });
  commentStore.add({
    ticketId: t.id,
    kind: "system",
    authorId: actor.id,
    authorName: actor.name,
    body: `Ticket created via ${source}${assigneeId && !input.assigneeId ? ` and auto-assigned to ${userStore.get(assigneeId)?.name}` : ""}`,
    minutes: 0,
  });
    recordPolicy(t.id, planFor(s, slaCtx).policy);
    if(mail) sqlite.prepare("INSERT INTO email_receipts VALUES(?,?,?)").run(mail.mailbox,mail.key,t.id);
    return {t,duplicate:false};
  }).immediate();
  const {t,duplicate}=saved;
  if (!duplicate) { try { applyRules(t.id, "created"); pageOnCall(t.id); } catch (e) { console.warn("[automation]", (e as Error).message); } }
  const full = ticketStore.get(t.id)!;
  if (!duplicate && full.assigneeId && full.assigneeId !== actor.id) pushTo(full.assigneeId, { title: `New ticket #${full.id}`, body: full.subject, url: `./#/tickets/${full.id}`, tag: `ticket-${full.id}` }, "assigned");
  if(!duplicate) mailCreated(ticketStore.raw(t.id)!);
  if(!duplicate) notifyTeams(full, source==="email"?"email_created":"created", { actor: source === "portal" || source==="email" ? undefined : actor.name, snippet: source==="email"?"":undefined });
  if (!duplicate && t.assetId) {
    void snipeit.addAssetNote(t.assetId, `Help desk ticket #${t.id} opened: ${t.subject}${ticketUrl(t.id) ? ` (${ticketUrl(t.id)})` : ""}`);
  }
  return { ticket: full, accessKey: t.accessKey, duplicate };
}

/**
 * Email intake. A reply whose subject has [Ticket #N] from that ticket's requester is added to the
 * ticket (or its main ticket after a merge) instead of opening a new one. Closed tickets get a
 * linked follow-up ticket. Attachments are saved to the ticket.
 */
async function emailIntake(input: Parameters<typeof createTicketFlow>[0], receipt: MailReceipt, files: () => Promise<MailFile[]>) {
  const name = input.requesterName || input.requesterEmail;
  const saveFiles = async (ticketId: number, origin: number) => {
    for (const f of await files()) {
      try {
        saveAttachment({ ticketId, origin, name: f.name, bytes: f.bytes, shared: true, uploadedBy: null, uploaderName: name });
      } catch (e) {
        commentStore.add({ ticketId, kind: "system", authorId: null, authorName: "Email intake", body: `Skipped attachment ${f.name}: ${(e as Error).message}`, minutes: 0 });
      }
    }
  };
  const tagged = taggedTicket(input.subject);
  const t = tagged ? ticketStore.raw(tagged) : undefined;
  const sender = input.requesterEmail.toLowerCase();
  if (t) {
    const main = mainTicket(t);
    const cc = isCc(main.id, sender);
    const allowed = cc || [t.requesterEmail, main.requesterEmail].some((e) => e && e.toLowerCase() === sender);
    if (allowed && main.status !== "closed") {
      const body = stripQuoted(input.description) || "(The email reply had no new text.)";
      const added = sqlite.transaction(() => {
        if (sqlite.prepare("SELECT 1 FROM email_receipts WHERE mailbox=? AND message_key=?").get(receipt.mailbox, receipt.key)) return false;
        commentStore.add({ ticketId: main.id, kind: "reply", authorId: null, authorName: cc ? `${ccName(main.id, sender)} (CC)` : name, body, minutes: 0, mergedFrom: main.id === t.id ? null : t.id });
        sqlite.prepare("INSERT INTO email_receipts VALUES(?,?,?)").run(receipt.mailbox, receipt.key, main.id);
        return true;
      }).immediate();
      if (!added) return;
      await saveFiles(main.id, t.id);
      if (["pending", "resolved"].includes(main.status)) updateTicketFlow(main.id, { status: "open" }, { id: null, name });
      else ticketStore.update(main.id, {});
      notifyTeams(ticketStore.get(main.id)!, "reply", { actor: name, snippet: body });
      return;
    }
    if (allowed) {
      input = {
        ...input,
        subject: `Follow-up to #${main.id}: ${input.subject.replace(/\[Ticket #\d+\]/i, "").replace(/^\s*(re|fw|fwd):\s*/i, "").trim()}`.slice(0, 200),
        description: `Follow-up to closed ticket #${main.id}.\n\n${stripQuoted(input.description)}`,
      };
    }
  }
  if (receipt.team && !input.team && getSettings().supportTeams.some((x) => x.name === receipt.team)) input = { ...input, team: receipt.team };
  const r = await createTicketFlow(input, "email", { id: null, name: "Email intake" }, receipt);
  if (!r.duplicate) await saveFiles(r.ticket.id, r.ticket.id);
}

function describeChange(field: string, before: unknown, after: unknown) {
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));
  return `${field}: ${show(before)} \u2192 ${show(after)}`;
}

function updateTicketFlow(ticketId: number, patch: z.infer<typeof updateTicketSchema>, actor: Actor, opts: { resolvedNote?: string; quiet?: boolean } = {}) {
  const before = ticketStore.raw(ticketId);
  if (!before) return undefined;
  if (before.mergedInto) {
    throw Object.assign(new Error(`Ticket #${before.id} was merged into #${before.mergedInto}. Work it there.`), { status: 409 });
  }
  const s = getSettings();
  const next: Partial<Ticket> = {};
  const changes: string[] = [];

  for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
    const v = patch[key];
    if (v === undefined) continue;
    if ((before as any)[key] === v) continue;
    (next as any)[key] = v;
  }
  if (next.assigneeId) {
    const u = userStore.get(next.assigneeId);
    if (!u || !u.active) throw Object.assign(new Error("That agent does not exist or is inactive"), { status: 400 });
    if (!canSeeUser(next.assigneeId, ticketId)) throw Object.assign(new Error("assigneeId: That person is not allowed to see this ticket. Choose someone on the team or with CJIS clearance"), { status: 400 });
  }
  if (next.category && !s.categories.includes(next.category)) {
    throw Object.assign(new Error("Unknown category"), { status: 400 });
  }
  if (next.team && !s.supportTeams.some((t) => t.name === next.team)) {
    throw Object.assign(new Error("Unknown support team"), { status: 400 });
  }
  if (next.department !== undefined) next.department = normalizeDepartment(next.department, true);
  if (!Object.keys(next).length) return ticketStore.get(ticketId);

  if (next.status && ["resolved", "closed"].includes(next.status) && !["resolved", "closed"].includes(before.status)) assertCanClose(ticketId);
  const status = next.status ?? before.status;
  const priority = next.priority ?? before.priority;
  Object.assign(next, slaTransition(before, { status, priority, category: next.category, team: next.team, department: next.department, type: next.type }, s));
  const slaAfter = { category: next.category ?? before.category, team: next.team ?? before.team, department: next.department ?? before.department, type: next.type ?? before.type };
  if (next.category !== undefined || next.team !== undefined || next.department !== undefined || next.type !== undefined) recordPolicy(ticketId, planFor(s, slaAfter).policy);

  if (next.status) {
    const closing = ["resolved", "closed"].includes(next.status);
    const wasClosed = ["resolved", "closed"].includes(before.status);
    if (closing && !wasClosed) next.resolvedAt = now();
    if (!closing && wasClosed) {
      next.resolvedAt = null;
      next.csat = null;
      next.csatComment = null;
    }
  }
  // Assigning a "new" ticket moves it to open, like most help desks
  if (next.assigneeId && before.status === "new" && !patch.status) next.status = "open";

  if (next.status) changes.push(describeChange("Status", cap(before.status), cap(next.status)));
  if (next.priority) changes.push(describeChange("Priority", cap(before.priority), cap(next.priority)));
  if (next.type) changes.push(describeChange("Type", before.type, next.type));
  if (next.category) changes.push(describeChange("Category", before.category, next.category));
  if (next.team) changes.push(describeChange("Team", before.team, next.team));
  if (next.subject) changes.push("Subject updated");
  if (next.description !== undefined) changes.push("Description updated");
  if (next.assigneeId && next.assigneeId !== actor.id) pushTo(next.assigneeId, { title: `Assigned to you: #${ticketId}`, body: next.subject ?? before.subject, url: `./#/tickets/${ticketId}`, tag: `ticket-${ticketId}` }, "assigned");
  if ("assigneeId" in next)
    changes.push(
      describeChange(
        "Assignee",
        before.assigneeId ? userStore.get(before.assigneeId)?.name : "Unassigned",
        next.assigneeId ? userStore.get(next.assigneeId)?.name : "Unassigned",
      ),
    );
  if ("assetId" in next || "assetTag" in next)
    changes.push(describeChange("Asset", before.assetTag, next.assetTag ?? null));
  if (next.requesterEmail !== undefined || next.requesterName !== undefined) changes.push("Requester updated");
  if (next.phone !== undefined || next.department !== undefined || next.workShift !== undefined) changes.push("Contact and scheduling updated");

  const updated = ticketStore.update(ticketId, next)!;
  if (changes.length) {
    commentStore.add({ ticketId, kind: "system", authorId: actor.id, authorName: actor.name, body: changes.join("\n"), minutes: 0 });
  }
  const full = ticketStore.get(ticketId)!;
  if ("assigneeId" in next && next.assigneeId) notifyTeams(full, "assigned", { actor: actor.name });
  if (next.status === "resolved" || next.status === "closed") clearSnooze(ticketId);
  if (next.status === "resolved" && before.status !== "resolved") {
    notifyTeams(full, "resolved", { actor: actor.name });
    if (!opts.quiet) mailResolved(ticketId, opts.resolvedNote);
    if (updated.assetId) void snipeit.addAssetNote(updated.assetId, `Help desk ticket #${ticketId} resolved: ${updated.subject}`);
  }
  if (next.assetId && next.assetId !== before.assetId) {
    void snipeit.addAssetNote(next.assetId, `Linked to help desk ticket #${ticketId}: ${updated.subject}`);
  }
  return full;
}

// ---------------------------------------------------------------------------
// Presence for collision detection (Freshservice / FreeScout style)
// ---------------------------------------------------------------------------
const presence = new Map<number, Map<number, { name: string; at: number; typing: boolean }>>();
function touchPresence(ticketId: number, u: User, typing: boolean) {
  const m = presence.get(ticketId) ?? new Map();
  m.set(u.id, { name: u.name, at: Date.now(), typing });
  presence.set(ticketId, m);
  const others: { name: string; typing: boolean }[] = [];
  m.forEach((v, k) => {
    if (Date.now() - v.at > 30000) m.delete(k);
    else if (k !== u.id) others.push({ name: v.name, typing: v.typing });
  });
  return others;
}

// ---------------------------------------------------------------------------
// SLA watcher: warns and escalates to Teams before and at breach
// ---------------------------------------------------------------------------
function runSlaWatcher() {
  const s = getSettings();
  try { applyEndedWindows(); } catch (e) { console.warn("[maintenance]", e); }
  // During a maintenance window that pauses SLA, no warnings or breach alerts go out.
  if (slaPausedByMaintenance()) { sessionStore.purgeExpired(); return; }
  for (const t of ticketStore.slaCandidates()) {
    const st = slaStates(t, s.slaWarnMinutes);
    const breached = st.responseSla === "breached" || st.resolutionSla === "breached";
    const warning = st.responseSla === "warning" || st.resolutionSla === "warning";
    const full = ticketStore.get(t.id)!;
    if (breached && !t.slaBreachNotified) {
      ticketStore.update(t.id, { slaBreachNotified: true, slaWarned: true });
      commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: "SLA", body: `SLA breached (${st.responseSla === "breached" ? "first response" : "resolution"})`, minutes: 0 });
      try { applyRules(t.id, "sla_breach"); supervisorNotice(t.id, st.responseSla === "breached" ? "First response target missed." : "Resolution target missed."); } catch (e) { console.warn("[automation]", (e as Error).message); }
      notifyTeams(full, "sla_breach", { snippet: st.responseSla === "breached" ? "First response target missed." : "Resolution target missed." });
    } else if (warning && !breached && !t.slaWarned) {
      ticketStore.update(t.id, { slaWarned: true });
      notifyTeams(full, "sla_warning", {
        snippet: `${st.responseSla === "warning" ? "First response" : "Resolution"} due within ${s.slaWarnMinutes} minutes.`,
      });
    }
  }
  sessionStore.purgeExpired();
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  app.set("trust proxy", process.env.TRUST_PROXY === "false" ? false : 1);
  seedIfEmpty();
  seedPlanningDemo();
  setInterval(runSlaWatcher, 60000).unref();
  setTimeout(runSlaWatcher, 5000).unref();

  app.use("/api", authenticate);
  app.use("/api", enforceMfa);
  app.use("/api", enforceAccess);
  app.use("/api", visibilityGuard);
  registerVisibility(app, requireAdmin);
  registerAccessControl(app, requireAdmin, requireAgent);
  loadMailConfig();
  loadIdentityConfig();
  // Extra intake mailboxes: EMAIL_EXTRA_MAILBOXES="gis@example.org:GIS,fleet@example.org:Fleet". They share the app credentials.
  // The workers are rebuilt when an admin saves email settings in the app.
  let email: ReturnType<typeof createEmailWorker>;
  let extraMail: ReturnType<typeof createEmailWorker>[] = [];
  const startMail = () => {
    email?.stop?.();
    extraMail.forEach((w) => w.stop?.());
    email = createEmailWorker((input, receipt, files) => emailIntake(input, receipt, files));
    email.start();
    extraMail = (imapSelected() ? "" : process.env.EMAIL_EXTRA_MAILBOXES || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 10).map((x) => {
      const i = x.lastIndexOf(":");
      const w = createEmailWorker((input, receipt, files) => emailIntake(input, receipt, files), { mailbox: i > 0 ? x.slice(0, i) : x, team: i > 0 ? x.slice(i + 1).trim() : "" });
      w.start();
      return w;
    });
  };
  startMail();
  registerMailConfig(app, requireAdmin, { restart: startMail });
  app.get("/api/settings/email-intake",requireAdmin,(_req,res)=>res.json({ ...email.status(), extra: extraMail.map((w) => ({ ...w.status(), team: w.team })) }));
  app.post("/api/settings/email-intake/check",requireAdmin,async(_req,res)=>{
    await Promise.all([email.run(), ...extraMail.map((w) => w.run())]);res.json({ ...email.status(), extra: extraMail.map((w) => ({ ...w.status(), team: w.team })) });
  });
  // Merged tickets are read-only; work continues on the main ticket
  app.use("/api/tickets/:id", lockMerged("/presence"));
  app.use("/api/v1/tickets/:id", lockMerged());
  registerMerge(app, requireAgent);
  registerAudit(app, requireAdmin);
  registerClients(app, requireAdmin);
  registerMfa(app, requireAgent, requireAdmin);
  registerAccess(app, requireAgent, requireAdmin, createTicketFlow);
  registerOperations(app, requireAgent, requireAdmin, {
    createTicket: createTicketFlow,
    updateTicket: (tid, patch, actor, opts) => updateTicketFlow(tid, patch as z.infer<typeof updateTicketSchema>, actor, opts),
  });
  app.get("/api/settings/mail", requireAdmin, (_req, res) => res.json({ ready: mailReady(), mailbox: mailbox(), log: mailLog(25) }));
  registerProcurement(app, requireAgent);
  registerWorkflows(app, requireAgent, requireAdmin, (ticketId, actor) => {
    const t = ticketStore.get(ticketId);
    if (t && !["resolved", "closed"].includes(t.status)) { try { updateTicketFlow(ticketId, { status: "resolved" }, actor); } catch (e) { console.warn("[workflow]", (e as Error).message); } }
  });
  seedDemoWorkflow();
  // Start a workflow right after a ticket is created. The template is validated before creation.
  const startAfterCreate = (ticketId: number, workflowId: number | null | undefined, actor: Actor, portal = false, person: WorkflowPerson | null = null) => {
    if (!workflowId) return;
    try {
      startWorkflow(ticketId, workflowId, actor, { portal, person });
    } catch (e) {
      commentStore.add({ ticketId, kind: "system", authorId: null, authorName: "Workflow", body: `Workflow could not start: ${(e as Error).message}`, minutes: 0 });
    }
  };
  registerKnowledge(app, requireAgent, requireAdmin);
  registerWorkspace(app,requireAgent,requireAdmin);
  registerTemplates(app, requireAgent, requireAdmin);
  registerTechServices(app, requireAgent, requireAdmin);
  registerTechExpiries(app, requireAgent, requireAdmin);
  registerDocuments(app, requireAgent, requireAdmin);
  registerSharePoint(app, requireAgent, requireAdmin);
  registerAutomation(app, requireAgent, requireAdmin);
  registerAssetLife(app, requireAgent);
  registerGovernance(app, requireAgent, requireAdmin);
  registerItarianImport(app, requireAdmin);
  registerPush(app, requireAgent);
  registerPlanning(app, requireAgent, requireAdmin);
  registerQuotes(app, requireAgent, requireAdmin);
  registerApprovers(app, requireAgent, requireAdmin);
  registerSnooze(app, requireAgent);
  registerWatchers(app, requireAgent);
  registerTags(app, requireAgent, requireAdmin);
  registerFields(app, requireAgent, requireAdmin);
  registerFamily(app, requireAgent, requireAdmin, { createTicket: (input, source, actor) => createTicketFlow(input, source, actor) });
  registerSlaPolicies(app, requireAgent, requireAdmin, audit as any);
  registerViews(app, requireAgent);
  registerIntuneActions(app, requireAgent, requireAdmin);
  registerWebhooks(app, requireAdmin);
  registerAlerts(app, requireAdmin, { createTicket: (input, source, actor) => createTicketFlow(input, source, actor), updateTicket: (tid, patch, actor, opts) => updateTicketFlow(tid, patch as z.infer<typeof updateTicketSchema>, actor, opts), limiter: (k) => alertLimit(k), ipOf });
  registerPublicSafety(app, requireAgent, requireAdmin);
  registerWallboard(app, requireAgent);
  registerUptime(app, requireAgent, requireAdmin, audit);
  registerItsm(app, requireAgent, requireAdmin, { updateTicket: (tid, patch, actor, opts) => updateTicketFlow(tid, patch as z.infer<typeof updateTicketSchema>, actor, opts) });
  registerRegistration(app, requireAdmin, ipOf);
  registerRequester(app, { limiter, ipOf });
  registerEntra(app);
  registerMaintenance(app, requireAgent, requireAdmin);
  registerHandoff(app, requireAgent);
  registerManager(app, requireAgent);
  registerCouncil(app, requireAgent);
  registerAi(app, requireAgent, requireAdmin);
  registerReview(app, requireAgent);
  registerOutages(app, requireAgent, requireAdmin);
  registerRelated(app, requireAgent);
  registerHealth(app, requireAdmin, () => [email, ...extraMail].filter(Boolean).map((w: any) => w.status()));
  registerDiagnostics(app, requireAgent, { limiter, ipOf });
  registerIdentityConfig(app, requireAdmin);
  app.get("/api/integrations/status",requireAgent,(_req,res)=>res.json({entra:entraReady(),intune:intuneReady(),support:!!supportUrl()}));

  app.get("/api/health", (_req, res) => res.json({ ok: true }));

  // ----- Public config (used by login + portal) -----
  app.get("/api/public/config", (req, res) => {
    const s = getSettings();
    // With separate clients the department list is a client list, so only staff get it
    const departments = s.separateClients && !req.user ? [] : s.departments;
    res.json({ appName: s.appName, portalEnabled: s.portalEnabled, snipeit: snipeConfigured(),entra:entraReady(), departments, separateClients: s.separateClients, emailLinks: mailReady() && !!s.publicUrl, requireSignIn: mustSignIn(), registration: s.requireRegistration, signInHelp: s.signInHelp, helpUrl: s.helpUrl });
  });

  // ----- Auth -----
  app.post("/api/auth/login", (req, res) => {
    if (!loginLimit(ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again in 15 minutes." });
    const body = parse(loginSchema.extend({ code: z.string().max(12).optional() }), req.body, res);
    if (!body) return;
    // Also limit per account, so guesses spread across many addresses still hit a wall.
    if (!accountLimit(body.email.toLowerCase())) return res.status(429).json({ message: "Too many attempts. Try again in 15 minutes." });
    const u = userStore.byEmail(body.email);
    if (!u || !u.active || !verifyPassword(body.password, u.passwordHash)) {
      audit({ id: u?.id ?? null, name: body.email }, "login.failed", "Wrong email or password", ipOf(req));
      return res.status(401).json({ message: "Email or password is incorrect" });
    }
    // With Microsoft sign-in set up, passwords can be limited to admins (emergency accounts)
    if (getSettings().passwordLogin === "admins" && entraReady() && u.role !== "admin") {
      audit(u, "login.blocked", "Password sign-in is limited to admins", ipOf(req));
      return res.status(403).json({ message: "Sign in with Microsoft instead. Password sign-in is limited to administrators." });
    }
    if (mfaEnabled(u.id)) {
      if (!body.code) return res.json({ mfaRequired: true });
      if (!verifyCode(u.id, body.code)) {
        audit(u, "login.failed", "Wrong two-step code", ipOf(req));
        return res.status(401).json({ message: "That code did not match. Try the newest code in your authenticator app.", mfaRequired: true });
      }
    }
    audit(u, "login", mfaEnabled(u.id) ? "Password and authenticator code" : "Password", ipOf(req));
    const { token, expiresAt } = sessionStore.create(u.id);
    // Over HTTPS use the __Host- prefix so hosts that filter cookie names keep the session.
    res.cookie(req.secure ? "__Host-" + COOKIE : COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure,
      expires: new Date(expiresAt),
      path: "/",
    });
    res.json({ token, user: toPublicUser(u) });
  });

  app.post("/api/auth/logout", (req, res) => {
    if (req.sessionToken) sessionStore.destroy(req.sessionToken);
    if (req.user) audit(req.user, "logout", "", ipOf(req));
    res.clearCookie(COOKIE, { path: "/" });
    res.clearCookie("__Host-" + COOKIE, { path: "/", secure: true });
    res.clearCookie("hd_profile",{path:"/"});
    res.clearCookie("__Host-hd_profile",{path:"/",secure:true});
    res.json({ ok: true });
  });

  app.get("/api/auth/me", (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not signed in" });
    res.json({ user: toPublicUser(req.user), access: accessFor(req.user.role), mfaSetupRequired: mfaSetupRequired(req), idleTimeoutMinutes: getSettings().idleTimeoutMinutes });
  });

  // ----- Agents (users) -----
  app.get("/api/users", requireAgent, (_req, res) => res.json(userStore.list()));

  app.post("/api/users", requireAdmin, (req, res) => {
    const body = parse(createUserSchema, req.body, res);
    if (!body) return;
    if (!roleExists(body.role)) return res.status(400).json({ message: "role: Choose one of the listed roles" });
    if (userStore.byEmail(body.email)) return res.status(409).json({ message: "That email is already in use" });
    const created = userStore.create(body);
    audit(req.user, "user.create", `${created.email} (${created.role})`, ipOf(req));
    res.status(201).json(toPublicUser(created));
  });

  app.patch("/api/users/:id", requireAdmin, (req, res) => {
    const body = parse(updateUserSchema, req.body, res);
    if (!body) return;
    const target = userStore.get(id(req));
    if (!target) return res.status(404).json({ message: "User not found" });
    if (body.role !== undefined && !roleExists(body.role)) return res.status(400).json({ message: "role: Choose one of the listed roles" });
    if (target.role === "admin" && (body.role !== undefined && body.role !== "admin" || body.active === false) && (sqlite.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id<>?").get(target.id) as { n: number }).n === 0) {
      return res.status(400).json({ message: "There must be at least one active admin" });
    }
    if (target.id === req.user!.id && (body.active === false || (body.role !== undefined && body.role !== "admin"))) {
      return res.status(400).json({ message: "You cannot demote or deactivate yourself" });
    }
    const { password, ...rest } = body;
    const patch: Partial<User> = { ...rest };
    if (password) {
      patch.passwordHash = hashPassword(password);
      sessionStore.destroyForUser(target.id);
    }
    if (body.active === false) sessionStore.destroyForUser(target.id);
    audit(req.user, "user.update", `${target.email}: ${Object.keys(body).map((k) => (k === "password" ? "password reset" : k)).join(", ")}`, ipOf(req));
    res.json(toPublicUser(userStore.update(target.id, patch)!));
  });

  app.post("/api/account/password", requireAgent, (req, res) => {
    const body = parse(z.object({ current: z.string(), next: z.string().min(10, "Use at least 10 characters") }), req.body, res);
    if (!body) return;
    if (!verifyPassword(body.current, req.user!.passwordHash)) return res.status(400).json({ message: "Current password is incorrect" });
    userStore.update(req.user!.id, { passwordHash: hashPassword(body.next) });
    audit(req.user, "password.change", "", ipOf(req));
    res.json({ ok: true });
  });

  // ----- Tickets -----
  app.get("/api/stats", requireAgent, (req, res) => res.json({ ...ticketStore.stats(req.user!.id, hiddenIds(req.user)), teamTasks: openTaskCount(req.user!.id) }));

  app.get("/api/tickets", requireAgent, (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const f: TicketFilter = {
      view: (q.view as TicketFilter["view"]) || "open",
      q: q.q || undefined,
      priority: q.priority || undefined,
      type: q.type || undefined,
      category: q.category || undefined,
      tag: q.tag ? cleanTag(q.tag) : undefined,
      team: q.team || undefined,
      assetId: q.assetId ? Number(q.assetId) : undefined,
      requesterEmail: q.requester || undefined,
      userId: req.user!.id,
      hide: hiddenIds(req.user),
      limit: q.limit ? Number(q.limit) || 100 : 100,
    };
    const snoozes = snoozeFor();
    const rows = ticketStore.list(f);
    const ids = rows.map((t) => t.id), tg = tagsFor(ids), fam = familyCounts(ids);
    res.json(rows.map((t) => ({ ...t, snooze: snoozes.get(t.id) ?? null, tags: tg.get(t.id) ?? [], parentId: fam.get(t.id)?.parentId ?? null, childCount: fam.get(t.id)?.children ?? 0 })));
  });

  app.post("/api/tickets", requireAgent, async (req, res, next) => {
    try {
      const body = parse(createTicketSchema.extend({ subject: z.string().trim().max(200).default(""), ...templateInput }), req.body, res);
      if (!body) return;
      if (body.templateId) {
        // The agent keeps whatever category, priority, team and type they chose; the template supplies the text
        const built = buildFromTemplate(body.templateId, body.answers, body.description);
        body.description = built.description;
        if (!body.subject) body.subject = built.subject;
        if (!body.workflowId && built.workflowId) body.workflowId = built.workflowId;
      } else if (body.subject.length < 3) return res.status(400).json({ message: "subject: Add a short subject" });
      if (body.workflowId) assertStartable(body.workflowId);
      const actor = { id: req.user!.id, name: req.user!.name };
      const cf = checkFields((req.body as any)?.customFields);
      const { ticket } = await createTicketFlow(body, "agent", actor);
      saveFields(ticket.id, cf, actor.name, true);
      startAfterCreate(ticket.id, body.workflowId, actor, false, body.workflowPerson ?? null);
      res.status(201).json(ticket);
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/tickets/:id", requireAgent, (req, res) => {
    const t = ticketStore.get(id(req));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const raw = ticketStore.raw(t.id)!;
    res.json({
      ticket: t,
      snooze: snoozeFor().get(t.id) ?? null,
      comments: commentStore.list(t.id),
      statusLink: getSettings().publicUrl ? `${getSettings().publicUrl.replace(/\/+$/, "")}/#/status/${t.id}/${raw.accessKey}` : `/#/status/${t.id}/${raw.accessKey}`,
      related: t.requesterEmail
        ? ticketStore.list({ view: "all", requesterEmail: t.requesterEmail, hide: hiddenIds(req.user) }).filter((x) => x.id !== t.id).slice(0, 5)
        : [],
      ...mergeInfo(raw),
    });
  });

  app.patch("/api/tickets/:id", requireAgent, (req, res, next) => {
    try {
      const body = parse(updateTicketSchema, req.body, res);
      if (!body) return;
      const t = updateTicketFlow(id(req), body, { id: req.user!.id, name: req.user!.name });
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      res.json(t);
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/tickets/bulk", requireAgent, (req, res, next) => {
    try {
      const body = parse(z.object({ ids: z.array(z.number().int()).min(1).max(200), patch: updateTicketSchema }), req.body, res);
      if (!body) return;
      const actor = { id: req.user!.id, name: req.user!.name };
      // Merged tickets are skipped; they are locked
      const updated = body.ids.filter((tid) => !ticketStore.raw(tid)?.mergedInto).map((tid) => updateTicketFlow(tid, body.patch, actor)).filter(Boolean);
      res.json({ updated: updated.length });
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/tickets/:id/comments", requireAgent, (req, res, next) => {
    try {
      const body = parse(createCommentSchema, req.body, res);
      if (!body) return;
      const t = ticketStore.raw(id(req));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      const c = commentStore.add({
        ticketId: t.id,
        kind: body.kind,
        authorId: req.user!.id,
        authorName: req.user!.name,
        body: body.body,
        minutes: body.minutes,
      });
      if (body.kind === "reply" && !t.firstResponseAt) ticketStore.update(t.id, { firstResponseAt: now() });
      const desired = body.status ?? (body.kind === "reply" && t.status === "new" ? "open" : undefined);
      const patch: z.infer<typeof updateTicketSchema> = {};
      if (desired && desired !== t.status) patch.status = desired;
      if (!t.assigneeId && body.kind === "reply") patch.assigneeId = req.user!.id;
      // A reply that also resolves the ticket sends one "resolved" email that includes the reply
      const resolving = body.kind === "reply" && patch.status === "resolved";
      if (Object.keys(patch).length) updateTicketFlow(t.id, patch, { id: req.user!.id, name: req.user!.name }, resolving ? { resolvedNote: body.body } : {});
      else ticketStore.update(t.id, {});
      if (body.kind === "reply" && !resolving) mailReply(t.id, body.body, req.user!.name);
      if ((body.kind === "reply" && !resolving) || body.kind === "note") pushToWatchers({ id: t.id, subject: t.subject }, body.kind === "note" ? "note" : "agent_reply", body.body, req.user!.name);
      res.status(201).json(c);
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/tickets/:id/presence", requireAgent, (req, res) => {
    res.json({ others: touchPresence(id(req), req.user!, Boolean(req.body?.typing)) });
  });

  // ----- Canned responses -----
  app.get("/api/canned", requireAgent, (_req, res) => res.json(cannedStore.list()));
  app.post("/api/canned", requireAgent, (req, res) => {
    const body = parse(cannedSchema, req.body, res);
    if (!body) return;
    res.status(201).json(cannedStore.create(body));
  });
  app.put("/api/canned/:id", requireAgent, (req, res) => {
    const body = parse(cannedSchema, req.body, res);
    if (!body) return;
    const r = cannedStore.update(id(req), body);
    if (!r) return res.status(404).json({ message: "Not found" });
    res.json(r);
  });
  app.delete("/api/canned/:id", requireAgent, (req, res) => {
    cannedStore.remove(id(req));
    res.json({ ok: true });
  });

  // ----- Reports -----
  app.get("/api/reports", requireAgent, (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    // Reports scan every ticket in the period, so the answer is kept for 30 seconds
    const hit = reportCache.get(days);
    if (hit && Date.now() - hit.at < 30_000) return res.json(hit.value);
    const value = ticketStore.report(days);
    reportCache.set(days, { at: Date.now(), value });
    res.json(value);
  });

  // ----- Snipe-IT -----
  const snipeErr = (res: Response, e: unknown) => {
    if (e instanceof SnipeError) return res.status(e.status === 404 ? 404 : e.status).json({ message: e.message });
    throw e;
  };

  app.get("/api/snipeit/status", requireAgent, async (_req, res) => {
    if (!snipeConfigured()) return res.json({ configured: false });
    try {
      const r = await snipeit.test();
      res.json({ configured: true, ok: true, totalAssets: r.totalAssets });
    } catch (e: any) {
      res.json({ configured: true, ok: false, message: e.message });
    }
  });

  app.get("/api/snipeit/assets", requireAgent, async (req, res) => {
    try {
      const q = String(req.query.q || "").trim();
      if (q.length < 2) return res.json([]);
      const assets = await snipeit.searchAssets(q, 25);
      const counts = ticketStore.countsByAsset(assets.map((a) => a.id));
      res.json(assets.map((a) => ({ ...a, tickets: counts.get(a.id) ?? { open: 0, total: 0 } })));
    } catch (e) {
      snipeErr(res, e);
    }
  });

  app.get("/api/snipeit/assets/:id", requireAgent, async (req, res) => {
    try {
      const asset = await snipeit.getAsset(id(req));
      res.json({ asset, tickets: ticketStore.list({ view: "all", assetId: asset.id, hide: hiddenIds(req.user) }), services: servicesForAsset(asset.id) });
    } catch (e) {
      snipeErr(res, e);
    }
  });

  app.get("/api/snipeit/users", requireAgent, async (req, res) => {
    try {
      const q = String(req.query.q || "").trim();
      if (q.length < 2) return res.json([]);
      res.json(await snipeit.searchUsers(q, 10));
    } catch (e) {
      snipeErr(res, e);
    }
  });

  app.get("/api/snipeit/user-assets", requireAgent, async (req, res) => {
    try {
      const email = String(req.query.email || "").trim();
      if (!email) return res.json([]);
      res.json(await snipeit.assetsForEmail(email));
    } catch (e) {
      snipeErr(res, e);
    }
  });

  // ----- Requester portal (no login; few fields on purpose) -----
  app.get("/api/portal/assets", async (req, res) => {
    const s = getSettings();
    if (!s.portalEnabled || !snipeConfigured()) return res.json([]);
    if (!lookupLimit(ipOf(req))) return res.status(429).json({ message: "Too many lookups" });
    // When sign-in is required or clients are kept separate, only the signed-in person's own devices are looked up
    const email = mustSignIn() || s.separateClients ? requesterEmailOf(req) ?? "" : String(req.query.email || "").trim().toLowerCase();
    if (!z.string().email().safeParse(email).success) return res.json([]);
    try {
      const assets = await snipeit.assetsForEmail(email);
      // Minimal fields only: this endpoint is unauthenticated
      res.json(assets.map((a) => ({ id: a.id, assetTag: a.assetTag, name: a.name, model: a.model })));
    } catch {
      res.json([]);
    }
  });

  app.post("/api/portal/tickets", async (req, res, next) => {
    try {
      if (!getSettings().portalEnabled) return res.status(403).json({ message: "The request portal is turned off" });
      let raw = req.body;
      let registeredClient: string | null = null;
      if (mustSignIn()) {
        const who = requesterEmailOf(req);
        if (!who) return res.status(401).json({ message: "Sign in to send a request" });
        if (mustRegister()) {
          const account = accountOf(who);
          if (!account) return res.status(403).json({ message: "Register before you send a request" });
          if (account.status !== "active") return res.status(403).json({ message: "Your registration is waiting for approval" });
          registeredClient = clientByKey(clientKey(account.client));
        }
        // The verified address replaces whatever was typed; blank details come from the last ticket
        const known = requesterProfile(who) as Record<string, string>;
        const sent = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const filled: Record<string, unknown> = { ...sent };
        for (const k of ["name", "phone", "department", "workShift"]) if (typeof sent[k] !== "string" || !String(sent[k]).trim()) filled[k] = known[k];
        raw = { ...filled, email: who };
      }
      // Once somebody is registered, their account decides the client and another link does not change it
      const client = mustRegister() ? registeredClient : clientByKey(req.body?.client);
      if (separateClients()) {
        // The link decides the client. A typed name is ignored, so it cannot be used to find out who else is served here.
        if (!client && mustRegister()) return res.status(403).json({ message: "Your account is not set up for sending requests. Contact the help desk." });
        if (!client) return res.status(400).json({ message: "Open the request link you were given, then send your request from there." });
        raw = { ...(raw && typeof raw === "object" ? raw : {}), department: client };
      }
      if (!portalLimit(ipOf(req))) return res.status(429).json({ message: "Too many requests from this device. Try again later." });
      const body = parse(portalTicketSchema.extend({ subject: z.string().trim().max(200).default(""), ...templateInput }), raw, res);
      if (!body) return;
      // A template supplies the text and the routing; without one the requester writes the subject
      const built = body.templateId ? buildFromTemplate(body.templateId, body.answers, body.description) : null;
      if (!built && body.subject.length < 3) return res.status(400).json({ message: "subject: Add a short subject" });
      // A catalog item can start its own workflow; a workflow chosen on the form wins
      const wfId = body.workflowId ?? built?.workflowId ?? null;
      if (body.workflowId) assertStartable(body.workflowId, { portal: true });
      const { ticket, accessKey } = await createTicketFlow(
        {
          subject: built ? built.subject : body.subject,
          description: built ? built.description : body.description,
          priority: built ? built.priority : "normal",
          type: built ? built.type : body.workflowId ? "request" : body.type,
          category: built ? built.category : "Other",
          ...(built?.team ? { team: built.team } : {}),
          requesterName: body.name,
          requesterEmail: body.email,
          phone:body.phone,department:body.department,workShift:body.workShift,
          assetId: body.assetId,
          assetTag: body.assetTag,
          assetName: body.assetName,
        },
        "portal",
        { id: null, name: body.name },
      );
      startAfterCreate(ticket.id, wfId, { id: null, name: body.name }, true, body.workflowPerson ?? null);
      // "This affects me too" on a known issue links the report to the major incident
      if (body.majorId) {
        const m = ticketStore.raw(body.majorId);
        if (m?.major && !["resolved", "closed"].includes(m.status) && (client === null || m.department === client)) {
          sqlite.prepare("UPDATE tickets SET linked_major=? WHERE id=?").run(m.id, ticket.id);
          commentStore.add({ ticketId: m.id, kind: "system", authorId: null, authorName: body.name, body: `Ticket #${ticket.id} linked from the request portal: ${body.subject}`, minutes: 0 });
        }
      }
      res.status(201).json({ id: ticket.id, accessKey });
    } catch (e) {
      next(e);
    }
  });

  function portalTicket(req: Request, res: Response) {
    const t = ticketStore.raw(id(req));
    const key = String(req.params.key || "");
    if (!t || !t.accessKey || key.length !== t.accessKey.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(t.accessKey))) {
      res.status(404).json({ message: "We could not find that request. Check the link." });
      return undefined;
    }
    return t;
  }

  registerAttachments(app, requireAgent, requireAdmin, portalTicket, (r) => portalLimit("upload:" + ipOf(r)));

  app.get("/api/portal/tickets/:id/:key", (req, res) => {
    const t = portalTicket(req, res);
    if (!t) return;
    // A merged request shows its own subject, but the status and replies of the main ticket
    const { main, comments } = portalComments(t);
    const full = ticketStore.decorate(main);
    res.json({
      appName: getSettings().appName,
      clientKey: clientKey(t.department),
      ticket: {
        id: t.id,
        subject: t.subject,
        description: t.description,
        status: main.status,
        type: t.type,
        createdAt: t.createdAt,
        updatedAt: main.updatedAt,
        resolvedAt: main.resolvedAt,
        assetTag: t.assetTag,
        assetName: t.assetName,
        assigneeName: full.assigneeName,
        requesterName: t.requesterName,
        csat: t.mergedInto ? null : t.csat,
        mergedInto: t.mergedInto ?? null,
        canReopen: reopenable(main) === null,
      },
      // Internal notes are never shown to requesters
      comments: comments.map((c) => ({ id: c.id, authorName: c.authorName, body: c.body, createdAt: c.createdAt, fromRequester: c.authorId === null })),
      attachments: portalAttachmentList(t),
    });
  });

  app.post("/api/portal/tickets/:id/:key/reply", (req, res) => {
    const t = portalTicket(req, res);
    if (!t) return;
    if (!portalLimit(ipOf(req))) return res.status(429).json({ message: "Too many replies. Try again later." });
    const body = parse(portalReplySchema, req.body, res);
    if (!body) return;
    // Replies on a merged request go to the main ticket, tagged with the original request
    const main = mainTicket(t);
    commentStore.add({
      ticketId: main.id,
      kind: "reply",
      authorId: null,
      authorName: t.requesterName || "Requester",
      body: body.body,
      minutes: 0,
      mergedFrom: main.id === t.id ? null : t.id,
    });
    // Requester replies wake up pending or resolved tickets
    if (["pending", "resolved"].includes(main.status)) {
      updateTicketFlow(main.id, { status: "open" }, { id: null, name: t.requesterName || "Requester" });
    } else ticketStore.update(main.id, {});
    notifyTeams(ticketStore.get(main.id)!, "reply", { actor: t.requesterName, snippet: body.body });
    res.status(201).json({ ok: true });
  });

  // One-click reopen for requesters. A closed ticket can be reopened for 14 days; after that a new request is clearer.
  const REOPEN_DAYS = 14;
  const reopenable = (main: Ticket): string | null => {
    if (main.status === "resolved") return null;
    if (main.status === "closed") {
      const days = main.resolvedAt ? (Date.now() - Date.parse(main.resolvedAt)) / 86400000 : 0;
      return days <= REOPEN_DAYS ? null : `This request was closed more than ${REOPEN_DAYS} days ago. Please send a new request.`;
    }
    return "This request is already open.";
  };

  app.post("/api/portal/tickets/:id/:key/reopen", (req, res) => {
    const t = portalTicket(req, res);
    if (!t) return;
    if (!portalLimit("reopen:" + ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const body = parse(z.object({ reason: z.string().trim().max(2000).default("") }), req.body ?? {}, res);
    if (!body) return;
    const main = mainTicket(t);
    const no = reopenable(main);
    if (no) return res.status(400).json({ message: no });
    const name = t.requesterName || "Requester";
    commentStore.add({
      ticketId: main.id,
      kind: body.reason ? "reply" : "system",
      authorId: null,
      authorName: name,
      body: body.reason ? body.reason : `${name} reopened this request: the problem is not fixed`,
      minutes: 0,
      mergedFrom: main.id === t.id ? null : t.id,
    });
    updateTicketFlow(main.id, { status: "open" }, { id: null, name });
    audit(null, "ticket.reopen", `#${main.id} by requester`, ipOf(req));
    notifyTeams(ticketStore.get(main.id)!, "reopened", { actor: name, snippet: body.reason || "The requester says the problem is not fixed." });
    res.json({ ok: true });
  });

  app.post("/api/portal/tickets/:id/:key/csat", (req, res) => {
    const t = portalTicket(req, res);
    if (!t) return;
    if (t.mergedInto) return res.status(400).json({ message: "This request was combined with another. Rate the main request instead." });
    if (!["resolved", "closed"].includes(t.status)) return res.status(400).json({ message: "You can rate a request once it is resolved" });
    const body = parse(csatSchema, req.body, res);
    if (!body) return;
    ticketStore.update(t.id, { csat: body.rating, csatComment: body.comment || null });
    commentStore.add({
      ticketId: t.id,
      kind: "system",
      authorId: null,
      authorName: t.requesterName || "Requester",
      body: `Satisfaction: ${body.rating === 1 ? "Good" : "Bad"}${body.comment ? `\n"${body.comment}"` : ""}`,
      minutes: 0,
    });
    // A bad rating alerts the team while there is still time to fix it
    if (body.rating === -1) notifyTeams(ticketStore.get(t.id)!, "low_csat", { actor: t.requesterName, snippet: body.comment || "No comment left." });
    res.json({ ok: true });
  });

  // ----- Settings -----
  app.get("/api/settings", requireAgent, (_req, res) => res.json(settingsView(getSettings())));

  app.put("/api/settings", requireAdmin, (req, res) => {
    const body = parse(settingsSchema.partial(), req.body, res);
    if (!body) return;
    // Secrets: empty string keeps the saved value, "__clear__" removes it
    for (const k of ["snipeitToken", "teamsOutgoingSecret", "teamsWebhookUrl", "apiKey"] as const) {
      if (body[k] === "") delete body[k];
      else if (body[k] === "__clear__") body[k] = "";
    }
    if (body.apiKey) body.apiKey = hashApiKey(body.apiKey);
    delete (body as Partial<AppSettings>).teamChannels; // saved through /api/settings/team-channels only
    if (body.teamsWebhookUrl && !/^https:\/\//i.test(body.teamsWebhookUrl)) {
      return res.status(400).json({ message: "The Teams workflow URL must start with https://" });
    }
    // Turning this on with no way to sign in would lock everyone out of the portal
    if (((body.requireSignIn && !getSettings().requireSignIn) || (body.requireRegistration && !getSettings().requireRegistration)) && !entraReady() && !(mailReady() && (body.publicUrl ?? getSettings().publicUrl))) {
      return res.status(400).json({ message: "Set up Microsoft sign-in, or email sending and the Public URL, before requiring people to sign in or register" });
    }
    if (body.supportTeams || body.defaultTeam || body.categoryTeams) {
      const cur = getSettings();
      const teams = body.supportTeams ?? cur.supportTeams;
      const names = teams.map((t) => t.name);
      if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) return res.status(400).json({ message: "Support team names must be unique" });
      const def = body.defaultTeam ?? cur.defaultTeam;
      if (!names.includes(def)) return res.status(400).json({ message: "Choose a default team from the list" });
      const routes = body.categoryTeams ?? cur.categoryTeams;
      for (const [k, v] of Object.entries(routes)) if (!names.includes(v)) return res.status(400).json({ message: `Category ${k} routes to an unknown team` });
      if (body.supportTeams) {
        body.supportTeams = teams.map((t) => ({ ...t, members: Array.from(new Set(t.members)) }));
        // Forget channel URLs for teams that were removed.
        const kept = Object.entries(cur.teamChannels ?? {}).filter(([n]) => names.includes(n));
        if (kept.length !== Object.keys(cur.teamChannels ?? {}).length) (body as Partial<AppSettings>).teamChannels = Object.fromEntries(kept);
      }
    }
    if (body.snipeitUrl && !/^https?:\/\//i.test(body.snipeitUrl)) {
      return res.status(400).json({ message: "The Snipe-IT URL must start with http:// or https://" });
    }
    // Requiring MFA must not lock out the admin who turns it on
    if (body.requireMfa && !getSettings().requireMfa && sessionStore.method(req.sessionToken!) !== "entra" && !mfaEnabled(req.user!.id)) {
      return res.status(400).json({ message: "Turn on two-step sign-in for your own account first (Account page), then require it for everyone." });
    }
    audit(req.user, "settings.update", Object.keys(body).join(", "), ipOf(req));
    res.json(settingsView(saveSettings(body)));
  });

  app.post("/api/settings/api-key", requireAdmin, (req, res) => {
    const key = `hd_${crypto.randomBytes(24).toString("base64url")}`;
    saveSettings({ apiKey: hashApiKey(key) });
    audit(req.user, "settings.api-key", "New API key generated", ipOf(req));
    res.json({ apiKey: key });
  });

  app.post("/api/settings/test-snipeit", requireAdmin, async (_req, res) => {
    try {
      const r = await snipeit.test();
      res.json({ ok: true, message: `Connected. Snipe-IT reports ${r.totalAssets} assets.` });
    } catch (e: any) {
      res.status(400).json({ ok: false, message: e.message });
    }
  });

  app.post("/api/settings/test-teams", requireAdmin, async (_req, res) => {
    try {
      await sendTeamsTest();
      res.json({ ok: true, message: "Test card sent. Check the Teams channel." });
    } catch (e: any) {
      res.status(400).json({ ok: false, message: e.message });
    }
  });

  // Per-team Teams channel for workflow step alerts. url "" clears it (the main channel is used instead).
  app.put("/api/settings/team-channels", requireAdmin, (req, res) => {
    const team = String(req.body?.team ?? "");
    const url = String(req.body?.url ?? "").trim();
    const s = getSettings();
    if (!s.supportTeams.some((t) => t.name === team)) return res.status(400).json({ message: "Choose a support team from the list" });
    if (url && (!/^https:\/\//i.test(url) || url.length > 2000)) return res.status(400).json({ message: "The Teams workflow URL must start with https://" });
    const next = { ...(s.teamChannels ?? {}) };
    if (url) next[team] = url;
    else delete next[team];
    res.json(settingsView(saveSettings({ teamChannels: next })));
  });

  app.post("/api/settings/team-channels/test", requireAdmin, async (req, res) => {
    try {
      await sendTeamChannelTest(String(req.body?.team ?? ""));
      res.json({ ok: true, message: "Test card sent. Check the team's channel." });
    } catch (e: any) {
      res.status(400).json({ ok: false, message: e.message });
    }
  });

  // ----- Microsoft Teams outgoing webhook (@mention the help desk in a channel) -----
  app.post("/api/teams/outgoing", async (req, res) => {
    const raw = (req as any).rawBody as Buffer | undefined;
    if (!raw || !verifyOutgoingSignature(raw, req.headers.authorization)) {
      return res.status(401).json(teamsReply("Signature check failed. Ask IT to re-check the outgoing webhook token."));
    }
    const s = getSettings();
    const text = cleanTeamsText(String(req.body?.text || ""));
    const from = String(req.body?.from?.name || "Teams user");
    const cmd = text.toLowerCase();

    if (!text || cmd === "help" || cmd === "?") {
      return res.json(
        teamsReply(
          `**${s.appName}**\n\n` +
            `- \`@${s.appName} <describe the problem>\` opens a ticket. First line becomes the subject.\n` +
            `- \`@${s.appName} status 42\` shows the status of ticket 42.\n` +
            `- \`@${s.appName} request <what you need>\` opens a service request.\n` +
            `- \`@${s.appName} kb <question>\` finds help articles.`,
        ),
      );
    }
    const kbMatch = text.match(/^kb\s+(.{2,})$/i);
    if (kbMatch) return res.json(teamsReply(kbTeamsReply(kbMatch[1])));
    const statusMatch = cmd.match(/^(?:status|ticket)\s+#?(\d+)$/) || cmd.match(/^#(\d+)$/);
    if (statusMatch) {
      const t = ticketStore.get(Number(statusMatch[1]));
      if (t && hiddenIds(null).includes(t.id)) return res.json(teamsReply(`Ticket #${t.id} is restricted. Open it in the help desk.`));
      if (!t) return res.json(teamsReply(`Ticket #${statusMatch[1]} was not found.`));
      const url = ticketUrl(t.id);
      return res.json(
        teamsReply(
          `**#${t.id}: ${t.subject}**\n\nStatus: ${cap(t.status)} | Priority: ${cap(t.priority)} | Assignee: ${t.assigneeName || "Unassigned"}` +
            (url ? `\n\n[Open ticket](${url})` : ""),
        ),
      );
    }
    let type = "incident";
    let content = text;
    const reqMatch = text.match(/^(request|new)\b[:\s]*/i);
    if (reqMatch) {
      if (reqMatch[1].toLowerCase() === "request") type = "request";
      content = text.slice(reqMatch[0].length);
    }
    const [first, ...rest] = content.split("\n");
    const subject = (first || content).slice(0, 200).trim();
    if (subject.length < 3) return res.json(teamsReply("Add a short description after the mention so I can open a ticket."));
    try {
      const { ticket } = await createTicketFlow(
        {
          subject,
          description: rest.join("\n").trim() || content,
          priority: /\b(urgent|down|outage|emergency)\b/i.test(content) ? "high" : "normal",
          type,
          category: "Other",
          requesterName: from,
          requesterEmail: "",
        },
        "teams",
        { id: null, name: from },
      );
      const url = ticketUrl(ticket.id);
      res.json(
        teamsReply(
          `Opened ${type === "request" ? "service request" : "ticket"} **#${ticket.id}: ${ticket.subject}**` +
            `${ticket.assigneeName ? ` and assigned it to ${ticket.assigneeName}` : ""}.` +
            (url ? `\n\n[Open ticket](${url})` : ""),
        ),
      );
    } catch (e: any) {
      res.json(teamsReply(`Sorry, the ticket could not be created: ${e.message}`));
    }
  });

  // ----- External REST API (Power Automate, scripts, monitoring) -----
  function apiKeyAuth(req: Request, res: Response, next: NextFunction) {
    const given = (req.headers["x-api-key"] as string) || bearer(req) || "";
    if (!apiKeyMatches(given)) return res.status(401).json({ message: "Invalid API key" });
    next();
  }

  app.post("/api/v1/tickets", apiKeyAuth, async (req, res, next) => {
    try {
      const body = parse(apiTicketSchema, req.body, res);
      if (!body) return;
      if (body.workflowId) assertStartable(body.workflowId);
      const cf = checkFields((req.body as any)?.customFields);
      const wantTags = Array.isArray((req.body as any)?.tags) ? ((req.body as any).tags as unknown[]).map(String) : [];
      const { ticket, accessKey } = await createTicketFlow(body, "api", { id: null, name: "API" });
      setTags(ticket.id, wantTags, "API");
      saveFields(ticket.id, cf, "API", true);
      startAfterCreate(ticket.id, body.workflowId, { id: null, name: "API" }, false, body.workflowPerson ?? null);
      const base = getSettings().publicUrl.replace(/\/+$/, "");
      res.status(201).json({ ...ticket, url: ticketUrl(ticket.id), statusUrl: `${base}/#/status/${ticket.id}/${accessKey}` });
    } catch (e) {
      next(e);
    }
  });

  registerApiV1(app, apiKeyAuth, { updateTicket: (tid, patch, actor) => updateTicketFlow(tid, patch, actor), ticketUrl });

  app.get("/api/v1/tickets/:id", apiKeyAuth, (req, res) => {
    const t = ticketStore.get(id(req));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    res.json(t);
  });

  app.post("/api/v1/tickets/:id/comments", apiKeyAuth, (req, res) => {
    const body = parse(z.object({ body: z.string().trim().min(1).max(20000), internal: z.boolean().default(true), author: z.string().max(120).default("API") }), req.body, res);
    if (!body) return;
    const t = ticketStore.raw(id(req));
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const c = commentStore.add({ ticketId: t.id, kind: body.internal ? "note" : "reply", authorId: null, authorName: body.author, body: body.body, minutes: 0 });
    ticketStore.update(t.id, {});
    res.status(201).json(c);
  });

  app.use("/api", (_req, res) => res.status(404).json({ message: "Not found" }));

  return httpServer;
}
