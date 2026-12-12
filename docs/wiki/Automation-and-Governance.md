# Automation, projects and governance

These tools are in the left menu under Service desk, Work and planning, Assets and systems, and Money and vendors.

### Automation rules, on call and SLA escalation (Automation)
- Rules sort and route tickets. Each rule has conditions (subject contains, department is, and so on) and actions (set priority, send to a team, assign, post to Teams, email, add a note). Rules run in order, and each sees the earlier changes. Use the arrows to reorder. Each rule shows how many tickets it matched.
- On call: add primary and backup shifts per team. An urgent ticket (priorities you choose, optionally only after hours) pages the primary in Teams and by push alert, assigns it, and pages the backup if nobody responds in the minutes you set.
- Escalation: supervisors get a Teams warning when a ticket has used the chosen percent of its SLA, and a daily overdue summary.

### Projects, changes, problems and contracts
- Projects: on a ticket choose Convert to project. The details carry over, the ticket closes with a message to the requester, and the requester follows progress and public updates from their status link. A workflow template can supply the first tasks.
- Changes: a planned work window with a risk level and rollback plan. Overlapping windows are flagged. An admin approves, and medium or high risk changes cannot be approved by the person who requested them.
- Problems: link repeat tickets to one record with a root cause and workaround, then resolve all linked tickets at once.
- Contracts: warranties, licenses and support agreements with a renewal date. Teams is alerted when the notice date arrives.

### Knowledge, assets and mailboxes
- Knowledge base shows how often each article was suggested, helpful votes, a Needs work flag after three unhelpful votes, and a 180 day review reminder. On a ticket, Create article from ticket drafts an article for an admin to publish.
- The embed script at `/widget.js` adds a help search box to any web page: `<script src="https://help.example.org/widget.js" defer></script>`.
- On a ticket with a Snipe-IT asset you can check it out to the requester, check it in, send it for repair or retire it. The change is written to Snipe-IT with the ticket number.
- Extra mailboxes: set `EMAIL_EXTRA_MAILBOXES="gis@example.org:GIS,fleet@example.org:Fleet"`. They use the same app credentials and route to the team named after the colon.

### Costs, exports, retention, backup and phone alerts
- Settings, Costs, retention and backup: set an hourly labor rate, a retention period (0 keeps everything, otherwise at least 30 days), and see legal holds. Retention only deletes resolved or closed tickets, skips tickets on hold or in open projects, requires a confirmation, and also runs nightly at 2 am.
- On a ticket you can add parts and other costs, and an admin can place a legal hold.
- Reports has date ranges, an SLA summary, a cost by department table, CSV downloads, and scheduled weekly or monthly report emails (a summary and a link; email sending must be on).
- Backup downloads a tar.gz of the database and attachments. It contains your settings and secrets, so store it privately. Restore validates the file and stages it. It is applied the next time the service restarts, and the old data is kept in a before-restore folder.
- Install the app from the browser (Install app, or Add to Home Screen on iPhone). Under Account, turn on alerts for assignments, on-call pages and approval requests. Push alerts require HTTPS. Once alerts are on for a device, a list under it lets each person choose which ones to get: ticket assigned to me, on-call pages, approvals waiting on me, on-call handoff notes, requester replied (on tickets assigned to you), SLA warnings and breaches (on tickets assigned to you), and new unassigned tickets (off by default because it can be busy). The choices belong to the person and apply to all of their devices.
- Teams cards for approval requests have buttons that open the ticket. Teams webhooks cannot send a click back, so you still sign in to decide.

