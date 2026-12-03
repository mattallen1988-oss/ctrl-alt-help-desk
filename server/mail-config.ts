// Email settings that an admin can enter in the app (Settings > Email) instead of editing the server environment.
// Saved settings override the matching environment variables. The password is encrypted at rest.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Express, RequestHandler } from "express";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { z } from "zod";
import { sqlite, DATA_DIR } from "./storage";
import { audit } from "./audit";
import { sendMail, layout, mailReady, resetMailer } from "./mailer";

sqlite.exec(`CREATE TABLE IF NOT EXISTS mail_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);

const KEYS = [
  "EMAIL_INTAKE_ENABLED", "EMAIL_SEND_ENABLED", "EMAIL_MAILBOX", "EMAIL_TENANT_ID", "EMAIL_CLIENT_ID", "EMAIL_CLIENT_SECRET",
  "IMAP_HOST", "IMAP_PORT", "IMAP_SECURE", "IMAP_USER", "IMAP_PASSWORD", "IMAP_FOLDER",
  "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM",
] as const;
// What the server environment said at start-up, so "Use server settings" can put it back.
const original: Record<string, string | undefined> = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

// ---- encryption of the saved password -------------------------------------------------------
function secretKey(): Buffer {
  const fromEnv = (process.env.MAIL_SECRET_KEY || "").trim();
  if (fromEnv) return crypto.createHash("sha256").update(fromEnv).digest();
  const file = path.join(DATA_DIR, "mail.key");
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  return crypto.createHash("sha256").update(fs.readFileSync(file, "utf8").trim()).digest();
}
export function seal(text: string): string {
  if (!text) return "";
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function unseal(blob: string): string | null {
  if (!blob) return "";
  try {
    const raw = Buffer.from(blob.replace(/^v1:/, ""), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

// ---- model ------------------------------------------------------------------------------------
const text = (n: number) => z.string().trim().max(n);
const port = z.coerce.number().int().min(1).max(65535);
const schema = z.object({
  provider: z.enum(["imap", "graph"]),
  preset: z.enum(["icloud", "gmail", "other"]).default("other"),
  address: text(200).default(""),
  receive: z.boolean(),
  send: z.boolean(),
  login: text(200).default(""),
  password: z.string().max(500).optional(),
  folder: text(200).default("INBOX"),
  imapHost: text(200).default(""), imapPort: port.default(993), imapSecure: z.boolean().default(true),
  smtpHost: text(200).default(""), smtpPort: port.default(587), smtpSecure: z.boolean().default(false),
  smtpLogin: text(200).default(""), fromName: text(80).default(""),
  tenant: text(80).default(""), client: text(80).default(""), secret: z.string().max(500).optional(),
});
type Cfg = z.infer<typeof schema>;
type Saved = Omit<Cfg, "password" | "secret">;

const get = (k: string) => (sqlite.prepare("SELECT value FROM mail_config WHERE key=?").get(k) as { value: string } | undefined)?.value;
const put = (k: string, v: string) => sqlite.prepare("INSERT INTO mail_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);

function saved(): { cfg: Saved; password: string | null; secret: string | null } | null {
  const raw = get("config");
  if (!raw) return null;
  try { return { cfg: JSON.parse(raw), password: unseal(get("password") || ""), secret: unseal(get("secret") || "") }; } catch { return null; }
}

function fromEnv(env: Record<string, string | undefined>): Saved & { _password: string; _secret: string } {
  const imapHost = (env.IMAP_HOST || "").trim(), smtpHost = (env.SMTP_HOST || "").trim();
  const provider = imapHost || smtpHost || !(env.EMAIL_TENANT_ID || "").trim() ? "imap" : "graph";
  const from = env.SMTP_FROM || "";
  const name = from.match(/^\s*"?([^"<]*?)"?\s*</)?.[1]?.trim() || "";
  return {
    provider, preset: /mail\.me\.com$/i.test(imapHost) ? "icloud" : /gmail\.com$/i.test(imapHost) ? "gmail" : "other",
    address: (env.EMAIL_MAILBOX || "").trim(), receive: env.EMAIL_INTAKE_ENABLED === "true", send: env.EMAIL_SEND_ENABLED === "true",
    login: (env.IMAP_USER || "").trim(), folder: (env.IMAP_FOLDER || "INBOX").trim() || "INBOX",
    imapHost, imapPort: Number(env.IMAP_PORT) || 993, imapSecure: env.IMAP_SECURE !== "false",
    smtpHost, smtpPort: Number(env.SMTP_PORT) || 587, smtpSecure: env.SMTP_SECURE === "true",
    smtpLogin: (env.SMTP_USER || "").trim() === (env.IMAP_USER || "").trim() ? "" : (env.SMTP_USER || "").trim(), fromName: name,
    tenant: (env.EMAIL_TENANT_ID || "").trim(), client: (env.EMAIL_CLIENT_ID || "").trim(),
    _password: env.IMAP_PASSWORD || env.SMTP_PASSWORD || "", _secret: env.EMAIL_CLIENT_SECRET || "",
  };
}

function apply(c: Saved, password: string, secret: string) {
  const e = process.env as Record<string, string | undefined>;
  const set = (k: string, v: string | number | boolean) => { e[k] = String(v); };
  set("EMAIL_INTAKE_ENABLED", c.receive); set("EMAIL_SEND_ENABLED", c.send); set("EMAIL_MAILBOX", c.address.toLowerCase());
  if (c.provider === "graph") {
    set("EMAIL_TENANT_ID", c.tenant); set("EMAIL_CLIENT_ID", c.client); set("EMAIL_CLIENT_SECRET", secret);
    for (const k of ["IMAP_HOST", "IMAP_USER", "IMAP_PASSWORD", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"]) set(k, "");
  } else {
    for (const k of ["EMAIL_TENANT_ID", "EMAIL_CLIENT_ID", "EMAIL_CLIENT_SECRET"]) set(k, "");
    const login = c.login || c.address;
    set("IMAP_HOST", c.imapHost); set("IMAP_PORT", c.imapPort); set("IMAP_SECURE", c.imapSecure); set("IMAP_USER", login);
    set("IMAP_PASSWORD", password); set("IMAP_FOLDER", c.folder || "INBOX");
    set("SMTP_HOST", c.smtpHost); set("SMTP_PORT", c.smtpPort); set("SMTP_SECURE", c.smtpSecure);
    set("SMTP_USER", c.smtpLogin || login); set("SMTP_PASSWORD", password);
    const name = c.fromName.replace(/["<>\r\n]/g, "").trim();
    set("SMTP_FROM", name ? `"${name}" <${c.address}>` : c.address);
  }
  resetMailer();
}

function restore() {
  for (const k of KEYS) { if (original[k] === undefined) delete process.env[k]; else process.env[k] = original[k]; }
  resetMailer();
}

/** Called once at start-up, before the mailbox workers are created. */
export function loadMailConfig() {
  const s = saved();
  if (!s) return;
  apply(s.cfg, s.password ?? "", s.secret ?? "");
}

// ---- connection tests -------------------------------------------------------------------------
function why(e: any, host: string, port: number): string {
  const code = String(e?.code || ""), msg = String(e?.response || e?.message || "");
  if (e?.authenticationFailed || /AUTHENTICATIONFAILED|authentication|535|Invalid credentials/i.test(msg + code)) return "The mail server rejected the login name or password. Many providers need an app password, not the normal password.";
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `Cannot find the mail server ${host}. Check the server name.`;
  if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|ESOCKET|ECONNECTION/.test(code)) return `Cannot connect to ${host}:${port}. Check the server name, port and security setting.`;
  if (/CERT|SELF_SIGNED|certificate/i.test(code + msg)) return "The mail server certificate is not trusted.";
  if (/Mailbox doesn't exist|NONEXISTENT|Unknown Mailbox/i.test(msg)) return "The folder was not found. Check the folder name.";
  return "Connection failed. Check the server name, port and security setting.";
}
const uniq = (a: string[]) => Array.from(new Set(a.filter(Boolean)));

async function tryImap(c: Saved, password: string) {
  const logins = uniq([c.login || c.address, (c.login || c.address).split("@")[0], c.address, c.address.split("@")[0]]).slice(0, 4);
  let last: any;
  for (const user of logins) {
    const client = new ImapFlow({ host: c.imapHost, port: c.imapPort, secure: c.imapSecure, auth: { user, pass: password }, logger: false, socketTimeout: 20000, greetingTimeout: 15000, connectionTimeout: 15000 });
    client.on("error", () => {});
    try {
      await client.connect();
      const lock = await client.getMailboxLock(c.folder || "INBOX", { readOnly: true });
      lock.release();
      await client.logout();
      return { ok: true, message: user === (c.login || c.address) ? "Signed in and found the folder." : `Signed in using the login name ${user}.`, user };
    } catch (e: any) {
      last = e;
      try { client.close(); } catch { /* ignore */ }
      if (!(e?.authenticationFailed || /AUTHENTICATIONFAILED|authentication/i.test(String(e?.response || e?.message || "")))) break;
    }
  }
  return { ok: false, message: why(last, c.imapHost, c.imapPort), user: "" };
}

async function trySmtp(c: Saved, password: string) {
  const logins = uniq([c.smtpLogin, c.login, c.address].filter((x) => x.includes("@")));
  let last: any;
  for (const user of logins.length ? logins : [""]) {
    const t = nodemailer.createTransport({ host: c.smtpHost, port: c.smtpPort, secure: c.smtpSecure, requireTLS: !c.smtpSecure && process.env.SMTP_REQUIRE_TLS !== "false", auth: user ? { user, pass: password } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
    try { await t.verify(); return { ok: true, message: "Signed in to the sending server.", user }; }
    catch (e: any) { last = e; if (!(e?.responseCode === 535 || e?.code === "EAUTH")) break; }
  }
  return { ok: false, message: why(last, c.smtpHost, c.smtpPort), user: "" };
}

async function tryGraph(c: Saved, secret: string) {
  try {
    const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(c.tenant)}/oauth2/v2.0/token`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ client_id: c.client, client_secret: secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
    });
    if (!r.ok) return { ok: false, message: `Microsoft sign-in returned HTTP ${r.status}. Check the tenant ID, client ID and secret.`, user: "" };
    const token = (await r.json()).access_token as string;
    if (c.receive) {
      const m = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(c.address)}/mailFolders/inbox?$select=id`, { redirect: "error", signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${token}` } });
      if (!m.ok) return { ok: false, message: `Signed in, but reading the mailbox returned HTTP ${m.status}.${m.status === 403 ? " Check the Mail.Read role." : ""}`, user: "" };
    }
    return { ok: true, message: "Signed in to Microsoft 365.", user: "" };
  } catch { return { ok: false, message: "Cannot reach Microsoft 365. Check the network and the IDs.", user: "" }; }
}

