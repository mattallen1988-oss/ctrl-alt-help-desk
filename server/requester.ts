// My tickets: lets a requester see every request they have sent, without an agent account.
// Identity comes from a one-time email link (needs email sending + PUBLIC_URL) or from Microsoft sign-in.
// Sessions are stored hashed. Ticket access reuses the existing status page routes after an ownership check.
import crypto from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { sqlite, ticketStore, getSettings, now } from "./storage";
import { mailReady, sendMail, layout, appLink } from "./mailer";
import { mainTicket } from "./merge";
import { clientByKey, clientKey, clientOfEmail, separateClients } from "./clients";
import { accountOf, isBlocked, mustRegister } from "./accounts";
import { register } from "./registration";

const LINK_MINUTES = 15;
const SESSION_HOURS = 12;

sqlite.exec(`CREATE TABLE IF NOT EXISTS requester_links (hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS requester_sessions (hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL, created TEXT NOT NULL);`);

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const token = () => crypto.randomBytes(32).toString("base64url");
const emailOk = (s: string) => z.string().email().max(200).safeParse(s).success;

const cookieValue = (req: Request, name: string) => {
  const part = (req.headers.cookie || "").split(/;\s*/).find((x) => x.startsWith(name + "="));
  return part ? part.slice(name.length + 1) : undefined;
};
const readToken = (req: Request) => cookieValue(req, "__Host-hd_req") ?? cookieValue(req, "hd_req");

export function createRequesterSession(email: string) {
  const t = token();
  const expires = Date.now() + SESSION_HOURS * 3600000;
  sqlite.prepare("INSERT INTO requester_sessions(hash,email,expires,created) VALUES(?,?,?,?)").run(sha(t), email.trim().toLowerCase(), expires, now());
  return { token: t, expires };
}

export function setRequesterCookie(res: Response, secure: boolean, t: string, expires: number) {
  res.cookie(secure ? "__Host-hd_req" : "hd_req", t, { httpOnly: true, sameSite: "lax", secure, path: "/", expires: new Date(expires) });
}

/** The verified email of the signed-in requester, or null. */
export function requesterEmailOf(req: Request): string | null {
  const t = readToken(req);
  if (!t) return null;
  const r = sqlite.prepare("SELECT email, expires FROM requester_sessions WHERE hash=?").get(sha(t)) as { email: string; expires: number } | undefined;
  if (!r) return null;
  if (r.expires < Date.now()) {
    sqlite.prepare("DELETE FROM requester_sessions WHERE hash=?").run(sha(t));
    return null;
  }
  return isBlocked(r.email) ? null : r.email;
}

function sweep() {
  const t = Date.now();
  sqlite.prepare("DELETE FROM requester_links WHERE expires<?").run(t);
  sqlite.prepare("DELETE FROM requester_signups WHERE expires<?").run(t);
  sqlite.prepare("DELETE FROM requester_sessions WHERE expires<?").run(t);
}

/** Name and contact details from the person's most recent ticket, used to pre-fill the next request. */
export function requesterProfile(email: string) {
  const account = accountOf(email);
  // With separate clients, a ticket somebody at another client sent with this address must not fill in their details here
  const client = clientOfEmail(email);
  const last = (separateClients()
    ? sqlite.prepare("SELECT id FROM tickets WHERE requester_email=? AND department=? COLLATE NOCASE ORDER BY id DESC LIMIT 1").get(email, client ?? "")
    : sqlite.prepare("SELECT id FROM tickets WHERE requester_email=? ORDER BY id DESC LIMIT 1").get(email)) as { id: number } | undefined;
  const t = last ? ticketStore.raw(last.id) : undefined;
  return { name: t?.requesterName || account?.name || "", phone: t?.phone ?? "", department: t?.department ?? "", workShift: t?.workShift ?? "" };
}

/** Whether an emailed sign-in link may go to this address: it is registered, has tickets, is an agent, or is on an allowed domain. */
export function mayReceiveLink(email: string) {
  if (isBlocked(email)) return false;
  if (mustRegister() && accountOf(email)) return true;
  if (sqlite.prepare("SELECT 1 FROM tickets WHERE requester_email=? LIMIT 1").get(email)) return true;
  if (sqlite.prepare("SELECT 1 FROM users WHERE lower(email)=? AND active=1").get(email)) return true;
  const domains = getSettings().signInDomains.split(/[\s,;]+/).map((d) => d.replace(/^@/, "").toLowerCase()).filter(Boolean);
  return domains.includes(email.split("@")[1] ?? "");
}

