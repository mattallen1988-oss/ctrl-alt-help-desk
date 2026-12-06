import { getSettings } from "./storage";
import type { SnipeAsset, SnipeUser } from "@shared/schema";

// Snipe-IT returns HTML-escaped strings in API payloads.
function decode(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'");
}

export class SnipeError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

function config() {
  const s = getSettings();
  const base = s.snipeitUrl.trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  return { base, token: s.snipeitToken.trim(), writeNotes: s.snipeitWriteNotes };
}

export function snipeConfigured() {
  const c = config();
  return Boolean(c.base && c.token);
}

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const { base, token } = config();
  if (!base || !token) throw new SnipeError("Snipe-IT is not configured", 503);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new SnipeError(`Snipe-IT returned a non-JSON response (HTTP ${res.status}). Check the URL.`);
    }
    if (res.status === 401 || res.status === 403) throw new SnipeError("Snipe-IT rejected the API token", 502);
    if (!res.ok) throw new SnipeError(json?.messages || json?.message || `Snipe-IT HTTP ${res.status}`);
    // Snipe-IT reports many errors as HTTP 200 with status: "error"
    if (json && json.status === "error") {
      const m = typeof json.messages === "string" ? json.messages : JSON.stringify(json.messages);
      throw new SnipeError(m || "Snipe-IT error", 404);
    }
    return json as T;
  } catch (e: any) {
    if (e instanceof SnipeError) throw e;
    if (e?.name === "AbortError") throw new SnipeError("Snipe-IT did not respond within 10 seconds");
    throw new SnipeError(`Could not reach Snipe-IT: ${e?.cause?.code || e?.message || e}`);
  } finally {
    clearTimeout(timer);
  }
}

function mapAsset(a: any): SnipeAsset {
  const { base } = config();
  return {
    id: a.id,
    assetTag: decode(a.asset_tag),
    name: decode(a.name) || decode(a.model?.name),
    serial: decode(a.serial),
    model: decode(a.model?.name),
    category: decode(a.category?.name),
    status: decode(a.status_label?.name),
    assignedTo: decode(a.assigned_to?.name || a.assigned_to?.username),
    location: decode(a.location?.name || a.rtd_location?.name),
    url: `${base}/hardware/${a.id}`,
  };
}

function mapUser(u: any): SnipeUser {
  return {
    id: u.id,
    name: decode(u.name || [u.first_name, u.last_name].filter(Boolean).join(" ")),
    email: decode(u.email).toLowerCase(),
    username: decode(u.username),
    department: decode(u.department?.name),
    location: decode(u.location?.name),
    assetsCount: Number(u.assets_count ?? 0),
  };
}

export type SnipeLicense = { id: number; name: string; seats: number; free: number };
export type AssetDates = { id: number; assetTag: string; name: string; assignedTo: string; url: string; warranty: string; audit: string; eol: string; returnBy: string };
export type LicenseDates = { id: number; name: string; expires: string; seats: number; url: string };
const dateOf = (v: any) => String(v?.date ?? (typeof v === "string" ? v : "") ?? "").slice(0, 10);

