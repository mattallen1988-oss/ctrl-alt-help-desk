# Using the Help Desk

## Navigation

![Sidebar navigation](images/sidebar.png)

- **Queues:** Open, Assigned to me, My teams, Unassigned, SLA at risk, Resolved and All tickets. The numbers show live counts.
- **Service desk:** Outages, Weekly review, Knowledge base, Documents, Canned responses, Public safety and Automation.
- **Work and planning:** Team tasks, Workflows, Projects, Changes and Problems.
- **Assets and systems:** Assets, Technical services and the Access register.
- **Money and vendors:** Approvals, Budgets, Contracts and Vendors.
- **Reports:** Manager dashboard and Reports. Help and guides and a link to the request portal sit at the bottom.
- **Admin:** Settings, Agents, Approvers, Service catalog, Recurring tickets, System health and the Audit log. These show for admins.

## The ticket queue

![Open ticket queue](images/queue.png)

Each row shows the subject, requester, category and team, the linked asset, priority, status, the SLA clock and the assignee. Use the filters across the top to narrow by priority, type, category or team. Select several rows for bulk changes or to merge duplicates.

## Working a ticket

![Ticket detail](images/ticket-detail.png)

1. Read the request. Phone, department and work shift appear under **Contact and scheduling** on the right.
2. Choose **Take it** to assign the ticket to yourself, or pick an assignee.
3. Set the category, team and type. The SLA clock follows the priority.
4. Reply to the requester, or switch to **Internal note** for notes staff should not see. Use **Canned** for saved replies.
5. Log **Time spent**, then choose **Send, set pending**, **Send and resolve** or **Send reply**.
6. Use the cards in the middle when the ticket needs more:
   - **Files** for screenshots, PDFs and logs (up to 15 MB each). Files stay internal unless you tick **Share with requester**.
   - **Declare major incident** for outages that affect many people.
   - **Workflow** to start an onboarding or offboarding checklist.
   - **Request purchase approval**, **Request permission** and **Issue consumables**.
7. **Endpoint support > View Intune devices** shows the requester's managed devices when Intune is connected.

## Suggested knowledge base articles

![Suggested articles on a ticket](images/ticket-kb-suggestions.png)

When a ticket arrives, the help desk matches its subject and description against the knowledge base and shows suggested articles at the top. Open one to read it, then paste the steps into your reply. The same suggestions appear for staff on the request portal before they send a ticket.

## Knowledge base

![Knowledge base](images/knowledge-base.png)

Admins create articles under **Service desk > Knowledge base**. Each article is a **Draft**, **Agents only**, or **Public portal and agents**. Add keywords so suggestions match well.

## Articles from tickets

Open a solved ticket and use **Create article from ticket** in the Knowledge box. It makes a draft that agents and the portal cannot see until an admin publishes it.

- The title is the ticket subject, and the keywords come from the subject and category.
- The body has the problem, the last reply to the requester as the fix, and the latest three internal notes under a heading that tells you to remove names, addresses and anything private before publishing. A last line records which ticket it came from.
- One ticket makes one draft. If a draft exists, the box links to it instead of offering the button, and a second request returns the same draft.
- In the Knowledge base, each draft shows a **From ticket** link back to the ticket.

## Request portal for staff

![Request portal](images/request-portal.png)

Share `https://your-helpdesk/#/submit` on your intranet or in Teams. Staff choose **Something is broken** or **I need something**, give their name, email, phone, department and work shift, describe the problem and send. They get a private status link to follow the ticket and reply.

## Merging duplicates

Select two or more tickets in the queue, or open a ticket and choose **Merge**. Pick the main ticket. The conversation, time and approvals move over, the duplicate closes, and each requester keeps a private status link.

## Wallboard

Open the Monitor icon in the top bar, or Settings, Wallboard, Open wallboard in a new tab (or `#/wallboard`), for a full-screen, read-only summary for a wall display. It shows ticket counts, SLA risk, the tickets that need attention, and open tickets by team and by agent, and refreshes every 20 seconds. Requester details are never shown, CJIS-flagged tickets show "Restricted ticket", and `#/wallboard?subjects=0` hides all subjects. The screen needs a signed-in agent session, so use a dedicated account.

## Status board

A quieter wall display for the front of the office. Open `https://your-host/#/wallboard/status`, or choose **Status board** in the wallboard header. It shows only:

