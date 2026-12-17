// Intune device actions from a ticket: sync, quick virus scan, update virus definitions, restart and remote lock.
// Off by default. An admin turns it on and chooses which actions are allowed.
// Safety rules:
//  - The device must belong to the ticket's requester (checked again with Microsoft at the moment of the action).
//  - Wipe, retire and delete are not offered at all.
//  - Every action is written to the audit log and to the ticket as a note, and each person is limited to 10 per hour.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, now } from "./storage";
import { audit } from "./audit";
import { intuneReady, intuneToken } from "./workspace-features";
import { canSee } from "./visibility";

type Action = { label: string; path: string; body?: object; disruptive: boolean; scope: string };
export const ACTIONS: Record<string, Action> = {
  sync: { label: "Sync with Intune", path: "syncDevice", disruptive: false, scope: "check in and pull the latest policies" },
  scan: { label: "Quick virus scan", path: "windowsDefenderScan", body: { quickScan: true }, disruptive: false, scope: "start a Microsoft Defender quick scan" },
  signatures: { label: "Update virus definitions", path: "windowsDefenderUpdateSignatures", disruptive: false, scope: "update Microsoft Defender definitions" },
  reboot: { label: "Restart now", path: "rebootNow", disruptive: true, scope: "restart the device right away. Unsaved work on it can be lost" },
  lock: { label: "Remote lock", path: "remoteLock", disruptive: true, scope: "lock the device screen until the user signs in again" },
};
const DEFAULT_ON = ["sync", "scan", "signatures"];
const PER_HOUR = 10;
const GRAPH = () => process.env.MS_GRAPH_BASE || "https://graph.microsoft.com";
const DEVICE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS intune_action_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS intune_action_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, device_id TEXT NOT NULL, device_name TEXT NOT NULL,
  action TEXT NOT NULL, user_id INTEGER NOT NULL, user_name TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intune_log_ticket ON intune_action_log(ticket_id);
