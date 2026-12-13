# API and webhooks

Two ways to connect other systems. The API lets a script or tool read and change tickets. Webhooks do the opposite: the help desk calls your system when a ticket changes.

## REST API

Create a key in Settings, then API. Send it in the `X-API-Key` header, or as a Bearer token. The full list of endpoints is in the same place, and a machine readable description (OpenAPI 3) is at `/api/v1/openapi.json`. That description holds no ticket data, so it needs no key.

![API documentation in Settings](images/api-docs.png)

| Call | What it does |
| --- | --- |
| `GET /api/v1/tickets` | List tickets. Filters: `status` (or `open_all`), `priority`, `tag`, `updatedSince`, `limit`, `offset` |
| `POST /api/v1/tickets` | Create a ticket. Accepts `tags` and `customFields` |
| `GET /api/v1/tickets/{id}` | Read a ticket |
| `PATCH /api/v1/tickets/{id}` | Change status, priority, category, team, assignee, tags or custom fields |
| `GET /api/v1/tickets/{id}/details` | Tags, custom fields, parent and child links |
| `POST /api/v1/tickets/{id}/comments` | Add a note or reply |
| `GET /api/v1/tags` and `/api/v1/custom-fields` | Tag counts and custom field definitions |

Examples:

```bash
# Open tickets with a tag
curl -H "X-API-Key: $KEY" "https://help.example.org/api/v1/tickets?status=open_all&tag=onboarding"

# Change status and replace tags
curl -X PATCH https://help.example.org/api/v1/tickets/42 -H "X-API-Key: $KEY" \
  -H "Content-Type: application/json" -d '{"status":"pending","tags":["onboarding","laptop"]}'
```

Things to know:

- The list leaves out tickets flagged CJIS and merged tickets. Reading a ticket by number with a key still works, so treat keys like passwords.
- Keys are not limited by ticket visibility settings.
- Setting `tags` replaces the whole list. Setting a custom field to `null` clears it.

## Webhooks

Open Settings, then Webhooks. Add a name, a web address and the events to send:

- Ticket created
- Status changed
- Assigned
- Priority changed
- Reply or note added

![Webhook settings](images/webhooks-settings.png)

The signing secret is shown once when you add the webhook. Copy it then. You can make a new one at any time, and the old one stops working at once. Send test sends a message with no ticket data so you can check the receiver.

### What a message holds

Ticket number, subject, status, priority, type, category, team, assignee name, tags and a link, plus what changed. It never holds the description, requester name, email or phone, and it does not include reply text. Tickets flagged CJIS are never sent, and neither are tickets of restricted teams while ticket visibility is on.

```json
{"event":"ticket.status_changed","createdAt":"2026-12-12T15:04:05.000Z",
 "ticket":{"id":42,"subject":"Printer jam","status":"pending","priority":"high","type":"incident",
           "category":"Printer","team":"Help desk","assignee":"Terry Tech","tags":["floor-2"],"url":"https://help.example.org/#/tickets/42"},
 "change":{"from":"open","to":"pending"}}
```

### Checking the signature

Each call has these headers: `X-Helpdesk-Event`, `X-Helpdesk-Delivery`, `X-Helpdesk-Timestamp` and `X-Helpdesk-Signature`. The signature is `sha256=` followed by the hex HMAC SHA-256 of the timestamp, a dot, and the raw body, using the signing secret. Compare in constant time and reject messages older than five minutes. Samples for Bash, Node.js, Python and PowerShell are in Settings, then API.

### Delivery and limits

- A call counts as delivered when the receiver answers with a 2xx code within 10 seconds. Redirects are not followed.
- If it fails, the help desk tries again after 30 seconds and after 5 minutes, then stops. Waiting retries are held in memory, so a restart cancels them.
- Settings, Webhooks lists the last 50 deliveries with the result.
- Use https for anything that leaves the server. Addresses in the 169.254 range and addresses with a username or password are refused.
- Up to 10 webhooks. Adding, changing, rotating and deleting are written to the audit log.

Tested against a stand-in receiver only, not against a real chat or automation product.
