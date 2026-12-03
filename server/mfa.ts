// Agent sign-in hardening: authenticator-app codes (TOTP, RFC 6238), a forced-setup policy,
// and admin resets. Works with Microsoft Authenticator, Google Authenticator, Authy and others.
import { seal, unseal, isSealed } from "./secrets";
import type { Express, Request, RequestHandler, Response, NextFunction } from "express";
import crypto from "node:crypto";
import QRCode from "qrcode";
import { sqlite, getSettings, now, sessionStore, userStore } from "./storage";
import { audit } from "./audit";

sqlite.exec(`CREATE TABLE IF NOT EXISTS user_mfa (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL, last_step INTEGER NOT NULL DEFAULT 0
)`);

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(buf: Buffer) {
  let bits = 0, value = 0, out = "";
  for (const b of Array.from(buf)) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s: string) {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
export function totp(secret: string, step: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const stepNow = () => Math.floor(Date.now() / 30000);

type Row = { user_id: number; secret: string; enabled: number; last_step: number };
const get = (userId: number) => {
  const r = sqlite.prepare("SELECT * FROM user_mfa WHERE user_id=?").get(userId) as Row | undefined;
  if (!r) return r;
  // The seed is stored encrypted. A seed that cannot be read counts as no code matching, so an admin resets it.
  return { ...r, secret: isSealed(r.secret) ? unseal(r.secret) ?? "" : r.secret };
};
// Encrypt seeds saved by older versions.
for (const r of sqlite.prepare("SELECT user_id, secret FROM user_mfa").all() as { user_id: number; secret: string }[]) {
  if (!isSealed(r.secret)) sqlite.prepare("UPDATE user_mfa SET secret=? WHERE user_id=?").run(seal(r.secret), r.user_id);
}
export const mfaEnabled = (userId: number) => !!get(userId)?.enabled;

/** Checks a 6-digit code (one step of clock drift allowed) and blocks reuse of the same code. */
export function verifyCode(userId: number, code: string, pending = false) {
  const r = get(userId);
  if (!r || (!pending && !r.enabled)) return false;
  const c = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  const s = stepNow();
  for (const step of [s - 1, s, s + 1]) {
    if (step <= r.last_step) continue;
    if (crypto.timingSafeEqual(Buffer.from(totp(r.secret, step)), Buffer.from(c))) {
      sqlite.prepare("UPDATE user_mfa SET last_step=? WHERE user_id=?").run(step, userId);
      return true;
    }
  }
  return false;
}

/** True when this signed-in agent must set up MFA before doing anything else. */
export function mfaSetupRequired(req: Request) {
  if (!req.user || !req.sessionToken || !getSettings().requireMfa) return false;
  if (sessionStore.method(req.sessionToken) === "entra") return false; // Entra ID enforces its own MFA
  return !mfaEnabled(req.user.id);
}

const OPEN = [/^\/api\/auth\//, /^\/api\/account\/mfa/, /^\/api\/public\//, /^\/api\/portal\//, /^\/api\/health$/, /^\/api\/v1\//, /^\/api\/teams\/outgoing$/, /^\/api\/entra\//];
export function enforceMfa(req: Request, res: Response, next: NextFunction) {
  if (!OPEN.some((r) => r.test(req.originalUrl.split("?")[0])) && mfaSetupRequired(req)) {
    return res.status(403).json({ message: "Set up two-step sign-in to continue.", mfaSetupRequired: true });
  }
  next();
}

export function registerMfa(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/account/mfa", agent, (req, res) => res.json({ enabled: mfaEnabled(req.user!.id), required: getSettings().requireMfa, setupRequired: mfaSetupRequired(req) }));

  app.post("/api/account/mfa/setup", agent, async (req, res) => {
    if (mfaEnabled(req.user!.id)) return res.status(409).json({ message: "Two-step sign-in is already on. Turn it off first to move it to a new device." });
    const secret = base32(crypto.randomBytes(20));
    sqlite.prepare("INSERT INTO user_mfa(user_id,secret,enabled,created,last_step) VALUES(?,?,0,?,0) ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret, enabled=0, created=excluded.created, last_step=0").run(req.user!.id, seal(secret), now());
    const issuer = getSettings().appName;
    const uri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(req.user!.email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
    res.json({ secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
  });

  app.post("/api/account/mfa/enable", agent, (req, res) => {
    if (!verifyCode(req.user!.id, req.body?.code, true)) return res.status(400).json({ message: "That code did not match. Check the time on your phone and try the newest code." });
    sqlite.prepare("UPDATE user_mfa SET enabled=1 WHERE user_id=?").run(req.user!.id);
    audit(req.user, "mfa.enable", req.user!.email, req.ip);
    res.json({ ok: true });
  });

  app.post("/api/account/mfa/disable", agent, (req, res) => {
    if (getSettings().requireMfa) return res.status(400).json({ message: "Two-step sign-in is required for everyone. Ask an admin to reset it if you changed phones." });
    if (!verifyCode(req.user!.id, req.body?.code)) return res.status(400).json({ message: "That code did not match." });
    sqlite.prepare("DELETE FROM user_mfa WHERE user_id=?").run(req.user!.id);
    audit(req.user, "mfa.disable", req.user!.email, req.ip);
    res.json({ ok: true });
  });

  // Lost phone: an admin clears MFA and signs the agent out everywhere
  app.post("/api/users/:id/mfa/reset", admin, (req, res) => {
    const u = userStore.get(Number(req.params.id));
    if (!u) return res.status(404).json({ message: "User not found" });
    sqlite.prepare("DELETE FROM user_mfa WHERE user_id=?").run(u.id);
    sessionStore.destroyForUser(u.id);
    audit(req.user, "mfa.reset", u.email, req.ip);
    res.json({ ok: true });
  });

  app.get("/api/users/mfa", admin, (_req, res) => {
    const rows = sqlite.prepare("SELECT user_id FROM user_mfa WHERE enabled=1").all() as { user_id: number }[];
    res.json(rows.map((r) => r.user_id));
  });
}
