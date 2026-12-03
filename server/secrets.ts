// Encryption at rest for stored secrets. One key protects every saved secret (settings, mail password,
// Microsoft secrets, two-step sign-in seeds). The key comes from MAIL_SECRET_KEY, or from DATA_DIR/mail.key,
// which is created on first use. Backups carry that key file so a restore onto a new server can read the secrets.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = () => process.env.DATA_DIR || path.resolve(process.cwd(), "data");
export const KEY_FILE = "mail.key";
let cached: Buffer | null = null;

export function secretKey(): Buffer {
  if (cached) return cached;
  const fromEnv = (process.env.MAIL_SECRET_KEY || "").trim();
  if (fromEnv) return (cached = crypto.createHash("sha256").update(fromEnv).digest());
  const file = path.join(dataDir(), KEY_FILE);
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  return (cached = crypto.createHash("sha256").update(fs.readFileSync(file, "utf8").trim()).digest());
}

export const isSealed = (v: unknown): v is string => typeof v === "string" && v.startsWith("v1:");

export function seal(text: string): string {
  if (!text) return "";
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

/** Returns the text, or null when the value cannot be read with this server's key. */
export function unseal(blob: string): string | null {
  if (!blob) return "";
  try {
    const raw = Buffer.from(blob.replace(/^v1:/, ""), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

export const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
