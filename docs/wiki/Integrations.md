# Integrations

Each integration is optional. Settings are under **Settings** in the admin menu, with secrets in `.env` on the server.

## Snipe-IT

1. In Snipe-IT, create an API token for a service user with only the access you need.
2. In **Settings > Snipe-IT**, enter the base URL (no `/api/v1`) and the token, then test.
3. You can then look up people and their devices, attach assets to tickets, see repair history, issue consumables, check out license seats, and write the ticket number into Snipe-IT notes.
4. **Asset alerts** open tickets for warranty expiry, end of life, assets due for audit, equipment overdue for return and software licenses about to expire.

## Microsoft Teams

- **Alerts to a channel:** create a Workflows webhook in Teams, paste it into **Settings > Microsoft Teams** and test. You get cards for new, assigned and resolved tickets, SLA warnings and workflow steps.
- **Tickets from a channel:** an outgoing webhook lets staff type `@HelpDesk` to open or check tickets. The server must be reachable over HTTPS from Microsoft's cloud. If Cloudflare is in front of it, a bot challenge can block Teams. See the Teams steps in the README.
- **Tested against a real Teams channel (December 2026):** the test card, a new ticket card, opening a ticket from the channel, and the systems down and back up cards. The other commands and card types have not been tested live.

## Email

- **Email to ticket:** a Microsoft 365 mailbox is read through Microsoft Graph, and each message opens a ticket. Replies from the requester attach to the same ticket.
- **Email settings in the app:** admins can enter the mail service, address, login name and app password under Settings, Email intake, then use Test connection and Save. No restart or `.env` edit is needed, and saved settings override `.env`. The password is stored encrypted. Use a dedicated mailbox.
- **Email without Microsoft 365:** set `IMAP_HOST` (and `IMAP_USER`, `IMAP_PASSWORD`, `EMAIL_MAILBOX`, `EMAIL_INTAKE_ENABLED=true`) to read any IMAP mailbox instead. The help desk only reads the mailbox, never moves or deletes mail, and ignores mail already there at first start. Extra mailboxes work only with Microsoft 365. Exchange Online mostly blocks basic IMAP sign-in, so use the Graph setup for it.
- **Sending without Microsoft 365:** set `SMTP_HOST`, `SMTP_PORT` (587 with `SMTP_SECURE=false`, or 465 with `true`), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` and `EMAIL_SEND_ENABLED=true`. IMAP and SMTP were tested only against local test servers, so send one real message end to end before relying on them.
- **Replies to requesters:** set `EMAIL_SEND_ENABLED=true`, give the app the Graph **Mail.Send** application permission scoped to the help desk mailbox, and set `PUBLIC_URL` so links in emails work.

## Importing old tickets

Admins can load ITarian tickets from a CSV export. See [Import from ITarian](Import-from-ITarian).

## Entra sign-in and Intune

- **Entra SSO** signs agents in with Microsoft and fills in requester details. Agent access is tied to named accounts in `ENTRA_AGENT_BINDINGS`.
- **Intune lookup** is read-only and uses the Graph `DeviceManagementManagedDevices.Read.All` application permission.

## API

`POST /api/v1/tickets` with your API key opens tickets from Power Automate, monitoring tools and scripts. See the README for an example.

Step-by-step setup for each item is in the [README](https://github.com/mattallen1988-oss/ctrl-alt-help-desk#readme).

## Monitoring alerts and n8n

Uptime Kuma, Prometheus Alertmanager, Grafana and any tool that can send JSON can open and resolve tickets through the alert receiver. n8n workflows can use webhooks, the API and the receiver. See [Alerts and n8n](Alerts-and-n8n).

## Identity and endpoint settings in the app

An admin can enter Microsoft sign-in (Entra), Intune and the remote support console address in Settings, Identity & devices. No `.env` editing is needed.

- Microsoft sign-in needs the tenant ID, client ID, client secret and redirect address. The redirect address is prefilled. Test checks them with Microsoft but does not complete a user sign-in.
- Once sign-in is filled in, paste each agent's Entra user object ID to allow Microsoft sign-in for that agent.
- Intune needs the tenant ID, client ID and secret. Test reads managed devices and reports a missing permission or admin consent.
- Saved settings override `.env`, apply immediately and survive restarts. Secrets are encrypted and never shown again. After a restore onto a new server, re-enter them. Use server settings goes back to `.env`.
- Save with the **Save** button at the bottom of that form. The **Save changes** button at the top of Settings does not include these fields.
- These need a Microsoft admin to create the app registrations.
- **Testing status (December 2026):** the **Test** buttons for Microsoft sign-in and Intune passed against a real tenant and the settings saved. A linked agent account has signed in with Microsoft, and the request form has filled in requester details. A device lookup on a ticket has not been confirmed yet. Intune device actions have only been tested against a stand-in.