// ---- routes -------------------------------------------------------------------------------------
export function registerMailConfig(app: Express, admin: RequestHandler, hooks: { restart: () => void }) {
  const view = () => {
    const s = saved(), env = fromEnv(process.env as any);
    const { _password, _secret, ...envCfg } = env;
    const cfg = s ? s.cfg : envCfg;
    const hasPw = s ? !!s.password : !!_password, hasSecret = s ? !!s.secret : !!_secret;
    return { source: s ? "app" : "environment", config: cfg, passwordSet: hasPw, secretSet: hasSecret, passwordLost: !!s && ((get("password") && s.password === null) || (get("secret") && s.secret === null)), sendReady: mailReady() };
  };
  const bad = (res: any, msg: string) => res.status(400).json({ message: msg });

  /** Merge the form with what is already saved (blank password keeps the old one) and validate. */
  type Resolved = { ok: false; error: string } | { ok: true; c: Saved; pw: string; sec: string };
  function resolve(body: unknown): Resolved {
    const p = schema.safeParse(body);
    if (!p.success) return { ok: false, error: `${p.error.issues[0]?.path.join(".") || "input"}: ${p.error.issues[0]?.message}` };
    const { password, secret, ...c } = p.data;
    const s = saved(), env = fromEnv(process.env as any);
    const pw = password || (s ? s.password ?? "" : env._password);
    const sec = secret || (s ? s.secret ?? "" : env._secret);
    c.address = c.address.toLowerCase();
    if ((c.receive || c.send) && !z.email().safeParse(c.address).success) return { ok: false, error: "address: Enter the help desk email address" };
    if (c.provider === "imap") {
      if (c.receive && !c.imapHost) return { ok: false, error: "imapHost: Enter the incoming mail server" };
      if (c.send && !c.smtpHost) return { ok: false, error: "smtpHost: Enter the outgoing mail server" };
      if ((c.receive || c.send) && !pw) return { ok: false, error: "password: Enter the app password" };
    } else if (c.receive || c.send) {
      if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(c.tenant) || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(c.client)) return { ok: false, error: "tenant: Tenant ID and client ID must be GUIDs" };
      if (!sec) return { ok: false, error: "secret: Enter the client secret" };
    }
    return { ok: true, c: c as Saved, pw, sec };
  }

  app.get("/api/settings/email-config", admin, (_req, res) => res.json(view()));

  app.post("/api/settings/email-config/test", admin, async (req, res) => {
    const r = resolve(req.body);
    if (!r.ok) return bad(res, r.error);
    if (r.c.provider === "graph") return res.json({ graph: await tryGraph(r.c, r.sec) });
    const out: Record<string, unknown> = {};
    if (r.c.receive) out.imap = await tryImap(r.c, r.pw);
    if (r.c.send) out.smtp = await trySmtp(r.c, r.pw);
    if (!r.c.receive && !r.c.send) return bad(res, "receive: Turn on at least one of receiving or sending");
    res.json(out);
  });

  app.put("/api/settings/email-config", admin, (req, res) => {
    const r = resolve(req.body);
    if (!r.ok) return bad(res, r.error);
    put("config", JSON.stringify(r.c));
    put("password", r.c.provider === "imap" ? seal(r.pw) : "");
    put("secret", r.c.provider === "graph" ? seal(r.sec) : "");
    apply(r.c, r.pw, r.sec);
    hooks.restart();
    audit(req.user ?? null, "mail.config", `${r.c.provider} ${r.c.address}; receive ${r.c.receive}; send ${r.c.send}${req.body?.password || req.body?.secret ? "; password changed" : ""}`, req.ip ?? "");
    res.json(view());
  });

  app.delete("/api/settings/email-config", admin, (req, res) => {
    sqlite.prepare("DELETE FROM mail_config").run();
    restore();
    hooks.restart();
    audit(req.user ?? null, "mail.config.reset", "Saved email settings removed; server settings in use", req.ip ?? "");
    res.json(view());
  });

  app.post("/api/settings/email-config/send-test", admin, async (req, res) => {
    const to = String(req.body?.to || req.user?.email || "").trim();
    if (!z.email().safeParse(to).success) return bad(res, "to: Enter an email address");
    if (!mailReady()) return bad(res, "Sending is not turned on or is missing settings. Save the settings with sending turned on first.");
    const result = await sendMail([to], "Help desk test email", layout("Test email", ["This message confirms the help desk can send email."]), "test");
    const last = sqlite.prepare("SELECT error FROM mail_log ORDER BY id DESC LIMIT 1").get() as { error: string | null } | undefined;
    res.json({ result, to, error: result === "failed" ? last?.error || "" : "" });
  });
}
