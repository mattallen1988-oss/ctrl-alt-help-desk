# Alerts from monitoring tools, and n8n

Two ways to connect monitoring and automation tools without writing code. The alert receiver lets tools such as Uptime Kuma, Prometheus Alertmanager and Grafana open tickets by themselves. The n8n examples show how a self-hosted workflow tool can use the help desk's webhooks and API.

## What the alert receiver does

- A "down" alert opens one ticket, with the tool's name as the requester and the tags `alert` and the sender's name.
- If the same thing reports "down" again while its ticket is open, the help desk adds a short note (on the first repeat, then every tenth) instead of opening another ticket. A flapping monitor cannot flood the queue.
- A "recovered" alert adds a note and, if you chose it, resolves the ticket. A new outage after that opens a new ticket.
- A sender can be linked to a technical service, so every ticket it opens shows that service, its owner and what else depends on it.
- Each sender has its own secret address. Only a hash of the secret is stored. Pause a sender or make a new address at any time. The old address stops working at once.

![Alert senders in Settings](images/alert-senders.png)

![A ticket opened by Uptime Kuma, linked to a technical service and tagged](images/alert-ticket.png)

## Set up a sender

1. Sign in as an admin and open Settings, then Alert senders.
2. Type a name (for example "Uptime Kuma"), choose the tool, and pick the priority to use when the tool does not say. Optionally pick a technical service.
3. Leave "Resolve the ticket when the tool reports a recovery" on if you want tickets to close themselves.
4. Choose Add sender. Copy the address that appears. It is shown once.
5. Paste the address into your tool using the steps below.
6. Choose Check a sample on the sender. It shows how a sample alert would be read and creates no ticket.

### Uptime Kuma

1. In Uptime Kuma, open Settings, then Notifications, then Setup Notification.
2. Set Notification Type to Webhook.
3. Paste the address into Post URL.
4. Set Request Body to Preset - application/json.
5. Turn on Default enabled and Apply on all existing monitors if you want every monitor to use it.
6. Choose Test. The help desk answers with how many alerts it received. A test message from Uptime Kuma has no monitor, so it opens no ticket. Stop a real monitor for a minute to see a ticket open.

Uptime Kuma statuses Pending and Maintenance are ignored. Only Down opens a ticket and only Up recovers it.

### Prometheus Alertmanager

Add a receiver to `alertmanager.yml`, then route to it:

```yaml
route:
  receiver: helpdesk
receivers:
  - name: helpdesk
    webhook_configs:
      - url: "https://help.example.org/api/alerts/PASTE_THE_SECRET_ADDRESS_PART"
        send_resolved: true
```

Reload Alertmanager (`curl -X POST http://localhost:9093/-/reload` or restart the service). The `severity` label sets the priority: `critical` is critical, `warning` is normal, `info` is low. Anything else uses the sender's default. The `summary` annotation becomes the ticket subject and `description` becomes the body. Each alert's fingerprint is its identity, so one alert always maps to one ticket.

### Grafana alerting

1. In Grafana, open Alerting, then Contact points, then Add contact point.
2. Choose the Webhook integration and paste the address as the URL. Use POST.
3. Add the contact point to a notification policy. Grafana sends the same shape as Alertmanager, so create the sender in the help desk with the Alertmanager type.

### Any other tool

Send a POST with JSON to the address:

```bash
curl -X POST "https://help.example.org/api/alerts/PASTE_THE_SECRET_ADDRESS_PART" \
  -H "Content-Type: application/json" \
  -d '{"key":"nightly-backup","status":"firing","subject":"Nightly backup failed","description":"Exit code 2 at 01:05","priority":"high"}'
```

Send the same `key` with `"status":"resolved"` (or `ok`, `up`, `recovered`) when it is fixed. `subject` is required. `priority` is optional (`critical`, `high`, `normal`, `low`).

## Limits and safety

- The address is a secret. Anyone who has it can open tickets, so keep it in the monitoring tool only and use https. Make a new address if it leaks.
- Each sender is limited to 120 alerts a minute, and each sending address to 300 requests a minute. Change these with the environment settings `ALERT_PER_SENDER_PER_MINUTE` and `ALERT_PER_ADDRESS_PER_MINUTE`.
- Up to 20 senders, and up to 20 alerts in one Alertmanager message.
- Alert text is shown as plain text. Control characters are removed and the length is capped.
- Alert tickets are not marked CJIS. If a monitor watches a CJIS system, link the sender to a technical service that is flagged CJIS, or mark the ticket yourself.
- The receiver has been tested against sample messages in the same shape these tools send. It has not been tested against a running Uptime Kuma, Alertmanager or Grafana.

## n8n examples

n8n is a self-hosted workflow tool that can connect hundreds of services. The help desk needs nothing special for it: n8n can receive webhooks, call the API and post to the alert receiver. Three example workflows are in the repository folder [docs/n8n](https://github.com/mattallen1988-oss/ctrl-alt-help-desk/tree/main/docs/n8n).

| File | What it does |
| --- | --- |
| `ticket-alerts-to-ntfy.json` | Receives a help desk webhook, checks its signature, and sends a push message to an ntfy topic |
| `weekday-open-ticket-digest.json` | Every weekday at 8:00, reads open tickets with the API and sends a short summary |
| `open-ticket-from-any-trigger.json` | A starting point for opening a ticket from any n8n trigger (email, form, RSS, a database) through the alert receiver |

### Import and use one

1. In n8n, choose Create workflow, then the three dots menu, then Import from file, and pick one of the JSON files.
2. Open each node and replace the example addresses (`ntfy.example.org`, `help.example.org`) with yours.
3. For the first workflow: in the help desk, open Settings, then Webhooks, add a webhook that points to the n8n Production URL of the first node (it ends in `/webhook/helpdesk-tickets`), and copy the signing secret. In n8n, open the Check signature node and replace `PASTE_THE_WEBHOOK_SECRET_HERE` with it.
4. For the first workflow, n8n must allow the `crypto` module in Code nodes. If you run n8n in Docker, add `NODE_FUNCTION_ALLOW_BUILTIN=crypto` to its environment and restart it.
5. For the second workflow: create an API key in Settings, then API, and put it in the `X-API-Key` header of the Get open tickets node.
6. For the third workflow: create a sender of type "Any tool that sends JSON" and put its address in the Send to help desk node.
7. Turn the workflow on (Active) so the production URL works. Use the Test URL only while building.

What was tested: the workflow files are valid JSON with connected nodes, and the signature check code in the first workflow accepts a real signed help desk webhook and rejects a wrong secret, a changed body and an old timestamp. The workflows were not imported into a running n8n, so node settings may need small adjustments in your version.
