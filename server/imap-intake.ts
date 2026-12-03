// Email-to-ticket intake over plain IMAP (Dovecot, Exchange IMAP, Gmail, Zoho, Fastmail and similar).
// Read-only: the worker never changes, moves or deletes mail in the mailbox.
import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { z } from "zod";
import { sqlite } from "./storage";
import type { MailFile, MailReceipt } from "./email-intake";

type Input = { subject: string; description: string; requesterEmail: string; requesterName: string; type: string; priority: string; category: string };
type State = { scope: string; activated: string; uid_validity: string | null; last_uid: number; last_success: string | null };
const interval = 60_000;
const maxBytes = 25 * 1024 * 1024;

export function imapConfig(env: NodeJS.ProcessEnv = process.env) {
  const port = Number(env.IMAP_PORT) || (env.IMAP_SECURE === "false" ? 143 : 993);
  const user = (env.IMAP_USER || "").trim();
  const mailbox = (env.EMAIL_MAILBOX || (z.email().safeParse(user).success ? user : "")).trim().toLowerCase();
  return {
    host: (env.IMAP_HOST || "").trim(), port, secure: env.IMAP_SECURE !== "false", user, pass: env.IMAP_PASSWORD || "",
    folder: (env.IMAP_FOLDER || "INBOX").trim() || "INBOX", mailbox, strictTls: env.IMAP_TLS_REJECT_UNAUTHORIZED !== "false",
  };
}
export const imapSelected = () => !!(process.env.IMAP_HOST || "").trim();

function textOf(p: { text?: string | false; html?: string | false }) {
  let t = typeof p.text === "string" && p.text.trim() ? p.text : typeof p.html === "string" ? p.html : "";
  if (!(typeof p.text === "string" && p.text.trim()) && t)
    t = t.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/(?:div|p|li)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&amp;/gi, "&");
  return t.trim();
}

