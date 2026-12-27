// Registration: a new person gives a name and email, confirms the address from an emailed link, and may then send requests.
// Admins can approve each new person first, block somebody, or move them to another client.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, getSettings } from "./storage";
import { audit } from "./audit";
import { appLink, layout, sendMail } from "./mailer";
import { clientKey, separateClients } from "./clients";
import { accountById, addAccount, listAccounts, type Account } from "./accounts";

/** Creates the account once the address is confirmed, and tells the admins when somebody is waiting for them. */
export function register(email: string, name: string, client: string, ip: string): Account {
  const { account, added } = addAccount(email, name, client);
  if (added) {
    audit({ id: null, name: account.name }, "requester.register", `${account.email}${client ? ` (${client})` : ""}`, ip);
    if (account.status === "pending") {
      const admins = sqlite.prepare("SELECT email FROM users WHERE role='admin' AND active=1").all() as { email: string }[];
      const href = appLink("/people");
      void sendMail(admins.map((a) => a.email), "Someone is waiting for your approval", layout("A new person registered", [`${account.name} (${account.email})${client ? ` registered for ${client}` : " registered"}.`, "They cannot send requests until you approve them."], href ? { href, label: "Review registrations" } : undefined), "registration");
    }
  }
  return account;
}

export function registerRegistration(app: Express, admin: RequestHandler, ipOf: (r: Request) => string) {
  app.get("/api/requesters", admin, (_req, res) => res.json(listAccounts()));

  app.patch("/api/requesters/:id", admin, (req, res) => {
    const before = accountById(Number(req.params.id));
    if (!before) return res.status(404).json({ message: "Person not found" });
    const r = z.object({ status: z.enum(["active", "blocked"]).optional(), client: z.string().optional() }).safeParse(req.body);
    if (!r.success) return res.status(400).json({ message: "Choose Approve or Block" });
    let client = before.client;
    if (r.data.client !== undefined) {
      const hit = getSettings().departments.find((d) => d.toLowerCase() === r.data.client!.trim().toLowerCase());
      if (!separateClients() || !hit) return res.status(400).json({ message: "Choose a client from the list" });
      client = hit;
    }
    const status = r.data.status ?? before.status;
    sqlite.prepare("UPDATE requester_accounts SET status=?, client=? WHERE id=?").run(status, client, before.id);
    if (status === "blocked") signOut(before.email);
    audit(req.user, "requester.update", `${before.email}: ${before.status} to ${status}${client !== before.client ? `, ${before.client || "no client"} to ${client}` : ""}`, ipOf(req));
    if (before.status === "pending" && status === "active") {
      const key = clientKey(client), href = appLink(key ? `/for/${key}` : "/submit");
      void sendMail([before.email], `You can now use ${getSettings().appName}`, layout("Your registration is approved", ["You can now send requests. If you are asked to sign in, enter this email address and we will send you a link."], href ? { href, label: "Send a request" } : undefined), "registration");
    }
    res.json(accountById(before.id));
  });

  // Their tickets stay. They can register again.
  app.delete("/api/requesters/:id", admin, (req, res) => {
    const a = accountById(Number(req.params.id));
    if (!a) return res.status(404).json({ message: "Person not found" });
    sqlite.prepare("DELETE FROM requester_accounts WHERE id=?").run(a.id);
    signOut(a.email);
    audit(req.user, "requester.delete", a.email, ipOf(req));
    res.json({ ok: true });
  });
}

/** Ends every session and cancels every emailed link of an address. */
function signOut(email: string) {
  for (const t of ["requester_sessions", "requester_links", "requester_signups"]) sqlite.prepare(`DELETE FROM ${t} WHERE email=?`).run(email);
}
