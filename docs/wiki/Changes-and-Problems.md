# Changes and problems

Changes plan work that could disrupt people. Problems find the root cause behind repeat tickets.

## Changes

Open Changes in the left menu.

1. Select New change. Pick the type: Normal, Standard (routine work), or Emergency (fix now, review after).
2. Set the window, the risk and the rollback plan. Medium and high risk changes need a rollback plan.
3. Submit it for approval. An administrator approves or denies it. A person cannot approve their own medium or high risk change, except an emergency change, which needs a written note and is recorded in the audit log as an emergency approval.
4. When the work is done, select Completed or Failed and record the outcome: successful, done with issues, or backed out. Anything other than successful needs a short note on what went wrong. The change cannot be closed without an outcome.

### Calendar and agenda

![Change advisory board agenda](images/cab.png)

- The Calendar tab shows a month grid. Emergency changes are red and overlapping changes are amber.
- The CAB agenda tab lists changes awaiting a decision (emergencies first), approved changes in the next 14 days, and past changes that still need an outcome. "Copy agenda as text" puts it on the clipboard for an email or meeting invite.

![Change calendar](images/change-calendar.png)

### Maintenance windows

On an approved change, an administrator can select "Publish maintenance window". That creates a window with the banner and paused SLA clocks for the same dates. See Settings, Maintenance.

## Problems

Open Problems in the left menu, or select "Create a problem from this ticket" on a ticket.

1. Record the root cause and a workaround.
2. Set the status to Known error once a workaround exists. A known error shows an amber banner with the workaround on every linked ticket.
3. Select "Save workaround to knowledge base" to create a draft article. Someone reviews and publishes it from the knowledge base.
4. When the problem is resolved, "Resolve linked tickets" closes every linked open ticket with a note.
5. Tick "Show known errors only" to see the list of known errors.

Linked tickets that a person is not allowed to see (see Ticket visibility) are left out of the list.
