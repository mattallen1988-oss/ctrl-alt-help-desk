// Emails to requesters: request received, technician replies, and resolved.
// The subject carries "[Ticket #N]" so email replies thread back into the same ticket.
import type { Ticket } from "@shared/schema";
import { sqlite, ticketStore, getSettings } from "./storage";
import { sendMail, layout, appLink, mailReady } from "./mailer";

export const subjectTag = (id: number) => `[Ticket #${id}]`;
const TAG = /\[Ticket #(\d+)\]/i;
export const taggedTicket = (subject: string) => {
  const m = subject.match(TAG);
  return m ? Number(m[1]) : null;
};

/** Each distinct requester on a ticket (and tickets merged into it), with their own ticket number. */
function audience(main: Ticket) {
  const merged = sqlite.prepare("SELECT id FROM tickets WHERE merged_into=? ORDER BY id").all(main.id) as { id: number }[];
  const out = new Map<string, Ticket>();
  for (const t of [main, ...merged.map((m) => ticketStore.raw(m.id)!).filter(Boolean)]) {
    const email = (t.requesterEmail || "").trim().toLowerCase();
    if (email && !out.has(email)) out.set(email, t);
  }
  return Array.from(out.entries());
}

const statusLink = (t: Ticket) => appLink(`/status/${t.id}/${t.accessKey}`);
const footer = (t: Ticket) => `This message is from ${getSettings().appName}. Reply to this email to add to your request. Keep ${subjectTag(t.id)} in the subject.`;

function deliver(main: Ticket, kind: string, build: (t: Ticket) => { subject: string; heading: string; blocks: string[]; label: string }) {
  if (!mailReady()) return;
  for (const [email, t] of audience(main)) {
    const m = build(t);
    const link = statusLink(t);
    void sendMail([email], `${subjectTag(t.id)} ${m.subject}`, layout(m.heading, m.blocks, link ? { href: link, label: m.label } : undefined, footer(t)), kind);
  }
}

/** Outside people copied on a ticket. They get replies and the resolution notice, without the requester's links. */
export const ccList = (mainId: number) => (sqlite.prepare("SELECT email FROM ticket_watchers WHERE ticket_id=? AND email<>''").all(mainId) as { email: string }[]).map((r) => r.email);
function deliverCc(main: Ticket, kind: string, subject: string, heading: string, blocks: string[]) {
  if (!mailReady()) return;
  const requesters = new Set(audience(main).map(([e]) => e));
  for (const email of ccList(main.id)) {
    if (requesters.has(email.toLowerCase())) continue;
    void sendMail([email], `${subjectTag(main.id)} ${subject}`, layout(heading, blocks, undefined, `You are copied on request #${main.id} from ${getSettings().appName}. Reply to this email to add to it. Keep ${subjectTag(main.id)} in the subject.`), kind + "-cc");
  }
}

/** Sources with a real person behind them. Snipe-IT alerts, recurring tickets and reviews have no requester to email. */
const PEOPLE = new Set(["portal", "agent", "email", "api", "teams"]);

export function mailCreated(t: Ticket) {
  if (!getSettings().emailRequesterCreated || !PEOPLE.has(t.source)) return;
  deliver(t, "created", (x) => ({
    subject: x.subject,
    heading: `We received your request #${x.id}`,
    blocks: [`Hi ${x.requesterName || "there"},`, `Your request "${x.subject}" is in the queue. A technician will follow up soon.`],
    label: "View your request",
  }));
}

export function mailReply(mainId: number, body: string, agentName: string) {
  if (!getSettings().emailRequesterReplies) return;
  const main = ticketStore.raw(mainId);
  if (!main) return;
  deliver(main, "reply", (x) => ({
    subject: `Re: ${x.subject}`,
    heading: `${agentName} replied to request #${x.id}`,
    blocks: [body],
    label: "View the conversation",
  }));
  deliverCc(main, "reply", `Re: ${main.subject}`, `${agentName} replied to request #${main.id}`, [body]);
}

export function mailResolved(mainId: number, note?: string) {
  if (!getSettings().emailRequesterResolved) return;
  const main = ticketStore.raw(mainId);
  if (!main) return;
  deliver(main, "resolved", (x) => ({
    subject: `Resolved: ${x.subject}`,
    heading: `Request #${x.id} is resolved`,
    blocks: [
      ...(note ? [note] : []),
      `If the problem is not fixed, reply to this email or reopen it here: ${appLink(`/status/${x.id}/${x.accessKey}/reopen`) || "use the button below"}`,
      `If it is fixed, you can tell us in one click: ${appLink(`/status/${x.id}/${x.accessKey}/good`) || "use the button below"}`,
    ],
    label: "Rate this request",
  }));
  deliverCc(main, "resolved", `Resolved: ${main.subject}`, `Request #${main.id} is resolved`, [...(note ? [note] : []), "The requester can reopen it if the problem is not fixed."]);
}

/** Removes quoted history and signatures from an email reply so only the new text is kept. */
export function stripQuoted(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const l = line.trim();
    if (/^On .{4,200}wrote:$/i.test(l)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(l)) break;
    if (/^_{8,}$/.test(l)) break;
    if (/^From:\s.+/i.test(l) && out.length) break;
    if (l.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
