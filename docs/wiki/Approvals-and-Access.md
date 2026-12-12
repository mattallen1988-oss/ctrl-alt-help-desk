# Approvals and Access

Use the cards under **Approvals and supplies** on a ticket.

## Purchase approval

1. Choose **Request purchase approval** and enter the item, cost and reason.
2. A reviewer other than the requester approves or denies it under **Approvals**.
3. Decisions cannot be changed afterward, and the ticket keeps a log.

## Permission request

Use this when someone needs access to a system, such as ArcGIS, a records system or a shared drive.

1. Choose **Request permission**, then enter the system, the access level and the person who needs it.
2. Optionally set a **remove-on** date for temporary access.
3. A reviewer approves it, or a supervisor approves it from a one-time email link without signing in.
4. After approval, an agent grants the access and marks it as granted on the ticket. If the access uses a Snipe-IT license, pick the seat and it is checked out.
5. When the remove-on date arrives, a ticket opens to take the access away.

## Access register

**Assets and systems > Access register** lists who has been granted which access. Look up a person on any ticket under **Access on record**. During offboarding, the register shows everything to remove. **Run access review now** opens review tickets for each system owner, and reviews can repeat on a schedule under **Settings > Automation**.

## Issue consumables

**Issue consumables** takes supplies, such as batteries or cables, out of Snipe-IT inventory and writes the ticket number in the Snipe-IT note.

After a successful issue, the help desk also adds a line such as `Help Desk ticket #42: 2 issued to Alicia Grant on 2026-12-05` to the consumable's own Notes field in Snipe-IT (once per ticket, never replacing existing notes). If that step fails, the item is still issued and the agent sees a warning to add the note by hand. The service account needs permission to edit consumables for this.

If the consumable has a purchase cost in Snipe-IT, the issue also adds a cost to the ticket (quantity times unit cost, category hardware, note starting `Supplies:`). It counts in Reports > Costs by department under Parts and other, and in the budget numbers. Items with no purchase cost in Snipe-IT add no cost, so fill that field in. A cost is removed again if an admin later marks the issue Not issued. Merged tickets carry their costs to the main ticket.

## Approvers

Approvers (admin menu) is where you choose who can approve purchases and permission requests.

1. Open Approvers and press Add approver. Pick a help desk agent, or add a supervisor with no login by name and email (they approve from the emailed link).
2. Choose what they can approve: purchases and permissions, purchases only, or permissions only. For purchases you can also set a dollar limit. Leave it blank for no limit.
3. While the list is empty, any other agent can be chosen, as before. Once someone is on it, the approver drop-down on a ticket shows only the listed people who fit the request (the right type, and a limit that covers the amount). The server also refuses anyone else, so a hand-made request cannot get around the list.
4. Remove everyone to go back to open choice. Changes are written to the audit log. People still cannot approve their own requests.
