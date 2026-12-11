// Version history for knowledge base articles and documents. Before every change the previous state is saved,
// so any earlier version can be read and restored. Restoring saves the current state first, so it can be undone.
import { sqlite, now } from "./storage";

sqlite.exec(`
CREATE TABLE IF NOT EXISTS doc_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref_id INTEGER NOT NULL, title TEXT NOT NULL,
  snapshot TEXT NOT NULL, changed_by TEXT NOT NULL, changed_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_doc_versions_ref ON doc_versions(kind, ref_id, id);
`);

export const KEEP_VERSIONS = 50;
export type Kind = "kb" | "doc";
type V = { id: number; kind: string; ref_id: number; title: string; snapshot: string; changed_by: string; changed_at: string; note: string };

/** Saves the current state of an item unless it is identical to the newest saved version. */
export function saveVersion(kind: Kind, refId: number, title: string, snapshot: object, by: string, note = "") {
  const snap = JSON.stringify(snapshot);
  const last = sqlite.prepare("SELECT snapshot FROM doc_versions WHERE kind=? AND ref_id=? ORDER BY id DESC LIMIT 1").get(kind, refId) as { snapshot: string } | undefined;
  if (last?.snapshot === snap) return false;
  sqlite.prepare("INSERT INTO doc_versions(kind,ref_id,title,snapshot,changed_by,changed_at,note) VALUES(?,?,?,?,?,?,?)").run(kind, refId, title, snap, by, now(), note);
  sqlite.prepare("DELETE FROM doc_versions WHERE kind=? AND ref_id=? AND id NOT IN (SELECT id FROM doc_versions WHERE kind=? AND ref_id=? ORDER BY id DESC LIMIT ?)").run(kind, refId, kind, refId, KEEP_VERSIONS);
  return true;
}

export const kbSnapshot = (id: number) => {
  const a = sqlite.prepare("SELECT title,keywords,body,audience FROM kb_articles WHERE id=?").get(id) as { title: string; keywords: string; body: string; audience: string } | undefined;
  return a ? { title: a.title, snapshot: { title: a.title, keywords: a.keywords, body: a.body, audience: a.audience } } : null;
};

/** Saved versions, newest first, leaving out any that match the current state (nothing to restore). */
export function listVersions(kind: Kind, refId: number, current: object | null) {
  const cur = current ? JSON.stringify(current) : null;
  return (sqlite.prepare("SELECT id,title,changed_by,changed_at,note,snapshot FROM doc_versions WHERE kind=? AND ref_id=? ORDER BY id DESC").all(kind, refId) as V[])
    .filter((v) => v.snapshot !== cur)
    .map((v) => ({ id: v.id, title: v.title, changedBy: v.changed_by, changedAt: v.changed_at, note: v.note }));
}
export function readVersion(kind: Kind, refId: number, id: number) {
  const v = sqlite.prepare("SELECT * FROM doc_versions WHERE id=? AND kind=? AND ref_id=?").get(id, kind, refId) as V | undefined;
  return v ? { id: v.id, title: v.title, changedBy: v.changed_by, changedAt: v.changed_at, note: v.note, snapshot: JSON.parse(v.snapshot) as Record<string, any> } : null;
}
export const dropVersions = (kind: Kind, refId: number) => sqlite.prepare("DELETE FROM doc_versions WHERE kind=? AND ref_id=?").run(kind, refId);
