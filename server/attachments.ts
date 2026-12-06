// File attachments on tickets (screenshots, PDFs, logs). Files live in DATA_DIR/attachments.
// Agents choose which files the requester can see; requester uploads are always shared.
import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Ticket } from "@shared/schema";
import { sqlite, DATA_DIR, now, ticketStore, commentStore } from "./storage";
import { portalVisibility, mainTicket } from "./merge";
import { audit } from "./audit";

const DIR = path.join(DATA_DIR, "attachments");
fs.mkdirSync(DIR, { recursive: true });
export const MAX_BYTES = 15 * 1024 * 1024;
const MAX_PER_TICKET = 50;

sqlite.exec(`CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, origin_ticket INTEGER NOT NULL, name TEXT NOT NULL,
  mime TEXT NOT NULL, size INTEGER NOT NULL, stored TEXT NOT NULL UNIQUE, public INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER, uploader_name TEXT NOT NULL, created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_ticket ON attachments(ticket_id);`);

// Allow-list by extension. The stored MIME type comes from this table, never from the browser.
const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", bmp: "image/bmp",
  pdf: "application/pdf", txt: "text/plain", log: "text/plain", csv: "text/csv", json: "application/json", xml: "application/xml",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  rtf: "application/rtf", zip: "application/zip", "7z": "application/x-7z-compressed", eml: "message/rfc822", msg: "application/vnd.ms-outlook",
  mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav",
};
export const ALLOWED = Object.keys(TYPES);

type Row = {
  id: number; ticket_id: number; origin_ticket: number; name: string; mime: string; size: number; stored: string;
  public: number; uploaded_by: number | null; uploader_name: string; created: string;
};
export type AttachmentView = { id: number; name: string; mime: string; size: number; shared: boolean; uploaderName: string; fromRequester: boolean; originTicket: number; createdAt: string };

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const view = (r: Row): AttachmentView => ({
  id: r.id, name: r.name, mime: r.mime, size: r.size, shared: !!r.public, uploaderName: r.uploader_name,
  fromRequester: r.uploaded_by === null, originTicket: r.origin_ticket, createdAt: r.created,
});

export function cleanName(raw: string) {
  const base = path.basename(String(raw || "").replace(/\\/g, "/"));
  const name = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").trim().slice(0, 180);
  return name || "file";
}
export const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** Saves one file. Throws status 400/413 errors with a plain message. */
export function saveAttachment(a: { ticketId: number; origin?: number; name: string; bytes: Buffer; shared: boolean; uploadedBy: number | null; uploaderName: string }) {
  const name = cleanName(String(a.name ?? ""));
  const bytes: Buffer = Buffer.isBuffer(a.bytes) ? Buffer.from(a.bytes) : Buffer.alloc(0);
  const size = bytes.byteLength;
  const uploader = String(a.uploaderName ?? "").slice(0, 120);
  const mime = TYPES[extOf(name)];
  if (!mime) throw fail(400, `That file type is not allowed. Allowed: ${ALLOWED.join(", ")}`);
  if (size === 0) throw fail(400, "The file is empty");
  if (size > MAX_BYTES) throw fail(413, "Files must be 15 MB or smaller");
  const count = (sqlite.prepare("SELECT COUNT(*) AS n FROM attachments WHERE ticket_id=?").get(a.ticketId) as { n: number }).n;
  if (count >= MAX_PER_TICKET) throw fail(400, `A ticket can hold up to ${MAX_PER_TICKET} files`);
  const stored = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(path.join(DIR, stored), bytes, { flag: "wx" });
  const r = sqlite
    .prepare("INSERT INTO attachments(ticket_id,origin_ticket,name,mime,size,stored,public,uploaded_by,uploader_name,created) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *")
    .get(a.ticketId, a.origin ?? a.ticketId, name, mime, size, stored, a.shared ? 1 : 0, a.uploadedBy, uploader, now()) as Row;
  return view(r);
}

export function listAttachments(ticketId: number) {
  return (sqlite.prepare("SELECT * FROM attachments WHERE ticket_id=? ORDER BY id").all(ticketId) as Row[]).map(view);
}

/** Files the requester of `viewer` may see: shared files, using the same rule as replies after a merge. */
export function portalAttachments(viewer: Ticket) {
  const { main, sees } = portalVisibility(viewer);
  const rows = sqlite.prepare("SELECT * FROM attachments WHERE ticket_id=? AND public=1 ORDER BY id").all(main.id) as Row[];
  return rows.filter((r) => sees(r.origin_ticket, r.uploaded_by !== null, r.created));
}

const get = (id: number) => sqlite.prepare("SELECT * FROM attachments WHERE id=?").get(id) as Row | undefined;

function send(res: Response, r: Row) {
  const file = path.join(DIR, r.stored);
  if (!fs.existsSync(file)) return res.status(404).json({ message: "The file is missing from storage" });
  res.setHeader("Content-Type", r.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `attachment; filename="${r.name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(r.name)}`);
  fs.createReadStream(file).pipe(res);
}

