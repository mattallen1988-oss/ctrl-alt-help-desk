import { isLocked } from "./visibility";
import { decodeEntities, stripTags } from "./text";
import { pushTicketEvent } from "./push";
import crypto from "node:crypto";
import { getSettings } from "./storage";
import type { Ticket } from "@shared/schema";

type CardTicket = Pick<
  Ticket,
  "id" | "subject" | "description" | "status" | "priority" | "category" | "requesterName" | "requesterEmail" | "assetTag" | "assetName"
> & { team?: string; assigneeName?: string | null; type?: string; resolutionDue?: string | null; firstResponseDue?: string | null };

export type TeamsEvent = "created" | "email_created" | "assigned" | "resolved" | "reply" | "sla_warning" | "sla_breach" | "workflow_step" | "major" | "major_resolved" | "reopened" | "low_csat" | "oncall" | "escalated" | "rule" | "test";

const PRIORITY_COLOR: Record<string, string> = {
  critical: "Attention",
  high: "Warning",
  normal: "Default",
  low: "Default",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ticketUrl(id: number) {
  const base = getSettings().publicUrl.trim().replace(/\/+$/, "");
  return base ? `${base}/#/tickets/${id}` : "";
}

/** Builds the Adaptive Card message wrapper that Teams Workflows webhooks expect. */
export function buildTicketCard(
  ticket: CardTicket,
  event: TeamsEvent,
  extra?: { actor?: string; snippet?: string; title?: string; facts?: { title: string; value: string }[] },
) {
  const titles: Record<TeamsEvent, string> = {
    created: "New ticket",
    email_created:"New ticket from help desk email",
    assigned: "Ticket assigned",
    resolved: "Ticket resolved",
    reply: "New reply on ticket",
    sla_warning: "SLA due soon",
    sla_breach: "SLA breached",
    workflow_step: "Workflow step ready",
    major: "Major incident declared",
    major_resolved: "Major incident resolved",
    reopened: "Requester reopened a ticket",
    low_csat: "Requester is not satisfied",
    oncall: "On-call page",
    escalated: "Page escalated to backup",
    rule: "Automation rule alert",
    test: "Test notification",
  };
  const facts = extra?.facts ?? [
    { title: "Type", value: ticket.type === "request" ? "Service request" : "Incident" },
    { title: "Status", value: cap(ticket.status) },
    { title: "Priority", value: cap(ticket.priority) },
    { title: "Category", value: ticket.category },
    { title: "Team", value: ticket.team || "None" },
    { title: "Requester", value: ticket.requesterName || ticket.requesterEmail || "Unknown" },
    { title: "Assignee", value: ticket.assigneeName || "Unassigned" },
  ];
  if (ticket.assetTag) {
    facts.push({ title: "Asset", value: `${ticket.assetTag}${ticket.assetName ? ` (${ticket.assetName})` : ""}` });
  }
  const body: any[] = [
    {
      type: "TextBlock",
      text: `${extra?.title ?? titles[event]}${extra?.actor ? ` by ${extra.actor}` : ""}`,
      size: "Small",
      weight: "Bolder",
      color:
        event === "resolved" || event === "major_resolved"
          ? "Good"
          : event === "reopened" || event === "low_csat" || event === "oncall" || event === "escalated"
            ? "Attention"
          : event === "major"
            ? "Attention"
          : event === "sla_breach"
            ? "Attention"
            : event === "sla_warning" || event === "workflow_step"
              ? "Warning"
              : PRIORITY_COLOR[ticket.priority] ?? "Default",

      spacing: "None",
    },
    {
      type: "TextBlock",
      text: `#${ticket.id}: ${isLocked(ticket.id) ? "Restricted ticket" : ticket.subject}`,
      size: "Medium",
      weight: "Bolder",
      wrap: true,
      spacing: "Small",
    },
    { type: "FactSet", facts },
  ];
  const snippet = isLocked(ticket.id) ? "" : (extra?.snippet ?? (event === "created" ? ticket.description : "")).trim();
  if (snippet) {
    body.push({
      type: "TextBlock",
      text: snippet.length > 400 ? `${snippet.slice(0, 400)}...` : snippet,
      wrap: true,
      isSubtle: true,
      spacing: "Medium",
    });
  }
  const url = ticketUrl(ticket.id);
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body,
          actions: url ? [{ type: "Action.OpenUrl", title: "Open ticket", url }] : [],
        },
      },
    ],
  };
}