export function createImapWorker(
  create: (input: Input, receipt: MailReceipt, files: () => Promise<MailFile[]>) => Promise<unknown>,
  opts: { team?: string } = {},
) {
  const c = imapConfig();
  const enabled = process.env.EMAIL_INTAKE_ENABLED === "true";
  const ready = enabled && !!c.host && !!c.user && !!c.pass && z.email().safeParse(c.mailbox).success;
  const scope = `imap:${c.host}:${c.user.toLowerCase()}:${c.folder}`;
  let running = false, error = "", retryAt = 0, failures = 0, stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const clock = () => new Date().toISOString();
  const row = () => sqlite.prepare("SELECT * FROM imap_sync WHERE scope=?").get(scope) as State | undefined;
  const init = () => { sqlite.prepare("INSERT OR IGNORE INTO imap_sync(scope,activated) VALUES(?,?)").run(scope, clock()); };

  function friendly(e: any) {
    const code = String(e?.code || e?.responseStatus || "");
    if (e?.authenticationFailed || /AUTHENTICATIONFAILED|authentication/i.test(String(e?.response || e?.message || ""))) return "The mail server rejected the user name or password. Check IMAP_USER and IMAP_PASSWORD (many providers need an app password).";
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `Cannot find the mail server ${c.host}. Check IMAP_HOST.`;
    if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET/.test(code)) return `Cannot connect to ${c.host}:${c.port}. Check IMAP_HOST, IMAP_PORT, IMAP_SECURE and the firewall.`;
    if (/CERT|SELF_SIGNED|certificate/i.test(code + " " + (e?.message || ""))) return "The mail server certificate is not trusted. Use a valid certificate, or set IMAP_TLS_REJECT_UNAUTHORIZED=false for an internal server.";
    if (/Mailbox doesn't exist|NONEXISTENT|Unknown Mailbox/i.test(String(e?.response || e?.message || ""))) return `The folder ${c.folder} does not exist. Check IMAP_FOLDER.`;
    return "Mailbox check failed. Verify the IMAP settings and network connectivity.";
  }

  async function run() {
    if (!ready || running || stopped || Date.now() < retryAt) return;
    running = true;
    const client = new ImapFlow({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass }, logger: false, tls: { rejectUnauthorized: c.strictTls }, socketTimeout: 60_000, greetingTimeout: 20_000, connectionTimeout: 20_000 });
    client.on("error", () => {});
    try {
      init();
      await client.connect();
      const lock = await client.getMailboxLock(c.folder, { readOnly: true });
      try {
        const mb: any = client.mailbox;
        const validity = String(mb.uidValidity);
        let s = row()!;
        const fresh = s.uid_validity === null;
        if (fresh) {
          // First activation: ignore everything already in the folder
          const top = Math.max(0, Number(mb.uidNext || 1) - 1);
          sqlite.prepare("UPDATE imap_sync SET uid_validity=?,last_uid=? WHERE scope=?").run(validity, top, scope);
        } else if (s.uid_validity !== validity) {
          // The server renumbered the folder. Re-read mail received since activation; receipts prevent duplicates.
          sqlite.prepare("UPDATE imap_sync SET uid_validity=?,last_uid=0 WHERE scope=?").run(validity, scope);
        }
        s = row()!;
        const activated = Date.parse(s.activated);
        const query = s.last_uid > 0 ? { uid: `${s.last_uid + 1}:*` } : { since: new Date(activated - 86400000) };
        const found = ((await client.search(query, { uid: true })) || []).filter((u) => u > s.last_uid).sort((a, b) => a - b);
        for (let i = 0; i < found.length && i < 200; i += 25) {
          const chunk = found.slice(i, i + 25);
          const msgs: any[] = [];
          for await (const m of client.fetch(chunk.join(","), { uid: true, internalDate: true, size: true, source: { maxLength: maxBytes } }, { uid: true })) msgs.push(m);
          msgs.sort((a, b) => a.uid - b.uid);
          for (const m of msgs) {
            const received = m.internalDate ? new Date(m.internalDate).getTime() : Date.now();
            const done = () => sqlite.prepare("UPDATE imap_sync SET last_uid=? WHERE scope=?").run(m.uid, scope);
            if (received < activated || !m.source || (m.size && m.size > maxBytes)) { done(); continue; }
            const p = await simpleParser(m.source);
            const from = p.from?.value?.[0];
            const address = from?.address?.trim().toLowerCase();
            const hdr = (n: string) => String(p.headers.get(n) ?? "").trim().toLowerCase();
            const auto = (hdr("auto-submitted") && hdr("auto-submitted") !== "no") || /^(bulk|junk|list)$/.test(hdr("precedence")) || hdr("return-path") === "<>" || !!hdr("x-autoreply") || !!hdr("x-autorespond");
            if (!address || !z.email().safeParse(address).success || address === c.mailbox || /^(mailer-daemon|postmaster)@/i.test(address) || auto) { done(); continue; }
            const text = textOf(p);
            const input: Input = {
              subject: (p.subject?.trim() || "(No subject)").slice(0, 200),
              description: text.slice(0, 20000) + (text.length > 20000 ? "\n[Full text in original email.]" : ""),
              requesterEmail: address, requesterName: (from?.name?.trim() || address).slice(0, 120), type: "incident", priority: "normal", category: "Other",
            };
            const key = createHash("sha256").update(JSON.stringify([address, p.messageId || `${validity}:${m.uid}`])).digest("hex");
            const files = async (): Promise<MailFile[]> =>
              (p.attachments || []).filter((a: any) => a.contentDisposition !== "inline" && !a.related && Buffer.isBuffer(a.content)).slice(0, 10).map((a: any) => ({ name: String(a.filename || "attachment"), bytes: a.content as Buffer }));
            await create(input, { mailbox: scope, key, ...(opts.team ? { team: opts.team } : {}) }, files);
            done();
          }
        }
        sqlite.prepare("UPDATE imap_sync SET last_success=? WHERE scope=?").run(clock(), scope);
      } finally {
        lock.release();
      }
      error = ""; failures = 0; retryAt = 0;
    } catch (e: any) {
      error = friendly(e);
      failures++;
      retryAt = Date.now() + 1000 * Math.min(900, 60 * 2 ** Math.min(4, failures - 1));
      console.warn("[imap intake]", error, e?.code || e?.message || "");
    } finally {
      try { await client.logout(); } catch { try { client.close(); } catch { /* ignore */ } }
      running = false;
    }
  }

  return {
    team: opts.team || "", run,
    start() { if (ready) { init(); void run(); timer = setInterval(() => void run(), interval); timer.unref(); } },
    stop() { stopped = true; if (timer) clearInterval(timer); },
    status() {
      const s = ready ? row() : undefined;
      return {
        provider: "imap" as const, enabled, ready, mailbox: c.mailbox || c.user, running,
        error: enabled && !ready ? "Missing or invalid IMAP settings. Set IMAP_HOST, IMAP_USER, IMAP_PASSWORD and EMAIL_MAILBOX." : error,
        lastSuccess: s?.last_success || null, activated: s?.activated || null, retryAt: retryAt > Date.now() ? new Date(retryAt).toISOString() : null,
        imported: ready ? (sqlite.prepare("SELECT COUNT(*) n FROM email_receipts WHERE mailbox=?").get(scope) as { n: number }).n : 0,
      };
    },
  };
}
