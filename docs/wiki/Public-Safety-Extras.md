# Public Safety Extras

## Phone paging for after-hours critical tickets

The on-call rules under Automation page the person on call for urgent tickets and escalate to the backup if nobody answers. Phone paging adds a short message to the person's phone for each of those pages.

![Public safety page](images/public-safety-page.png)

1. Open Public safety in the menu.
2. Enter a text address for each person on call. This is an email address your carrier turns into a text, such as 9105550100@vtext.com. A phone number is optional and is passed to the webhook.
3. Optional: add a webhook address and token for your own text or voice relay. Each page is a JSON POST with title, message, text, priority, ticketId, link and the person's name, email and phone.
4. Admins can send a test page. Recent pages shows whether each page was sent or failed.

Text addresses need outbound email set up. Some carriers have retired their gateways, so run a test page first.

## CJIS flag and report

On a ticket, tick Touches a CJIS system and optionally choose the system. It is off by default.

![CJIS checkbox on a ticket](images/public-safety-cjis-card.png)

The CJIS ticket report on the Public safety page lists marked tickets for a date range with who marked them, who worked on them, status and dates, and downloads as CSV. Marking, unmarking and each report download are recorded in the audit log. Merging tickets keeps the mark.

## On-call handoff notes

At shift change the person going off writes a short note for the next person on call. Open Public safety (or Automation, On call tab), type the note, pick Everyone or one team, and press Post handoff. The help desk freezes a snapshot with the note: urgent tickets (critical, high or major), open and unassigned counts, maintenance windows in progress or starting soon, and pages still waiting for a response. Whoever is on call now, and anyone on call within 24 hours for that team, gets a push notification. Each reader presses Got it, and the note lists who has read it and when. Notes you have not read from the last 3 days have an amber border. Only the author or an admin can delete a note. Posting and deleting need Edit access to Public safety, reading needs View. Handoff notes and deletions are in the audit log.

## Hiding CJIS tickets

To limit who can see tickets with the CJIS flag, see [Ticket visibility and the CJIS lock](Ticket-Visibility).

## Limits

- Phone paging has only been tested against mock servers.
- Paging follows the existing on-call rules. There is no separate phone-call or acknowledge-by-reply feature.
- The CJIS mark is a record for audit preparation. It does not control access to CJIS systems.