`);

function cfg(): { enabled: boolean; allowed: string[] } {
  const r = sqlite.prepare("SELECT v FROM intune_action_settings WHERE k='config'").get() as { v: string } | undefined;
  try { const j = JSON.parse(r?.v ?? ""); return { enabled: !!j.enabled, allowed: (j.allowed as string[]).filter((a) => a in ACTIONS) }; } catch { return { enabled: false, allowed: DEFAULT_ON }; }
}
const put = z.object({ enabled: z.boolean(), allowed: z.array(z.enum(Object.keys(ACTIONS) as [string, ...string[]])).max(10) });

export function registerIntuneActions(app: Express, agent: RequestHandler, admin: RequestHandler) {
  app.get("/api/settings/intune-actions", admin, (_req, res) => {
    res.json({ ...cfg(), connected: intuneReady(), actions: Object.entries(ACTIONS).map(([key, a]) => ({ key, label: a.label, disruptive: a.disruptive, scope: a.scope })) });
  });
  app.put("/api/settings/intune-actions", admin, (req, res) => {
    const b = put.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Choose from the listed actions." });
    sqlite.prepare("INSERT INTO intune_action_settings(k,v) VALUES('config',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({ enabled: b.data.enabled, allowed: Array.from(new Set(b.data.allowed)) }));
    audit(req.user, "intune-actions.config", `${b.data.enabled ? "on" : "off"}: ${b.data.allowed.join(", ") || "none"}`, req.ip);
    res.json(cfg());
  });

  // What this person may do on a ticket, and what was already done
  app.get("/api/tickets/:id/intune/actions", agent, (req, res) => {
    const id = Number(req.params.id);
    if (!ticketStore.raw(id) || !canSee(req.user!, id)) return res.status(404).json({ message: "Ticket not found" });
    const c = cfg();
    res.json({
      enabled: c.enabled && intuneReady(),
      actions: c.enabled ? c.allowed.map((key) => ({ key, label: ACTIONS[key].label, disruptive: ACTIONS[key].disruptive, scope: ACTIONS[key].scope })) : [],
      history: sqlite.prepare("SELECT action, device_name AS deviceName, user_name AS userName, ok, detail, created FROM intune_action_log WHERE ticket_id=? ORDER BY id DESC LIMIT 20").all(id),
    });
  });

  app.post("/api/tickets/:id/intune/:deviceId/:action", agent, async (req, res) => {
    const id = Number(req.params.id), key = String(req.params.action), deviceId = String(req.params.deviceId);
    const action = Object.prototype.hasOwnProperty.call(ACTIONS, key) ? ACTIONS[key] : undefined;
    const t = ticketStore.raw(id);
    if (!t || !canSee(req.user!, id)) return res.status(404).json({ message: "Ticket not found" });
    const c = cfg();
    if (!c.enabled || !intuneReady()) return res.status(409).json({ message: "Intune actions are turned off. An admin can turn them on in Settings, Identity and devices." });
    if (!action || !c.allowed.includes(key)) return res.status(403).json({ message: "That action is not allowed." });
    if (!DEVICE_ID.test(deviceId)) return res.status(400).json({ message: "Unknown device." });
    if (action.disruptive && req.body?.confirm !== true) return res.status(400).json({ message: "Confirm this action first." });
    const me = req.user!;
    const recent = (sqlite.prepare("SELECT COUNT(*) n FROM intune_action_log WHERE user_id=? AND created > ?").get(me.id, new Date(Date.now() - 3600e3).toISOString()) as { n: number }).n;
    if (recent >= PER_HOUR) return res.status(429).json({ message: `You can send ${PER_HOUR} device actions an hour. Try again later.` });

    const log = (name: string, ok: boolean, detail: string) => {
      sqlite.prepare("INSERT INTO intune_action_log(ticket_id,device_id,device_name,action,user_id,user_name,ok,detail,created) VALUES(?,?,?,?,?,?,?,?,?)").run(id, deviceId, name, key, me.id, me.name, ok ? 1 : 0, detail, now());
      audit(req.user, "intune.action", `${action.label} on ${name} for ticket #${id}: ${ok ? "sent" : detail}`, req.ip);
      commentStore.add({ ticketId: id, kind: "note", authorId: me.id, authorName: me.name, body: ok ? `Intune: ${action.label} sent to ${name}.` : `Intune: ${action.label} on ${name} failed. ${detail}`, minutes: 0 });
    };
    try {
      const token = await intuneToken();
      const auth = { Authorization: `Bearer ${token}` };
      // The device must still belong to this ticket's requester
      const base = `${GRAPH()}/v1.0/deviceManagement/managedDevices/${deviceId}`;
      const d = await fetch(`${base}?$select=deviceName,userPrincipalName`, { redirect: "error", headers: auth, signal: AbortSignal.timeout(12000) });
      if (d.status === 404) return res.status(404).json({ message: "That device was not found in Intune." });
      if (!d.ok) throw Error(`Microsoft returned HTTP ${d.status}`);
      const dev: any = await d.json();
      const email = t.requesterEmail.trim().toLowerCase();
      if (!email || String(dev.userPrincipalName ?? "").toLowerCase() !== email) return res.status(403).json({ message: "That device does not belong to this ticket's requester." });
      const name = String(dev.deviceName || "device");
      const r = await fetch(`${base}/${action.path}`, { method: "POST", redirect: "error", headers: { ...auth, "Content-Type": "application/json" }, body: action.body ? JSON.stringify(action.body) : undefined, signal: AbortSignal.timeout(15000) });
      if (r.status === 401 || r.status === 403) { log(name, false, "Microsoft refused. Grant the app DeviceManagementManagedDevices.PrivilegedOperations.All."); return res.status(502).json({ message: "Microsoft refused the action. Grant the app DeviceManagementManagedDevices.PrivilegedOperations.All and give admin consent." }); }
      if (!r.ok) { log(name, false, `Microsoft returned HTTP ${r.status}.`); return res.status(502).json({ message: `Microsoft returned HTTP ${r.status}.` }); }
      log(name, true, "");
      res.json({ ok: true, message: `${action.label} sent to ${name}. It can take a few minutes to reach the device.` });
    } catch (e) {
      res.status(502).json({ message: `Could not reach Microsoft. ${e instanceof Error && e.message.startsWith("Microsoft returned") ? e.message : "Check the app credential and network."}` });
    }
  });
}
