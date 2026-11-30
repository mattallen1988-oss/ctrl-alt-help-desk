# Integrations

Each integration is optional. Settings are under **Settings** in the admin menu, with secrets in `.env` on the server.

## Snipe-IT

1. In Snipe-IT, create an API token for a service user with only the access you need.
2. In **Settings > Snipe-IT**, enter the base URL (no `/api/v1`) and the token, then test.
3. You can then look up people and their devices, attach assets to tickets, see repair history, issue consumables, check out license seats, and write the ticket number into Snipe-IT notes.
4. **Asset alerts** open tickets for warranty expiry, end of life and assets due for audit.

## Microsoft Teams

- **Alerts to a channel:** create a Workflows webhook in Teams, paste it into **Settings > Microsoft Teams** and test. You get cards for new, assigned and resolved tickets, SLA warnings and workflow steps.
- **Tickets from a channel:** an outgoing webhook lets staff type `@HelpDesk` to open or check tickets. The server must be reachable over HTTPS from Microsoft's cloud.

## Email

- **Email to ticket:** a Microsoft 365 mailbox is read through Microsoft Graph, and each message opens a ticket. Replies from the requester attach to the same ticket.
- **Replies to requesters:** set `EMAIL_SEND_ENABLED=true`, give the app the Graph **Mail.Send** application permission scoped to the help desk mailbox, and set `PUBLIC_URL` so links in emails work.

## Entra sign-in and Intune

- **Entra SSO** signs agents in with Microsoft and fills in requester details. Agent access is tied to named accounts in `ENTRA_AGENT_BINDINGS`.
- **Intune lookup** is read-only and uses the Graph `DeviceManagementManagedDevices.Read.All` application permission.

## API

`POST /api/v1/tickets` with your API key opens tickets from Power Automate, monitoring tools and scripts. See the README for an example.

Step-by-step setup for each item is in the [README](https://github.com/mattallen1988-oss/it-helpdesk#readme).
