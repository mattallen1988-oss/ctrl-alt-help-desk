// Vendor quotes on tickets: compare several quotes, attach the quote file, base a purchase approval on one,
// and keep a vendor history. Quotes are internal; requesters never see them.
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, now } from "./storage";
import { toCsv } from "./governance";
import { audit } from "./audit";
import { localDate } from "./jobs";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, vendor TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', cents INTEGER NOT NULL, valid_until TEXT, note TEXT NOT NULL DEFAULT '', attachment_id INTEGER, by_name TEXT NOT NULL, created TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS quotes_ticket ON quotes(ticket_id);
CREATE INDEX IF NOT EXISTS quotes_vendor ON quotes(vendor COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS vendors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS vendors_name ON vendors(name COLLATE NOCASE);
`);
const hasCol = (t: string, c: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((x) => x.name === c);
if (!hasCol("purchase_approvals", "quote_id")) sqlite.exec("ALTER TABLE purchase_approvals ADD COLUMN quote_id INTEGER");
if (!hasCol("purchase_approvals", "vendor")) sqlite.exec("ALTER TABLE purchase_approvals ADD COLUMN vendor TEXT NOT NULL DEFAULT ''");

const err = (status: number, message: string) => Object.assign(new Error(message), { status });
const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
type Q = { id: number; ticket_id: number; vendor: string; ref: string; cents: number; valid_until: string | null; note: string; attachment_id: number | null; by_name: string; created: string };

/** Quotes on a ticket with the lowest one marked (only when there is something to compare against). */
export function ticketQuotes(ticketId: number) {
  const rows = sqlite.prepare("SELECT * FROM quotes WHERE ticket_id=? ORDER BY cents, id").all(ticketId) as Q[];
  const today = localDate(), min = rows.length > 1 ? rows[0].cents : -1;
  const used = new Map((sqlite.prepare("SELECT quote_id q, id, status FROM purchase_approvals WHERE ticket=? AND quote_id IS NOT NULL").all(ticketId) as { q: number; id: number; status: string }[]).map((r) => [r.q, r]));
  const files = new Map((sqlite.prepare("SELECT id,name FROM attachments WHERE ticket_id=?").all(ticketId) as { id: number; name: string }[]).map((r) => [r.id, r.name]));
  return rows.map((q) => ({
    id: q.id, vendor: q.vendor, ref: q.ref, cents: q.cents, validUntil: q.valid_until, note: q.note, byName: q.by_name, created: q.created,
    attachmentId: q.attachment_id && files.has(q.attachment_id) ? q.attachment_id : null, attachmentName: q.attachment_id ? files.get(q.attachment_id) ?? null : null,
    lowest: q.cents === min, expired: !!q.valid_until && q.valid_until < today, approvalId: used.get(q.id)?.id ?? null, approvalStatus: used.get(q.id)?.status ?? null,
  }));
}

/** Notes shown to the approver of a pending purchase that is based on a quote. They inform and never block. */
export function quoteNotes(a: { ticket: number; quote_id?: number | null; cents: number }): string[] {
  if (!a.quote_id) return [];
  const all = sqlite.prepare("SELECT * FROM quotes WHERE ticket_id=? ORDER BY cents, id").all(a.ticket) as Q[];
  const q = all.find((x) => x.id === a.quote_id);
  if (!q) return [];
  const out: string[] = [];
  if (q.valid_until && q.valid_until < localDate()) out.push(`The quote from ${q.vendor} expired on ${q.valid_until}. Ask for a new one before ordering.`);
  const cheaper = all.find((x) => x.id !== q.id && x.cents < q.cents);
  if (cheaper) out.push(`${cheaper.vendor} quoted ${usd(cheaper.cents)}, which is ${usd(q.cents - cheaper.cents)} less than ${q.vendor}.`);
  if (a.cents > q.cents) out.push(`The estimate (${usd(a.cents)}) is higher than the ${q.vendor} quote (${usd(q.cents)}).`);
  return out;
}

/** What an approver without a login sees: the vendor and how the quote compares, without other vendors' prices. */
export function quotePublic(a: { ticket: number; quote_id?: number | null }) {
  if (!a.quote_id) return null;
  const all = sqlite.prepare("SELECT id,vendor,ref,cents FROM quotes WHERE ticket_id=? ORDER BY cents, id").all(a.ticket) as Q[];
  const q = all.find((x) => x.id === a.quote_id);
  return q ? { vendor: q.vendor, ref: q.ref, compared: all.length, lowest: all.length > 1 && q.cents === all[0].cents } : null;
}

const body = z.object({
  vendor: z.string().trim().min(2, "Enter the vendor").max(120),
  dollars: z.number({ message: "Enter the quoted amount" }).positive("Enter the quoted amount").max(1_000_000_000),
  ref: z.string().trim().max(80).default(""),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31").nullable().optional(),
  note: z.string().trim().max(500).default(""),
  attachmentId: z.number().int().positive().nullable().optional(),
});

function vendorRows() {
  const quotes = sqlite.prepare("SELECT * FROM quotes ORDER BY created, id").all() as Q[];
  const map = new Map<string, { id: number | null; contact: string; email: string; phone: string; notes: string; name: string; quotes: number; lastQuote: string | null; won: number; wonCents: number; lowest: number; contracts: number; contractCents: number }>();
  const ent = (n: string) => { const k = n.trim().toLowerCase(); if (!map.has(k)) map.set(k, { id: null, contact: "", email: "", phone: "", notes: "", name: n.trim(), quotes: 0, lastQuote: null, won: 0, wonCents: 0, lowest: 0, contracts: 0, contractCents: 0 }); return map.get(k)!; };
  for (const d of sqlite.prepare("SELECT * FROM vendors").all() as { id: number; name: string; contact: string; email: string; phone: string; notes: string }[]) { const v = ent(d.name); v.id = d.id; v.contact = d.contact; v.email = d.email; v.phone = d.phone; v.notes = d.notes; }
  const perTicket = new Map<number, Q[]>();
  const add = (n: number, q: Q) => { const l = perTicket.get(n) ?? []; l.push(q); perTicket.set(n, l); };
  for (const q of quotes) { const v = ent(q.vendor); v.name = q.vendor.trim(); v.quotes++; v.lastQuote = q.created; add(q.ticket_id, q); }
  perTicket.forEach((list) => { if (list.length > 1) { const m = Math.min(...list.map((x) => x.cents)); list.forEach((q) => { if (q.cents === m) ent(q.vendor).lowest++; }); } });
  for (const r of sqlite.prepare("SELECT q.vendor v, p.cents c FROM purchase_approvals p JOIN quotes q ON q.id=p.quote_id WHERE p.status='Approved'").all() as { v: string; c: number }[]) { const v = ent(r.v); v.won++; v.wonCents += r.c; }
  for (const r of sqlite.prepare("SELECT vendor v, COUNT(*) n, COALESCE(SUM(cost_cents),0) c FROM contracts GROUP BY lower(vendor)").all() as { v: string; n: number; c: number }[]) { const v = ent(r.v); if (!v.quotes && !v.won) v.name = r.v.trim(); v.contracts = r.n; v.contractCents = r.c; }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function registerQuotes(app: Express, agent: RequestHandler, admin: RequestHandler) {
  const wrap = (fn: (req: Request) => unknown, status = 200): RequestHandler => (req, res) => {
    try { res.status(status).json(fn(req)); } catch (e) { res.status((e as { status?: number }).status ?? 400).json({ message: (e as Error).message }); }
  };
  const ticketOf = (req: Request) => { const t = ticketStore.raw(Number(req.params.id)); if (!t) throw err(404, "Ticket not found"); return t; };

  app.get("/api/tickets/:id/quotes", agent, wrap((req) => { ticketOf(req); return ticketQuotes(Number(req.params.id)); }));
  app.post("/api/tickets/:id/quotes", agent, wrap((req) => {
    const t = ticketOf(req);
    const b = body.safeParse(req.body);
    if (!b.success) throw err(400, `${b.error.issues[0].path.join(".") || "input"}: ${b.error.issues[0].message}`);
    const d = b.data;
    if ((sqlite.prepare("SELECT COUNT(*) n FROM quotes WHERE ticket_id=?").get(t.id) as { n: number }).n >= 20) throw err(400, "A ticket can hold up to 20 quotes");
    if (d.attachmentId && !sqlite.prepare("SELECT 1 FROM attachments WHERE id=? AND ticket_id=?").get(d.attachmentId, t.id)) throw err(400, "attachmentId: That file is not on this ticket");
    // reuse the spelling already on file for this vendor, so "Dell" and "dell" stay one vendor
    const known = (sqlite.prepare("SELECT vendor FROM quotes WHERE lower(vendor)=lower(?) ORDER BY id DESC LIMIT 1").get(d.vendor) as { vendor: string } | undefined)?.vendor ?? d.vendor;
    const cents = Math.round(d.dollars * 100);
    const id = Number(sqlite.prepare("INSERT INTO quotes(ticket_id,vendor,ref,cents,valid_until,note,attachment_id,by_name,created) VALUES(?,?,?,?,?,?,?,?,?)").run(t.id, known, d.ref, cents, d.validUntil || null, d.note, d.attachmentId ?? null, req.user!.name, now()).lastInsertRowid);
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${req.user!.name} added a quote from ${known} for ${usd(cents)}${d.ref ? ` (${d.ref})` : ""}`, minutes: 0 });
    ticketStore.update(t.id, {});
    audit(req.user, "quote.add", `#${t.id} ${known} ${usd(cents)}`, req.ip);
    return { id, quotes: ticketQuotes(t.id) };
  }, 201));
  app.delete("/api/tickets/:id/quotes/:q", agent, wrap((req) => {
    const t = ticketOf(req);
    const q = sqlite.prepare("SELECT * FROM quotes WHERE id=? AND ticket_id=?").get(Number(req.params.q), t.id) as Q | undefined;
    if (!q) throw err(404, "Quote not found");
    if (sqlite.prepare("SELECT 1 FROM purchase_approvals WHERE quote_id=?").get(q.id)) throw err(409, "A purchase approval is based on this quote, so it cannot be removed");
    sqlite.prepare("DELETE FROM quotes WHERE id=?").run(q.id);
    commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${req.user!.name} removed the ${q.vendor} quote for ${usd(q.cents)}`, minutes: 0 });
    audit(req.user, "quote.delete", `#${t.id} ${q.vendor} ${usd(q.cents)}`, req.ip);
    return ticketQuotes(t.id);
  }));

  app.get("/api/vendors", agent, wrap(() => vendorRows()));
  const vendorBody = z.object({
    name: z.string().trim().min(2, "Enter the vendor name").max(120),
    contact: z.string().trim().max(120).default(""),
    email: z.union([z.string().trim().email("Enter a valid email or leave it blank").max(200), z.literal("")]).default(""),
    phone: z.string().trim().max(60).default(""),
    notes: z.string().trim().max(500).default(""),
  });
  // Adds a vendor with no quote or contract needed. Saving a name that already exists updates its details.
  app.post("/api/vendors", agent, wrap((req) => {
    const b = vendorBody.safeParse(req.body);
    if (!b.success) throw err(400, b.error.issues[0].message);
    const d = b.data;
    const known = (sqlite.prepare("SELECT vendor FROM quotes WHERE lower(vendor)=lower(?) ORDER BY id DESC LIMIT 1").get(d.name) as { vendor: string } | undefined)?.vendor ?? d.name;
    const had = sqlite.prepare("SELECT id FROM vendors WHERE lower(name)=lower(?)").get(d.name) as { id: number } | undefined;
    if (had) sqlite.prepare("UPDATE vendors SET contact=?,email=?,phone=?,notes=? WHERE id=?").run(d.contact, d.email, d.phone, d.notes, had.id);
    else sqlite.prepare("INSERT INTO vendors(name,contact,email,phone,notes,created) VALUES(?,?,?,?,?,?)").run(known, d.contact, d.email, d.phone, d.notes, now());
    audit(req.user, had ? "vendor.edit" : "vendor.add", known, req.ip);
    return vendorRows().find((v) => v.name.toLowerCase() === known.toLowerCase());
  }, 201));
  // Removes the saved details only. Quotes and contracts keep the vendor in the list.
  app.delete("/api/vendors/:id", agent, wrap((req) => {
    const r = sqlite.prepare("DELETE FROM vendors WHERE id=? RETURNING name").get(Number(req.params.id)) as { name: string } | undefined;
    if (!r) throw err(404, "Vendor not found");
    audit(req.user, "vendor.remove", r.name, req.ip);
    return { ok: true };
  }));
  app.get("/api/vendors/detail", agent, wrap((req) => {
    const name = String(req.query.name ?? "").trim();
    if (!name) throw err(400, "name: Choose a vendor");
    const quotes = (sqlite.prepare("SELECT q.*, t.subject, p.status ap_status, p.id ap_id FROM quotes q JOIN tickets t ON t.id=q.ticket_id LEFT JOIN purchase_approvals p ON p.quote_id=q.id WHERE lower(q.vendor)=lower(?) ORDER BY q.created DESC, q.id DESC").all(name) as (Q & { subject: string; ap_status: string | null; ap_id: number | null })[])
      .map((q) => ({ id: q.id, ticket: q.ticket_id, subject: q.subject, ref: q.ref, cents: q.cents, validUntil: q.valid_until, created: q.created, approvalStatus: q.ap_status }));
    const contracts = (sqlite.prepare("SELECT id,name,kind,renews,cost_cents costCents FROM contracts WHERE lower(vendor)=lower(?) ORDER BY renews").all(name) as { id: number; name: string; kind: string; renews: string; costCents: number }[]);
    return { name, quotes, contracts };
  }));
  app.get("/api/export/vendors.csv", agent, (_req, res) => {
    const m = (c: number) => `$${(c / 100).toFixed(2)}`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", 'attachment; filename="vendors.csv"');
    res.send("\ufeff" + toCsv(["Vendor", "Quotes", "Lowest quote count", "Purchases won", "Won total", "Contracts", "Contract cost", "Last quote", "Contact", "Email", "Phone"], vendorRows().map((v) => [v.name, v.quotes, v.lowest, v.won, m(v.wonCents), v.contracts, m(v.contractCents), v.lastQuote?.slice(0, 10) ?? "", v.contact, v.email, v.phone])));
  });
}
