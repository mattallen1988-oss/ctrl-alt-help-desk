// Asset lifecycle from a ticket: check out, check in, send for repair, retire. Every action is written back to Snipe-IT and to the ticket.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { snipeit, snipeConfigured } from "./snipeit";
import { ticketStore, commentStore } from "./storage";
import { audit } from "./audit";
import { ticketUrl } from "./teams";

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export function registerAssetLife(app: Express, agent: RequestHandler) {
  app.get("/api/snipeit/status-labels", agent, async (_req, res) => {
    if (!snipeConfigured()) return res.json([]);
    try { res.json(await snipeit.statusLabels()); } catch (e) { res.status(502).json({ message: (e as Error).message }); }
  });

  app.post("/api/tickets/:id/asset-action", agent, async (req, res) => {
    try {
      const t = ticketStore.raw(Number(req.params.id));
      if (!t) throw fail(404, "Ticket not found");
      if (t.mergedInto) throw fail(409, `Ticket #${t.id} was merged into #${t.mergedInto}`);
      if (!snipeConfigured()) throw fail(503, "Snipe-IT is not connected");
      const b = z.object({ action: z.enum(["checkout", "checkin", "repair", "retire"]), assetId: z.number().int().positive().optional(), userId: z.number().int().positive().optional(), statusId: z.number().int().positive().optional(), note: z.string().trim().max(500).default("") }).safeParse(req.body);
      if (!b.success) throw fail(400, `${b.error.issues[0].path.join(".")}: ${b.error.issues[0].message}`);
      const assetId = b.data.assetId ?? t.assetId;
      if (!assetId) throw fail(400, "assetId: Link an asset to this ticket first");
      const asset = await snipeit.getAsset(assetId);
      const ref = `Ticket #${t.id}${ticketUrl(t.id) ? ` (${ticketUrl(t.id)})` : ""}${b.data.note ? `: ${b.data.note}` : ""}`;
      const labels = b.data.action === "repair" || b.data.action === "retire" || (b.data.action === "checkin" && b.data.statusId) ? await snipeit.statusLabels() : [];
      let did = "";
      if (b.data.action === "checkout") {
        const user = b.data.userId ? { id: b.data.userId } : await snipeit.findUserByEmail(t.requesterEmail);
        if (!user) throw fail(400, "userId: The requester was not found in Snipe-IT. Choose a user.");
        if (asset.assignedTo) throw fail(409, `${asset.assetTag} is already checked out to ${asset.assignedTo}`);
        await snipeit.checkoutAsset(asset.id, user.id, ref);
        did = `Checked out ${asset.assetTag} to ${(user as { name?: string }).name ?? "the requester"}`;
      } else if (b.data.action === "checkin") {
        if (!asset.assignedTo) throw fail(409, `${asset.assetTag} is not checked out`);
        if (b.data.statusId && !labels.some((l) => l.id === b.data.statusId)) throw fail(400, "statusId: Choose a status from Snipe-IT");
        await snipeit.checkinAsset(asset.id, ref, b.data.statusId);
        did = `Checked in ${asset.assetTag} from ${asset.assignedTo}`;
      } else {
        const want = b.data.action === "repair" ? /repair/i : /retire|archiv|dispos/i;
        const label = b.data.statusId ? labels.find((l) => l.id === b.data.statusId) : labels.find((l) => want.test(l.name)) ?? labels.find((l) => (b.data.action === "retire" ? l.type === "archived" : l.type === "pending"));
        if (!label) throw fail(409, `Snipe-IT has no status label for "${b.data.action}". Create one such as "Out for Repair" or "Retired", or choose a status.`);
        if (asset.assignedTo) await snipeit.checkinAsset(asset.id, ref, label.id);
        await snipeit.setAssetStatus(asset.id, label.id, ref);
        did = `${b.data.action === "repair" ? "Sent for repair" : "Retired"}: ${asset.assetTag} is now "${label.name}"`;
      }
      void snipeit.addAssetNote(asset.id, `${did}. ${ref}`);
      commentStore.add({ ticketId: t.id, kind: "system", authorId: req.user?.id ?? null, authorName: req.user?.name ?? "System", body: `Snipe-IT: ${did}`, minutes: 0 });
      audit(req.user, `asset.${b.data.action}`, `${asset.assetTag} ticket #${t.id}`, req.ip);
      res.json({ ok: true, message: did, asset: await snipeit.getAsset(asset.id) });
    } catch (e) { res.status((e as { status?: number }).status ?? 502).json({ message: (e as Error).message }); }
  });
}
