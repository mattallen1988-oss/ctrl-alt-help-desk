# My tickets and ticket templates

## My tickets

Requesters open **My tickets** from the top of the request portal (`/#/my`). They see every request they sent, with its status, who is handling it, and a **Waiting for your reply** flag when IT needs an answer. Opening a ticket shows the same page as the status link, with a reply box, file upload and rating.

![My tickets list](images/my-tickets.png)

### How requesters sign in

- **Email link.** They enter their work email and receive a one-time link that expires in 15 minutes. A link is sent only if that address already has tickets, and the page shows the same message either way. This needs `EMAIL_SEND_ENABLED=true`, the Mail.Send permission and `PUBLIC_URL`.
- **Microsoft sign-in.** Shown when Entra is configured. It does not give access to the agent side.

Sessions last 12 hours. Once signed in, the request form pre-fills name, phone, department and shift from the last ticket.

## Ticket templates

Admins open **Admin > Ticket templates**. Each template is a card on the request portal, for example "Printer or copier problem". A template has:

1. A name and a short description.
2. Type, priority, category and team, which the requester never has to pick.
3. Up to 12 short questions: short answer, long answer, pick one, yes or no, or date. Each can be required and can have help text.
4. An optional question whose answer is added to the ticket subject, such as "Printer or copier problem: 2nd floor copy room".

![Request picker](images/request-picker.png)

![Template editor](images/template-editor.png)

Six starter templates are included. Turn one off with its switch, reorder with the arrows, or delete it. Tickets already created are never changed. The portal always keeps a **Something else** card for the open form. Agents can start from the same templates on the New ticket page, and the agent keeps control of type, priority, category and team.

## Attachments on the request form

Requesters can add up to 5 files (15 MB each) when they submit. Images, PDFs, Office files and text are accepted. If one file fails to upload the request is still saved.

## Satisfaction follow-ups

The resolved email includes a reopen link and a "it is fixed" link. Each opens the status page with the action ready for one confirming click. Requesters can also use **Reopen this request** on any resolved ticket and add a note. Closed tickets can be reopened for 14 days. Reopening clears the rating.

Teams gets a card when a requester rates a ticket Not good (with their comment) or reopens one. Turn it off in **Settings > Teams**.

### Requiring sign-in to send a request

Turn on **Require sign-in** in Settings, General, under Request portal. Staff then sign in (Microsoft, or an emailed one-time link) before the request form appears.

- Their name, email, phone, department and shift are filled in from their last ticket. The email comes from the sign-in itself and cannot be typed over, so nobody can send a request as someone else.
- Emailed links go to people who already have tickets, agents, and any address on the domains you list in **Email domains allowed to sign in**. Microsoft sign-in needs no list.
- **Message for people who cannot sign in** appears under the sign-in options, for example the help desk phone number.
- The setting will not turn on unless Microsoft sign-in, or email sending plus the Public URL, is set up. Email intake, Teams commands and the API are not affected. Status links in emails still work without signing in.
- Device lookup on the form uses only the signed-in person's own devices.