async function postToWorkflow(url: string, payload: unknown) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`Teams workflow returned HTTP ${res.status} ${t.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Fire-and-forget ticket notification. Respects per-event toggles. */
export function notifyTeams(
  ticket: CardTicket,
  event: Exclude<TeamsEvent, "test">,
  extra?: { actor?: string; snippet?: string },
) {
  pushTicketEvent(ticket, event, extra?.snippet, extra?.actor);
  const s = getSettings();
  if (!s.teamsWebhookUrl) return;
  const enabled =
    (event === "email_created" && s.teamsNotifyEmail) ||
    (event === "created" && s.teamsNotifyCreated) ||
    (event === "assigned" && s.teamsNotifyAssigned) ||
    (event === "resolved" && s.teamsNotifyResolved) ||
    (event === "reply" && s.teamsNotifyReplies) ||
    ((event === "sla_warning" || event === "sla_breach") && s.teamsNotifySla) ||
    (event === "workflow_step" && s.teamsNotifyWorkflow) ||
    ((event === "reopened" || event === "low_csat") && s.teamsNotifyFeedback) ||
    event === "oncall" || event === "escalated" || event === "rule" ||
    // Major incidents always alert the main channel
    event === "major" ||
    event === "major_resolved";
  if (!enabled) return;
  postToWorkflow(s.teamsWebhookUrl, buildTicketCard(ticket, event, extra)).catch((e) =>
    console.warn(`[teams] notification failed: ${e.message}`),
  );
}

/** Posts any Adaptive Card body to the main channel. Throws on failure. */
export async function postTeamsCard(body: any[], actions: any[] = []) {
  const s = getSettings();
  if (!s.teamsWebhookUrl) throw new Error("No Teams channel is set up");
  await postToWorkflow(s.teamsWebhookUrl, {
    type: "message",
    attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", msteams: { width: "Full" }, body, actions } }],
  });
}

export async function sendTeamsTest() {
  const s = getSettings();
  if (!s.teamsWebhookUrl) throw new Error("No Teams workflow URL saved yet");
  await postToWorkflow(
    s.teamsWebhookUrl,
    buildTicketCard(
      {
        id: 0,
        subject: `${s.appName} is connected to this channel`,
        description: "If you can read this card, ticket notifications will arrive here.",
        status: "new",
        priority: "normal",
        category: "Other",
        requesterName: "Help desk",
        requesterEmail: "",
        assigneeName: null,
        assetTag: null,
        assetName: null,
        type: "incident",
      },
      "test",
      { snippet: "If you can read this card, ticket notifications will arrive here." },
    ),
  );
}

/**
 * Verifies a Microsoft Teams outgoing webhook request.
 * Teams sends `Authorization: HMAC <base64>` where the signature is
 * HMAC-SHA256(raw body) keyed with the base64-decoded security token.
 */
export function verifyOutgoingSignature(rawBody: Buffer, authHeader: string | undefined): boolean {
  const secret = getSettings().teamsOutgoingSecret.trim();
  if (!secret || !authHeader?.startsWith("HMAC ")) return false;
  const provided = Buffer.from(authHeader.slice(5).trim(), "base64");
  const expected = crypto.createHmac("sha256", Buffer.from(secret, "base64")).update(rawBody).digest();
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

/** Strips the <at>BotName</at> mention and HTML that Teams includes in the message text. */
export function cleanTeamsText(text: string): string {
  let t = text, prev: string;
  do { prev = t; t = t.replace(/<at>[^<]*<\/at>/gi, " "); } while (t !== prev);
  return decodeEntities(stripTags(t.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n")))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const teamsReply = (text: string) => ({ type: "message", text });

/** Where workflow alerts for a team go: the team's own channel, else the main help desk channel. */
export function teamChannelFor(team: string) {
  const s = getSettings();
  return (s.teamChannels ?? {})[team] || s.teamsWebhookUrl || "";
}

/**
 * One card per team when its workflow steps become ready. Goes to the team's
 * channel when one is saved, otherwise to the main help desk channel.
 */
export function notifyWorkflowStep(
  ticket: CardTicket,
  info: { team: string; workflow: string; stage: string; steps: { title: string; instructions?: string; assignee?: string | null }[] },
) {
  const s = getSettings();
  const url = teamChannelFor(info.team);
  if (!s.teamsNotifyWorkflow || !url || !info.steps.length) return;
  const lines = info.steps.map((st) => {
    const who = st.assignee ? ` (assigned to ${st.assignee})` : "";
    const how = st.instructions?.trim() ? `\n  ${st.instructions.trim().replace(/\s+/g, " ")}` : "";
    return `- ${st.title}${who}${how}`;
  });
  const card = buildTicketCard(ticket, "workflow_step", {
    title: `${info.steps.length === 1 ? "Workflow step" : `${info.steps.length} workflow steps`} ready for ${info.team}`,
    facts: [
      { title: "Workflow", value: info.workflow },
      { title: "Stage", value: info.stage },
      { title: "Team", value: info.team },
      { title: "Requester", value: ticket.requesterName || ticket.requesterEmail || "Unknown" },
      { title: "Priority", value: cap(ticket.priority) },
    ],
    snippet: lines.join("\n"),
  });
  postToWorkflow(url, card).catch((e) => console.warn(`[teams] workflow alert for ${info.team} failed: ${e.message}`));
}

export async function sendTeamChannelTest(team: string) {
  const s = getSettings();
  if (!s.supportTeams.some((t) => t.name === team)) throw new Error("Choose a support team from the list");
  const url = (s.teamChannels ?? {})[team];
  if (!url) throw new Error(`No Teams channel saved for ${team} yet`);
  await postToWorkflow(
    url,
    buildTicketCard(
      { id: 0, subject: `${team} workflow alerts will post here`, description: "", status: "new", priority: "normal", category: "Other", requesterName: s.appName, requesterEmail: "", assetTag: null, assetName: null },
      "test",
      { title: "Test notification", facts: [{ title: "Team", value: team }], snippet: `Workflow steps assigned to ${team} will post a card in this channel when they are ready.` },
    ),
  );
}