export const snipeit = {
  async licenses(search: string): Promise<SnipeLicense[]> {
    const r = await call<any>("GET", `/licenses?limit=50&search=${encodeURIComponent(search)}`);
    return (r?.rows ?? []).map((l: any) => ({ id: Number(l.id), name: decode(l.name), seats: Number(l.seats ?? 0), free: Number(l.free_seats_count ?? 0) }));
  },
  async licenseName(id: number) {
    const r = await call<any>("GET", `/licenses/${id}`).catch(() => null);
    return r?.name ? decode(r.name) : "";
  },
  /** Checks a free seat out to a Snipe-IT user. Returns the seat id. */
  async checkoutSeat(licenseId: number, userId: number, note: string): Promise<number> {
    const r = await call<any>("GET", `/licenses/${licenseId}/seats?limit=500`);
    const seat = (r?.rows ?? []).find((x: any) => !x.assigned_user && !x.assigned_asset && !x.assigned_to);
    if (!seat) throw new SnipeError("This license has no free seats in Snipe-IT", 409);
    const res = await call<any>("PATCH", `/licenses/${licenseId}/seats/${seat.id}`, { assigned_to: userId, note });
    if (res?.status && res.status !== "success") throw new SnipeError("Snipe-IT did not confirm the seat checkout");
    return Number(seat.id);
  },
  async checkinSeat(licenseId: number, seatId: number, note: string) {
    const res = await call<any>("PATCH", `/licenses/${licenseId}/seats/${seatId}`, { assigned_to: null, asset_id: null, note });
    if (res?.status && res.status !== "success") throw new SnipeError("Snipe-IT did not confirm the seat check-in");
  },
  /** All assets with their warranty, audit and end-of-life dates (YYYY-MM-DD or ""). */
  async assetDates(max = 5000): Promise<AssetDates[]> {
    const out: AssetDates[] = [];
    const { base } = config();
    for (let offset = 0; offset < max; offset += 500) {
      const r = await call<any>("GET", `/hardware?limit=500&offset=${offset}&sort=id&order=asc`);
      const rows = r?.rows ?? [];
      for (const a of rows)
        out.push({
          id: a.id, assetTag: decode(a.asset_tag), name: decode(a.name) || decode(a.model?.name),
          assignedTo: decode(a.assigned_to?.name || a.assigned_to?.username), url: `${base}/hardware/${a.id}`,
          warranty: dateOf(a.warranty_expires), audit: dateOf(a.next_audit_date), eol: dateOf(a.asset_eol_date), returnBy: dateOf(a.expected_checkin),
        });
      if (rows.length < 500) break;
    }
    return out;
  },
  /** Every license with its expiration date (YYYY-MM-DD or ""). */
  async licenseDates(): Promise<LicenseDates[]> {
    const { base } = config();
    const r = await call<any>("GET", "/licenses?limit=500&sort=id&order=asc");
    return (r?.rows ?? []).map((l: any) => ({ id: Number(l.id), name: decode(l.name), expires: dateOf(l.expiration_date), seats: Number(l.seats ?? 0), url: `${base}/licenses/${l.id}` }));
  },
  async consumables(search: string) {
    const r = await call("GET", `/consumables?limit=50&search=${encodeURIComponent(search)}`);
    return r.rows.map(stockItem);
  },
  async consumable(id: number) { return stockItem(await call("GET", `/consumables/${id}`)); },
  async checkout(item: number, recipient: number, qty: number, note: string) {
    const r = await call("POST", `/consumables/${item}/checkout`, { assigned_to: recipient, checkout_qty: qty, note });
    if (r?.status !== "success") throw new SnipeError("Checkout not confirmed by Snipe-IT");
  },
  /** Adds a ticket line to the consumable's Notes field in Snipe-IT. Returns false when it was already there. */
  async addConsumableNote(item: number, ticket: number, line: string): Promise<boolean> {
    const cur = await call<any>("GET", `/consumables/${item}`);
    const existing = decode(cur?.notes ?? "");
    if (new RegExp(`ticket #${ticket}(?!\\d)`, "i").test(existing)) return false;
    const notes = existing ? `${existing}\n${line}` : line;
    const r = await call<any>("PATCH", `/consumables/${item}`, { notes });
    if (r?.status && r.status !== "success") throw new SnipeError(typeof r.messages === "string" ? r.messages : "Snipe-IT did not save the note");
    return true;
  },
  async test() {
    const r = await call<any>("GET", "/hardware?limit=1");
    return { ok: true, totalAssets: Number(r?.total ?? 0) };
  },
  async statusLabels(): Promise<{ id: number; name: string; type: string }[]> {
    const r = await call<any>("GET", "/statuslabels?limit=100");
    return (r?.rows ?? []).map((l: any) => ({ id: Number(l.id), name: decode(l.name), type: String(l.type ?? "") }));
  },
  async checkoutAsset(id: number, userId: number, note: string) {
    const r = await call<any>("POST", `/hardware/${id}/checkout`, { checkout_to_type: "user", assigned_user: userId, note });
    if (r?.status && r.status !== "success") throw new SnipeError(typeof r.messages === "string" ? r.messages : "Snipe-IT did not confirm the check out");
  },
  async checkinAsset(id: number, note: string, statusId?: number) {
    const r = await call<any>("POST", `/hardware/${id}/checkin`, { note, ...(statusId ? { status_id: statusId } : {}) });
    if (r?.status && r.status !== "success") throw new SnipeError(typeof r.messages === "string" ? r.messages : "Snipe-IT did not confirm the check in");
  },
  async setAssetStatus(id: number, statusId: number, note: string) {
    const r = await call<any>("PATCH", `/hardware/${id}`, { status_id: statusId, notes: note });
    if (r?.status && r.status !== "success") throw new SnipeError(typeof r.messages === "string" ? r.messages : "Snipe-IT did not confirm the status change");
  },
  async searchAssets(q: string, limit = 20): Promise<SnipeAsset[]> {
    const r = await call<any>("GET", `/hardware?limit=${limit}&search=${encodeURIComponent(q)}`);
    return (r?.rows ?? []).map(mapAsset);
  },
  async getAsset(id: number): Promise<SnipeAsset> {
    return mapAsset(await call<any>("GET", `/hardware/${id}`));
  },
  async getAssetByTag(tag: string): Promise<SnipeAsset | null> {
    try {
      return mapAsset(await call<any>("GET", `/hardware/bytag/${encodeURIComponent(tag)}`));
    } catch (e) {
      if (e instanceof SnipeError && e.status === 404) return null;
      throw e;
    }
  },
  async searchUsers(q: string, limit = 10): Promise<SnipeUser[]> {
    const r = await call<any>("GET", `/users?limit=${limit}&search=${encodeURIComponent(q)}`);
    return (r?.rows ?? []).map(mapUser);
  },
  async findUserByEmail(email: string): Promise<SnipeUser | null> {
    const users = await this.searchUsers(email, 25);
    return users.find((u) => u.email === email.toLowerCase()) ?? null;
  },
  async userAssets(userId: number): Promise<SnipeAsset[]> {
    const r = await call<any>("GET", `/users/${userId}/assets`);
    return (r?.rows ?? []).map(mapAsset);
  },
  async assetsForEmail(email: string): Promise<SnipeAsset[]> {
    const u = await this.findUserByEmail(email);
    return u ? this.userAssets(u.id) : [];
  },
  /**
   * Writes an entry to the asset's history (Snipe-IT v8.3+ ad-hoc notes API).
   * Never throws: a failed write-back must not block the help desk.
   */
  async addAssetNote(assetId: number, note: string): Promise<boolean> {
    if (!config().writeNotes || !snipeConfigured()) return false;
    try {
      await call("POST", `/notes/${assetId}/store`, { note });
      return true;
    } catch (e: any) {
      console.warn(`[snipeit] could not write note to asset ${assetId}: ${e?.message}`);
      return false;
    }
  },
};

/** Unit cost in cents from a Snipe-IT purchase cost such as "12.50" or "$1,234.00". Zero when it is blank. */
function costOf(v: unknown): number {
  const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}
function stockItem(row: any) {
  if (!row?.id || row.remaining == null || !Number.isInteger(Number(row.remaining))) throw new SnipeError("Snipe-IT did not return available stock.");
  return { id: Number(row.id), name: decode(row.name), remaining: Number(row.remaining), location: decode(row.location?.name), costCents: costOf(row.purchase_cost) };
}