- Outage alerts: open outage notices (including internal-only ones) and major incidents, in red or amber, with the latest update and how long ago they started.
- Known issues: every known error from Problems, with its workaround.
- A bar while a maintenance window is running.
- A green "All clear" banner when there are no outages or major incidents.

It refreshes every 20 seconds and turns red with "Out of date" if the data stops. No ticket text, requester names, emails or phone numbers are sent. Tickets with a CJIS flag show "Restricted ticket". Add `?subjects=0` (as in `#/wallboard/status?subjects=0`) to hide notice text, subjects and workarounds and show titles only. Like the main wallboard, it needs a signed-in agent session.

![Status board](images/status-board.png)

## Diagnostics collector

On a ticket, open the Diagnostics box and choose **Create link** (copy it) or **Email it to the requester**. The link works once and expires in 7 days.

The person opens the link, downloads a short read-only script (Windows PowerShell, or Mac and Linux shell), and runs it. The script prints everything it found and asks before sending. If they type Y, the report is saved on the ticket as an internal note from "Diagnostics collector". If the help desk cannot be reached, the script saves a text file they can attach instead.

What it reads: computer name, signed-in user name, system version, last restart, pending restart, free disk space, network adapters and DNS, connection tests (gateway, DNS lookup, the help desk server, the internet), the five busiest programs by memory, and on Windows the antivirus status, battery and counts of recent errors by source. It does not read files, passwords, browsing history or error message text, and it changes nothing.

Notes: nothing runs remotely, so it works for any device the person can reach, with no agent installed. Windows blocks unsigned downloaded scripts by default, so the page tells the person to start it with `powershell -ExecutionPolicy Bypass -File`. Ask your security team whether they want the script signed or allowlisted. The script text is in `server/diagnostics.ts` if you want to add or remove checks.

## Maintenance windows

Plan downtime from **Maintenance** in the Service desk menu (every agent can see the list, and only admins can add or cancel windows). The same list is also in Settings, Maintenance.

![Maintenance page](images/maintenance-page.png) Each window has a title, a start and end time, an optional message, and two switches.

- Show a notice to staff: a yellow notice appears at the bottom of the request portal and the agent screens, from 14 days before the start until the end. The wallboard shows an amber bar while a window is running. Only the title, message and times are public.
- Pause SLA alerts and extend targets: while the window runs, no SLA warnings or breach alerts go out. When it ends, open tickets that have not been answered or resolved get their targets pushed out by the working time the window covered, and each one gets a note saying so. Pending tickets keep their own paused clock. This happens once per window, on the next minute check, including after a restart.

A window can last up to 14 days. Upcoming or running windows can be edited or cancelled. A window that has ended cannot be changed, because its targets were already moved. Creating, editing, cancelling and applying a window is written to the audit log.

Limits: windows apply to the whole help desk, not to one team, and no Teams message is sent when one starts. The SLA column on a ticket still counts down during a window and jumps back once it ends.

## Snooze tickets

Use Snooze on a ticket when you are waiting on something and do not want it in your working queues. Choose Tomorrow, In 3 days, Next Monday, In 1 week, a date you pick, or Until the requester replies.

1. Open the ticket and select Snooze.
2. Pick when it should come back.
3. The ticket leaves Open, Assigned to me, My teams, Unassigned, SLA at risk and the counts. It stays in All tickets and search, and it appears under Snoozed in the sidebar.
4. It wakes at 6 AM on the chosen date, or as soon as the requester replies. A note is added to the ticket and the person who snoozed it and the assignee get an alert (switch "Snoozed tickets coming back" under Account).
5. Select Wake now on the blue banner to bring it back early. Resolving a ticket clears the snooze.

Snooze does not pause the SLA clock and does not change the status. The Weekly review leaves snoozed tickets out of its exceptions and marks them in All open mode.

## Retro theme

Select the game controller button in the top bar to switch the staff screens to a classic desktop look: gray panels, raised buttons, navy title bar and square corners. Select it again to go back. The choice is saved per browser. The requester portal keeps the standard look.


## Watchers and CC

Every ticket has a Watchers and CC card in the right column.

