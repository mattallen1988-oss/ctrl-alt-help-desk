// Registered requesters: people who confirmed their email address and, with separate clients, the one client they belong to.
import { sqlite, getSettings, now } from "./storage";

export type AccountStatus = "pending" | "active" | "blocked";
export type Account = { id: number; email: string; name: string; client: string; status: AccountStatus; created: string };

sqlite.exec(`CREATE TABLE IF NOT EXISTS requester_accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, client TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requester_signups (hash TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, client_key TEXT NOT NULL DEFAULT '', expires INTEGER NOT NULL);`);

export const mustRegister = () => getSettings().requireRegistration;
/** Registering includes signing in, so either setting asks for it. */
export const mustSignIn = () => getSettings().requireSignIn || mustRegister();

export const accountOf = (email: string) => sqlite.prepare("SELECT * FROM requester_accounts WHERE email=?").get(email.trim().toLowerCase()) as Account | undefined;
export const accountById = (id: number) => sqlite.prepare("SELECT * FROM requester_accounts WHERE id=?").get(id) as Account | undefined;
export const listAccounts = () => sqlite.prepare("SELECT * FROM requester_accounts ORDER BY status='pending' DESC, name COLLATE NOCASE, id").all() as Account[];
export const isBlocked = (email: string) => mustRegister() && accountOf(email)?.status === "blocked";

/** Adds an account for a confirmed address. An address that is already registered keeps its account and its client. */
export function addAccount(email: string, name: string, client: string): { account: Account; added: boolean } {
  const status: AccountStatus = getSettings().approveRegistrations ? "pending" : "active";
  const added = sqlite.prepare("INSERT OR IGNORE INTO requester_accounts(email,name,client,status,created) VALUES(?,?,?,?,?)").run(email.trim().toLowerCase(), name, client, status, now()).changes > 0;
  return { account: accountOf(email)!, added };
}
