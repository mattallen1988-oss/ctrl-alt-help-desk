# Using the Help Desk

## Navigation

![Sidebar navigation](images/sidebar.png)

- **Queues:** Open, Assigned to me, My teams, Unassigned, SLA at risk, Resolved and All tickets. The numbers show live counts.
- **Workspace:** Team tasks, Workflows, Knowledge base, Approvals, Access register, Assets, Reports, Canned responses and a link to the request portal.
- **Admin:** Settings, Agents, Recurring tickets and the Audit log. These show for admins.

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

Admins create articles under **Workspace > Knowledge base**. Each article is a **Draft**, **Agents only**, or **Public portal and agents**. Add keywords so suggestions match well.

## Request portal for staff

![Request portal](images/request-portal.png)

Share `https://your-helpdesk/#/submit` on your intranet or in Teams. Staff choose **Something is broken** or **I need something**, give their name, email, phone, department and work shift, describe the problem and send. They get a private status link to follow the ticket and reply.

## Merging duplicates

Select two or more tickets in the queue, or open a ticket and choose **Merge**. Pick the main ticket. The conversation, time and approvals move over, the duplicate closes, and each requester keeps a private status link.

## Wallboard

Open the Monitor icon in the top bar, or Settings, Wallboard, Open wallboard in a new tab (or `#/wallboard`), for a full-screen, read-only summary for a wall display. It shows ticket counts, SLA risk, the tickets that need attention, and open tickets by team and by agent, and refreshes every 20 seconds. Requester details are never shown, CJIS-flagged tickets show "Restricted ticket", and `#/wallboard?subjects=0` hides all subjects. The screen needs a signed-in agent session, so use a dedicated account.