- **Watch:** select Watch to follow a ticket you do not own. You get a browser alert for requester replies, technician replies, internal notes, assignment, reopening, resolution, SLA misses and major incidents, except for things you did yourself. Switch it on or off under Account with "Tickets I am watching". Your followed tickets are listed under Watching in the sidebar.
- **Add staff:** choose another agent to add them as a watcher.
- **CC by email:** type an email address, for example a chief or supervisor. They get a copy of each technician reply and the resolution notice, and can reply by email to add to the ticket. Internal notes are never sent. A CC never receives the requester's status link, so they cannot reopen, rate or view the ticket in the portal.
- A ticket can have up to 15 watchers and copied people. The requester cannot be added as a CC. Adds and removals are noted on the ticket and in the audit log.

Copies go out only when email sending is set up, and only for technician replies. Copied people are not told about notes, status changes other than resolution, or the original request.

## Manager dashboard

Manager dashboard (sidebar, next to Reports) gives a manager one page to read in a few minutes. It needs View access to Reports and has a Print button. Pick the last 7, 30 or 90 days. Every figure is compared with the same length of time before it.

- **What stands out:** plain sentences, for example resolved on time fell 12 points, volume is up 40 percent, tickets are past their deadline, or one agent holds far more tickets than the rest.
- **Cards:** open tickets now (unassigned and urgent), past deadline now, tickets created and resolved, resolved on time, first response on time, average time to resolve, and satisfaction.
- **Eight-week chart:** new tickets against resolved tickets by week.
- **Oldest open tickets:** the five longest waiting, with links.
- **Tables:** by support team, category, requesting department, and workload by agent (open now, resolved, average time to resolve, satisfaction).

Merged tickets are not counted. Satisfaction needs at least 5 ratings before it is called out in the highlights.

## Outage status page

Open **Outages** in the sidebar to post a notice: a short title, Degraded or Outage, and a plain message. Add updates as things change (Investigating, Cause found, Monitoring, Resolved). Notices show on the public page at `/#/service-status` (no sign-in) and as a banner on the request portal. Resolved notices stay for 7 days. Planned maintenance and known-issue banners appear there as well. Anyone with the address can read it, so leave out names and sensitive details. Only admins can delete a notice.

**Your choice whether it goes on the portal:** the form has a box, on by default, labelled Show on the request portal main page and the public status page. Untick it to keep a notice staff-only. Each open notice has a Hide from portal or Show on portal button, so you can decide later. Declaring a major incident has the same box. Staff-only items still show to agents and still feed canned reply variables.

## Canned reply placeholders

In the canned reply editor, click a button to add a placeholder such as the requester first name, ticket number, asset tag, your name, today's date, the status page address or the current outage. The preview shows a sample ticket. Unknown placeholders are rejected on save.

## SLA holidays

Under Settings, SLA, Business hours, add holidays so the SLA clock stops on those days like a weekend. Use the Add federal holidays buttons, then add or remove Town days and select Save changes. Critical tickets still run around the clock. Open tickets keep their current due dates; new and reopened tickets use the holiday list. On-call paging treats a holiday as after hours.

## Related tickets and suggestions

Each ticket has a Related tickets panel: open tickets (and ones resolved in the last 7 days) with a similar subject, the same asset or the same requester. Merge keeps the older ticket, and nothing merges by itself. If three or more different people report the same problem within 2 hours, the panel suggests posting an outage notice.

The agent New ticket form warns about likely duplicates while you type. The portal and ticket forms suggest knowledge base articles from the subject and details, and people can mark them helpful or not.

Help and guides in the sidebar (and Help in the portal header) opens this wiki. Admins can change or hide it in Settings > General > Help link.
## Using it on a phone

The agent screens work on a phone, and the app can be installed to the home screen (browser menu, Add to Home screen).

1. A bar at the bottom has Open, Mine, New, At risk (with counts) and Menu, which opens the full list of pages.
2. Open a ticket and the bottom bar changes to the actions you need most: Take it (assign to yourself), Call (dials the requester's phone number), Reply (jumps to the reply box and opens the keyboard) and Resolve (Reopen once it is resolved).
3. On a phone the conversation and reply box come first. Files, major incident, CJIS, workflow and purchase tools follow below them. On a computer the layout is unchanged.

![Ticket queue on a phone](images/mobile-queue.png) ![Ticket on a phone with action bar](images/mobile-ticket.png)