type Limit = (key: string) => boolean;

export function registerRequester(app: Express, deps: { limiter: (max: number, windowMs: number) => Limit; ipOf: (r: Request) => string }) {
  const { ipOf } = deps;
  const linkIp = deps.limiter(8, 15 * 60000);
  const linkEmail = deps.limiter(3, 15 * 60000);
  const verifyIp = deps.limiter(20, 15 * 60000);
  setInterval(sweep, 10 * 60000).unref();
  sweep();

  const noStore = (_req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "no-store");
    next();
  };
  app.use("/api/my", noStore);

  const owned = (email: string) => (sqlite.prepare("SELECT id FROM tickets WHERE requester_email=? ORDER BY id DESC LIMIT 1").get(email) as { id: number } | undefined);

  app.get("/api/my/session", (req, res) => {
    const email = requesterEmailOf(req);
    if (!email) return res.json({ email: null });
    // The most recent ticket supplies name and contact details so the next request needs fewer fields
    const account = accountOf(email)?.status ?? "none";
    res.json({ email, ...requesterProfile(email), clientKey: clientKey(clientOfEmail(email)), ...(mustRegister() ? { account } : {}) });
  });

  const sendSignInLink = (email: string) => {
    const t = token();
    sqlite.prepare("INSERT INTO requester_links(hash,email,expires) VALUES(?,?,?)").run(sha(t), email, Date.now() + LINK_MINUTES * 60000);
    const link = appLink(`/my/signin/${t}`);
    void sendMail(
      [email],
      `Your ${getSettings().appName} sign-in link`,
      layout("See your IT requests", [`Use this link to see your requests. It works once and expires in ${LINK_MINUTES} minutes.`, "If you did not ask for it, you can ignore this email."], { href: link, label: "Open my requests" }, "Anyone with this link can see your requests until it is used or expires. Do not forward it."),
      "requester-link",
    );
  };

  app.post("/api/my/register", (req, res) => {
    if (!getSettings().portalEnabled || !mustRegister()) return res.status(403).json({ message: "Registration is turned off" });
    const r = z.object({ name: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().email().max(200), client: z.string().max(100).default("") }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "Enter your name and a valid email" });
    const { name, email, client: key } = r.data;
    // The private link decides the client, the same as for a request
    const client = clientByKey(key);
    if (separateClients() && !client) return res.status(400).json({ message: "Open the request link you were given, then register from there." });
    if (!linkIp(ipOf(req)) || !linkEmail(email)) return res.status(429).json({ message: "Too many requests. Try again in 15 minutes." });
    // Somebody signed in has already confirmed this address
    if (requesterEmailOf(req) === email) {
      register(email, name, client ?? "", ipOf(req));
      return res.json({ ok: true, done: true });
    }
    if (!(mailReady() && getSettings().publicUrl)) return res.status(503).json({ message: "Registration emails are not set up here. Contact the help desk." });
    // The answer is the same for a new, registered or blocked address. Only the owner of the mailbox learns which it is.
    if (accountOf(email)) {
      if (!isBlocked(email)) sendSignInLink(email);
    } else {
      const t = token();
      sqlite.prepare("INSERT INTO requester_signups(hash,email,name,client_key,expires) VALUES(?,?,?,?,?)").run(sha(t), email, name, client ? key : "", Date.now() + LINK_MINUTES * 60000);
      void sendMail(
        [email],
        `Confirm your email for ${getSettings().appName}`,
        layout("Confirm your email", [`Use this link to finish registering. It works once and expires in ${LINK_MINUTES} minutes.`, "If you did not ask for it, you can ignore this email and nothing will happen."], { href: appLink(`/my/signin/${t}`), label: "Confirm and sign in" }, "Do not forward this link."),
        "requester-register",
      );
    }
    res.json({ ok: true });
  });

  app.post("/api/my/link", async (req, res) => {
    if (!getSettings().portalEnabled) return res.status(403).json({ message: "The request portal is turned off" });
    if (!(mailReady() && getSettings().publicUrl)) return res.status(503).json({ message: "Email sign-in links are not set up here. Use Microsoft sign-in or the link in your request emails." });
    const r = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "email: Enter a valid email" });
    if (!linkIp(ipOf(req)) || !linkEmail(r.data.email)) return res.status(429).json({ message: "Too many requests. Try again in 15 minutes." });
    // Same answer whether or not the address has tickets, and mail only goes to addresses that do
    if (mayReceiveLink(r.data.email)) sendSignInLink(r.data.email);
    res.json({ ok: true });
  });

  app.post("/api/my/verify", (req, res) => {
    if (!verifyIp(ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const r = z.object({ token: z.string().min(20).max(100) }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "This sign-in link is not valid. Ask for a new one." });
    const signup = sqlite.prepare("DELETE FROM requester_signups WHERE hash=? RETURNING email, name, client_key, expires").get(sha(r.data.token)) as { email: string; name: string; client_key: string; expires: number } | undefined;
    if (signup) {
      const client = clientByKey(signup.client_key);
      // The client's link may have been replaced since, and then it no longer lets anybody in
      if (signup.expires < Date.now() || !mustRegister() || isBlocked(signup.email) || (separateClients() && !client)) return res.status(400).json({ message: "This link has expired or no longer works. Register again." });
      const { email } = register(signup.email, signup.name, client ?? "", ipOf(req));
      const s = createRequesterSession(email);
      setRequesterCookie(res, req.secure, s.token, s.expires);
      return res.json({ ok: true, email, registered: true });
    }
    // Consume in one statement so a link cannot be used twice
    const row = sqlite.prepare("DELETE FROM requester_links WHERE hash=? RETURNING email, expires").get(sha(r.data.token)) as { email: string; expires: number } | undefined;
    if (!row || row.expires < Date.now()) return res.status(400).json({ message: "This sign-in link has expired or was already used. Ask for a new one." });
    const s = createRequesterSession(row.email);
    setRequesterCookie(res, req.secure, s.token, s.expires);
    res.json({ ok: true, email: row.email });
  });

  app.post("/api/my/logout", (req, res) => {
    const t = readToken(req);
    if (t) sqlite.prepare("DELETE FROM requester_sessions WHERE hash=?").run(sha(t));
    res.clearCookie("hd_req", { path: "/" });
    res.clearCookie("__Host-hd_req", { path: "/", secure: true });
    res.json({ ok: true });
  });

  const signedIn = (req: Request, res: Response) => {
    const email = requesterEmailOf(req);
    if (!email) res.status(401).json({ message: "Sign in to see your requests" });
    return email;
  };

  /** A registered person sees only requests of their own client, also when somebody elsewhere typed this address by mistake. */
  const theirs = (email: string, t: { department: string }) => {
    const client = separateClients() && mustRegister() ? accountOf(email)?.client : "";
    return !client || !t.department || t.department.toLowerCase() === client.toLowerCase();
  };

  app.get("/api/my/tickets", (req, res) => {
    const email = signedIn(req, res);
    if (!email) return;
    const rows = sqlite.prepare("SELECT id FROM tickets WHERE requester_email=? ORDER BY updated_at DESC, id DESC LIMIT 300").all(email) as { id: number }[];
    const list = rows.flatMap(({ id }) => {
      const t = ticketStore.raw(id);
      if (!t || !theirs(email, t)) return [];
      // A merged request follows the status of the request it was combined into
      const main = mainTicket(t);
      const full = ticketStore.decorate(main);
      return [{
        id: t.id,
        subject: t.subject,
        status: main.status,
        type: t.type,
        createdAt: t.createdAt,
        updatedAt: main.updatedAt > t.updatedAt ? main.updatedAt : t.updatedAt,
        resolvedAt: main.resolvedAt,
        assigneeName: full.assigneeName,
        mergedInto: t.mergedInto ?? null,
        waitingOnYou: main.status === "pending",
      }];
    });
    res.json(list);
  });

  // /api/my/tickets/:id/... is the same as the status page routes, once the ticket is confirmed to be theirs.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const [path, query] = req.url.split("?");
    const m = path.match(/^\/api\/my\/tickets\/(\d+)(\/.*)?$/);
    if (!m) return next();
    const email = signedIn(req, res);
    if (!email) return;
    const t = ticketStore.raw(Number(m[1]));
    if (!t || !t.accessKey || t.requesterEmail.trim().toLowerCase() !== email || !theirs(email, t)) return res.status(404).json({ message: "We could not find that request." });
    req.url = `/api/portal/tickets/${t.id}/${t.accessKey}${m[2] ?? ""}${query ? "?" + query : ""}`;
    next();
  });
}
