# Tags, child tickets and custom fields

Three ways to organize work beyond category and priority.

![A ticket with tags, child tickets and extra details](images/ticket-structure.png)

## Tags

Short labels on a ticket, such as `onboarding` or `floor-2`. Anyone on the help desk can add them on the ticket page. Tags are lowercase, up to 30 characters, with up to 10 per ticket. Spaces become dashes.

- Filter the ticket list by tag. Tags show under the subject.
- Settings, then Fields and tags, lists every tag with its count. An administrator can remove a tag from all tickets there.
- The API accepts `tags` when creating or updating a ticket.

![Ticket list with tags and child tickets](images/tickets-tags.png)

## Parent and child tickets

Break a job into steps. On the parent, type a subject under "Parent and child tickets" and select Add. The child copies the requester, category, team and asset, and can be assigned on its own.

- One level only. A child cannot have its own children, and a ticket cannot be its own parent.
- To link an existing ticket, open it and enter the parent ticket number. Use Unlink to undo.
- Up to 25 children per parent.
- When the last open child is resolved, the parent gets a note that it can be resolved.
- Optional: Settings, Fields and tags, can stop a parent from being resolved while children are open. It is off by default. When on, it also applies to workflows and bulk changes.
- Staff who cannot see a child ticket (see Ticket visibility) see only "Restricted ticket" in the list.

## Custom fields

Settings, then Fields and tags. An administrator adds fields of these types: text, number, date, dropdown (with choices) and checkbox. Up to 20 fields.

![Custom field settings](images/custom-fields-settings.png)

- Fields are always optional and appear under "Extra details" on every ticket. Technicians fill them in on the ticket page. Changes are written to the ticket history.
- Each field has a switch, "Show on the new ticket form". It is off by default so forms stay short. Requesters on the portal never see custom fields.
- A field's name, choices and form switch can change later. Its type cannot. Deleting a field deletes the values saved on tickets.
- The API uses the field key, for example `{"customFields":{"start_date":"2027-01-05"}}`.
