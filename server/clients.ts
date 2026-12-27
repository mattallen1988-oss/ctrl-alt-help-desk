// Separate clients: one help desk for several companies that must not learn about each other.
// With the setting on, each department is a client with its own private request link. The public side never lists the
// departments, takes the client only from the link, and shows a notice or article only to the client it was written for.
// Staff still see every ticket in one place.
import type { Express, Request, RequestHandler } from "express";
import crypto from "node:crypto";
import { sqlite, getSettings } from "./storage";
import { audit } from "./audit";
import { accountOf } from "./accounts";

sqlite.exec("CREATE TABLE IF NOT EXISTS client_links (name TEXT PRIMARY KEY COLLATE NOCASE, key TEXT NOT NULL UNIQUE)");

export const separateClients = () => getSettings().separateClients;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// The random part keeps one client from guessing another's link. The name in front is their own.
const newKey = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "client"}-${crypto.randomBytes(8).toString("hex")}`;

/** The private link key of a client, made on first use. Null when the feature is off or the client is not on the list. */
export function clientKey(name: string | null | undefined): string | null {
  if (!name || !separateClients()) return null;
  const listed = getSettings().departments.find((d) => same(d, name));
  if (!listed) return null;
  sqlite.prepare("INSERT OR IGNORE INTO client_links(name,key) VALUES(?,?)").run(listed, newKey(listed));
  return (sqlite.prepare("SELECT key FROM client_links WHERE name=?").get(listed) as { key: string }).key;
}

/** The client a link belongs to, or null. A client taken off the department list loses its link. */
export function clientByKey(key: unknown): string | null {
  if (typeof key !== "string" || !key || !separateClients()) return null;
  const row = sqlite.prepare("SELECT name FROM client_links WHERE key=?").get(key) as { name: string } | undefined;
  return row ? getSettings().departments.find((d) => same(d, row.name)) ?? null : null;
}

/** The client an address belongs to: the one it registered with, or else the one on its tickets, only when all of its tickets agree. Someone can type another person's address by mistake. */
export function clientOfEmail(email: string): string | null {
  if (!email || !separateClients()) return null;
  const registered = accountOf(email)?.client;
  if (registered) return registered;
  const rows = sqlite.prepare("SELECT DISTINCT department FROM tickets WHERE lower(requester_email)=? AND department<>'' LIMIT 2").all(email.trim().toLowerCase()) as { department: string }[];
  return rows.length === 1 ? rows[0].department : null;
}

/**
 * Which notices this visitor may read. `client` is "" for one meant for everybody.
 * With a link, only that client's. Without one, staff see all and anybody else only the general ones.
 */
export function noticeFilter(req: Request): (client: string) => boolean {
  if (!separateClients()) return () => true;
  if (req.query.client === undefined && req.user) return () => true;
  const mine = clientByKey(req.query.client);
  return (client) => client === "" || (mine !== null && same(client, mine));
}

/** The same for a known issue, which comes from a ticket. One without a client is not shown, because nobody chose who may read it. */
export function knownIssueFilter(req: Request): (client: string) => boolean {
  const sees = noticeFilter(req);
  return (client) => (client !== "" || !separateClients()) && sees(client);
}

/** True when two tickets belong to different clients, so nothing may be shared between them. */
export const differentClients = (a: { department: string }, b: { department: string }) => separateClients() && !same(a.department, b.department);

/** Checks the client chosen for a notice. Staff must choose, so that a notice for one client is not shown to all by accident. */
export function noticeClient(value: unknown): string {
  if (!separateClients()) return typeof value === "string" ? value : "";
  if (value === "") return "";
  const hit = typeof value === "string" ? getSettings().departments.find((d) => same(d, value)) : undefined;
  if (!hit) throw Object.assign(new Error("Choose which client this is for, or All clients"), { status: 400 });
  return hit;
}

export function registerClients(app: Express, admin: RequestHandler) {
  for (const table of ["outage_posts", "maintenance_windows", "kb_articles"]) {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.length && !cols.some((c) => c.name === "client")) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN client TEXT NOT NULL DEFAULT ''`);
  }

  // The name goes only to somebody who already has the link
  app.get("/api/public/client/:key", (req, res) => {
    res.set("Cache-Control", "no-store");
    const name = clientByKey(req.params.key);
    if (!name) return res.status(404).json({ message: "This request link is not valid. Ask for a new one." });
    res.json({ name });
  });

  app.get("/api/settings/clients", admin, (_req, res) => res.json(separateClients() ? getSettings().departments.map((name) => ({ name, key: clientKey(name) })) : []));

  // A new link for a client whose link got out. The old one stops working at once; ticket links are not affected.
  app.post("/api/settings/clients/new-link", admin, (req, res) => {
    const name = getSettings().departments.find((d) => same(d, String(req.body?.name ?? "")));
    if (!name || !separateClients()) return res.status(404).json({ message: "Client not found" });
    sqlite.prepare("INSERT INTO client_links(name,key) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET key=excluded.key").run(name, newKey(name));
    audit(req.user, "client.new-link", name, req.ip);
    res.json({ name, key: clientKey(name) });
  });
}