const raw = express.raw({ type: () => true, limit: MAX_BYTES });
const fileName = (req: Request) => {
  try {
    return decodeURIComponent(String(req.headers["x-file-name"] || ""));
  } catch {
    return String(req.headers["x-file-name"] || "");
  }
};
const tooLarge = (e: any, _req: Request, res: Response, next: (e?: unknown) => void) =>
  e?.type === "entity.too.large" ? res.status(413).json({ message: "Files must be 15 MB or smaller" }) : next(e);

/**
 * Agent and portal endpoints. `portalTicket` validates a status-page link (id and key) and
 * returns the ticket or sends a 404 itself. `portalLimit` returns false when rate limited.
 */
export function registerAttachments(
  app: Express,
  agent: RequestHandler,
  admin: RequestHandler,
  portalTicket: (req: Request, res: Response) => Ticket | undefined,
  portalLimit: (req: Request) => boolean,
) {
  app.get("/api/tickets/:id/attachments", agent, (req, res) => res.json(listAttachments(Number(req.params.id))));

  app.post("/api/tickets/:id/attachments", agent, raw, tooLarge, (req: Request, res: Response, next: (e?: unknown) => void) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) return res.status(404).json({ message: "Ticket not found" });
      const a = saveAttachment({
        ticketId: t.id, name: fileName(req), bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        shared: req.query.shared === "1", uploadedBy: req.user!.id, uploaderName: req.user!.name,
      });
      commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `Attached ${a.name}${a.shared ? " (shared with requester)" : " (internal)"}`, minutes: 0 });
      ticketStore.update(t.id, {});
      audit(req.user, "attachment.upload", `#${t.id} ${a.name} (${a.size} bytes)`, req.ip);
      res.status(201).json(a);
    } catch (e) {
      next(e);
    }
  });

  app.patch("/api/attachments/:aid", agent, (req, res) => {
    const r = get(Number(req.params.aid));
    if (!r) return res.status(404).json({ message: "File not found" });
    if (r.uploaded_by === null) return res.status(400).json({ message: "Files from the requester are always visible to them" });
    const shared = Boolean(req.body?.shared);
    sqlite.prepare("UPDATE attachments SET public=? WHERE id=?").run(shared ? 1 : 0, r.id);
    commentStore.add({ ticketId: r.ticket_id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `${r.name} is now ${shared ? "shared with the requester" : "internal only"}`, minutes: 0 });
    res.json(view(get(r.id)!));
  });

  app.get("/api/attachments/:aid/download", agent, (req, res) => {
    const r = get(Number(req.params.aid));
    if (!r) return res.status(404).json({ message: "File not found" });
    send(res, r);
  });

  // Admins can remove a file (for example, a screenshot that shows a password)
  app.delete("/api/attachments/:aid", admin, (req, res) => {
    const r = get(Number(req.params.aid));
    if (!r) return res.status(404).json({ message: "File not found" });
    sqlite.prepare("DELETE FROM attachments WHERE id=?").run(r.id);
    fs.rmSync(path.join(DIR, r.stored), { force: true });
    commentStore.add({ ticketId: r.ticket_id, kind: "system", authorId: req.user!.id, authorName: req.user!.name, body: `Deleted file ${r.name}`, minutes: 0 });
    audit(req.user, "attachment.delete", `#${r.ticket_id} ${r.name}`, req.ip);
    res.json({ ok: true });
  });

  // ----- Requester status page -----
  app.post("/api/portal/tickets/:id/:key/attachments", raw, tooLarge, (req: Request, res: Response, next: (e?: unknown) => void) => {
    try {
      const t = portalTicket(req, res);
      if (!t) return;
      if (!portalLimit(req)) return res.status(429).json({ message: "Too many uploads. Try again later." });
      const main = mainTicket(t);
      if (main.status === "closed") return res.status(400).json({ message: "This request is closed. Submit a new request instead." });
      const a = saveAttachment({
        ticketId: main.id, origin: t.id, name: fileName(req), bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        shared: true, uploadedBy: null, uploaderName: t.requesterName || "Requester",
      });
      commentStore.add({ ticketId: main.id, kind: "system", authorId: null, authorName: t.requesterName || "Requester", body: `Requester attached ${a.name}`, minutes: 0 });
      ticketStore.update(main.id, {});
      res.status(201).json({ id: a.id, name: a.name, size: a.size });
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/portal/tickets/:id/:key/attachments/:aid", (req, res) => {
    const t = portalTicket(req, res);
    if (!t) return;
    const r = portalAttachments(t).find((x) => x.id === Number(req.params.aid));
    if (!r) return res.status(404).json({ message: "File not found" });
    send(res, r);
  });
}

export const portalAttachmentList = (t: Ticket) =>
  portalAttachments(t).map((r) => ({ id: r.id, name: r.name, size: r.size, createdAt: r.created, fromRequester: r.uploaded_by === null }));
