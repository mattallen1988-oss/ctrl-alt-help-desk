// Outbound email through Microsoft Graph (sendMail from the help desk mailbox).
// Uses the same app registration as email intake; it also needs the Mail.Send application role.
import { z } from "zod";
import { sqlite, getSettings, now } from "./storage";

sqlite.exec(`CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY, created TEXT NOT NULL, kind TEXT NOT NULL, recipients TEXT NOT NULL,
  subject TEXT NOT NULL, status TEXT NOT NULL, error TEXT
)`);

const graph = "https://graph.microsoft.com";
const guid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
let token = "", expires = 0;

function cfg() {
  const e = process.env;
  return {
    enabled: e.EMAIL_SEND_ENABLED === "true",
    mailbox: (e.EMAIL_MAILBOX || "").trim().toLowerCase(),
    tenant: e.EMAIL_TENANT_ID || "",
    client: e.EMAIL_CLIENT_ID || "",
    secret: e.EMAIL_CLIENT_SECRET || "",
  };
}

export function mailReady() {
  const c = cfg();
  return c.enabled && z.email().safeParse(c.mailbox).success && guid.test(c.tenant) && guid.test(c.client) && !!c.secret;
}
export const mailbox = () => cfg().mailbox;

async function auth() {
  if (token && Date.now() < expires) return token;
  const c = cfg();
  const r = await fetch(`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/token`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: c.client, client_secret: c.secret, scope: graph + "/.default", grant_type: "client_credentials" }),
  });
  if (!r.ok) throw new Error(`Microsoft sign-in returned HTTP ${r.status}`);
  const j = await r.json();
  token = j.access_token;
  expires = Date.now() + Math.max(0, (Number(j.expires_in) || 3600) - 90) * 1000;
  return token;
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const para = (s: string) => esc(s).replace(/\r?\n/g, "<br>");

/** Simple, readable HTML email. `blocks` are paragraphs of plain text; `link` adds a button. */
export function layout(heading: string, blocks: string[], link?: { href: string; label: string }, footer?: string) {
  const app = esc(getSettings().appName);
  return `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1f2933">
<div style="max-width:600px;margin:0 auto;padding:24px">
<div style="font-size:13px;color:#52606d;margin-bottom:8px">${app}</div>
<div style="background:#fff;border:1px solid #d9e2ec;border-radius:8px;padding:24px">
<h1 style="font-size:18px;margin:0 0 16px">${esc(heading)}</h1>
${blocks.map((b) => `<p style="font-size:14px;line-height:1.5;margin:0 0 12px">${para(b)}</p>`).join("\n")}
${link ? `<p style="margin:20px 0 4px"><a href="${esc(link.href)}" style="background:#0f5e8c;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-size:14px;display:inline-block">${esc(link.label)}</a></p>` : ""}
</div>
<div style="font-size:12px;color:#7b8794;margin-top:12px">${para(footer ?? "")}</div>
</div></body></html>`;
}

/** Sends (or records as skipped) one email. Never throws; the result is written to the mail log. */
export async function sendMail(to: string[], subject: string, html: string, kind: string): Promise<"sent" | "skipped" | "failed"> {
  const recipients = Array.from(new Set(to.map((t) => t.trim().toLowerCase()).filter((t) => z.email().safeParse(t).success)));
  if (!recipients.length) return "skipped";
  const log = (status: string, error: string | null) =>
    sqlite.prepare("INSERT INTO mail_log(created,kind,recipients,subject,status,error) VALUES(?,?,?,?,?,?)").run(now(), kind, recipients.join(", "), subject.slice(0, 300), status, error);
  if (!mailReady()) {
    log("skipped", "Email sending is not configured");
    return "skipped";
  }
  try {
    const c = cfg();
    const r = await fetch(`${graph}/v1.0/users/${encodeURIComponent(c.mailbox)}/sendMail`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${await auth()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: { subject, body: { contentType: "HTML", content: html }, toRecipients: recipients.map((address) => ({ emailAddress: { address } })) },
        saveToSentItems: true,
      }),
    });
    if (!r.ok) {
      if (r.status === 401) token = "";
      throw new Error(`Microsoft Graph returned HTTP ${r.status}${r.status === 403 ? ". Check the Mail.Send application role." : ""}`);
    }
    log("sent", null);
    return "sent";
  } catch (e) {
    log("failed", (e as Error).message);
    console.warn("[mail]", (e as Error).message);
    return "failed";
  }
}

export function mailLog(limit = 50) {
  return sqlite.prepare("SELECT * FROM mail_log ORDER BY id DESC LIMIT ?").all(limit);
}

/** Absolute link into the app, or "" when PUBLIC_URL is not set. */
export function appLink(hashPath: string) {
  const base = (getSettings().publicUrl || "").replace(/\/+$/, "");
  return base ? `${base}/#${hashPath}` : "";
}
