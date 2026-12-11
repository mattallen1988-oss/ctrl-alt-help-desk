# Technical services

The technical service catalog lists the systems IT runs, such as email, the network or dispatch. It is separate from the [service catalog](My-Tickets-and-Templates), which is the menu staff request from.

Open **Workspace > Technical services**. Everyone who can view Assets can read it. Only administrators add, edit or delete services.

## What each service records

1. Name, what it does, and a group such as Infrastructure or Public safety.
2. How critical it is (Critical, High, Normal, Low) and its hours (around the clock or business hours).
3. Owner, support team, vendor, a recovery target such as "Back within 4 hours", an address, and Snipe-IT asset tags typed in as text.
4. Whether it handles CJIS (Criminal Justice Information Services) data. This is a label only.
5. Which other services it depends on. Loops are refused.
6. Runbook notes. Do not store passwords here.

## Where it shows up

- **On a ticket:** the Technical service box in the right column. Pick a service and the ticket records it with a note. The box shows the owner, what the service depends on, and what else breaks if it is down.
- **On outage notices:** when posting an outage, pick the service affected. Everything that depends on it, directly or through others, shows Affected by a dependency until the notice is resolved.
- **On the catalog page:** open ticket counts and the current status of each service.

The public status page does not name internal services.

## Limits

- Status comes only from outage notices staff post. Nothing is monitored automatically.
- Asset tags are text, not live links to Snipe-IT.
- The catalog does not change ticket routing or SLA clocks.
