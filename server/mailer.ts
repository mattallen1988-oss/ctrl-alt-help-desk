// Outbound email through Microsoft Graph (sendMail from the help desk mailbox).
// Uses the same app registration as email intake; it also needs the Mail.Send application role.
import { z } from "zod";
import nodemailer from "nodemailer";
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

// Plain SMTP (any provider or an internal relay). Chosen when SMTP_HOST is set.
function smtp() {
  const e = process.env;
  const host = (e.SMTP_HOST || "").trim();
  const from = (e.SMTP_FROM || e.EMAIL_MAILBOX || "").trim();
  const addr = (from.match(/<([^>]+)>/)?.[1] || from).trim().toLowerCase();
  const secure = e.SMTP_SECURE === "true";
  return { host, port: Number(e.SMTP_PORT) || (secure ? 465 : 587), secure, user: (e.SMTP_USER || "").trim(), pass: e.SMTP_PASSWORD || "", from, addr, strict: e.SMTP_TLS_REJECT_UNAUTHORIZED !== "false" };
}
export const smtpSelected = () => !!smtp().host;
let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
function smtpTransport() {
  if (transport) return transport;
  const c = smtp();
  transport = nodemailer.createTransport({
    host: c.host, port: c.port, secure: c.secure, requireTLS: !c.secure && e_requireTls(),
    auth: c.user ? { user: c.user, pass: c.pass } : undefined, tls: { rejectUnauthorized: c.strict },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
  });
  return transport;
}
const e_requireTls = () => process.env.SMTP_REQUIRE_TLS !== "false";
/** Forget cached connections after the email settings change. */
export function resetMailer() { try { transport?.close(); } catch { /* ignore */ } transport = null; token = ""; expires = 0; }

export function mailReady() {
  if (smtpSelected()) {
    const c = smtp();
    return process.env.EMAIL_SEND_ENABLED === "true" && z.email().safeParse(c.addr).success && (!c.user || !!c.pass);
  }
  const c = cfg();
  return c.enabled && z.email().safeParse(c.mailbox).success && guid.test(c.tenant) && guid.test(c.client) && !!c.secret;
}
export const mailbox = () => (smtpSelected() ? smtp().addr : cfg().mailbox);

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

/** The same message without HTML, for mail apps that do not show it and for spam filters that expect both. */
export function plainText(html: string) {
  return html
    .replace(/<(style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => `${label.replace(/<[^>]+>/g, "").trim()}:\n${href}`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<\/(p|h[1-6]|table|ul|ol)>/gi, "\n\n")
    .replace(/<\/(div|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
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
  if (smtpSelected()) {
    try {
      const { from, addr } = smtp();
      await smtpTransport().sendMail({
        // Without a sender name, use the help desk's own. A bare address looks more like spam and tells people less.
        from: from.includes("<") ? from : { name: getSettings().appName, address: addr },
        to: recipients, subject, html, text: plainText(html),
        // Asks out-of-office replies not to answer
        headers: { "Auto-Submitted": "auto-generated" },
      });
      log("sent", null);
      return "sent";
    } catch (e: any) {
      const m = e?.responseCode === 535 || e?.code === "EAUTH" ? "The mail server rejected the SMTP user name or password" : e?.code === "ECONNECTION" || e?.code === "ETIMEDOUT" || e?.code === "ESOCKET" ? `Cannot connect to the SMTP server ${smtp().host}:${smtp().port}` : `SMTP error: ${String(e?.message || e).slice(0, 160)}`;
      log("failed", m);
      console.warn("[mail]", m);
      return "failed";
    }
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
