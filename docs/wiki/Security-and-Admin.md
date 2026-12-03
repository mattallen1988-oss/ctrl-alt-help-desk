# Security and Admin

## Settings

![Settings](images/settings.png)

Admins configure everything under **Settings**: General (name, categories, departments), SLA and hours, Assignment, Support teams, Snipe-IT, Microsoft Teams, Email intake, Identity and devices, Requester emails, Security, Automation and API.

## Sign-in hardening

1. Turn on MFA for your own account under **Account**, then require it for all agents under **Settings > Security**. The help desk blocks the change until your own account has MFA, so you cannot lock yourself out.
2. Set a password policy and an idle sign-out time. Thirty minutes or less is common for sensitive environments.
3. An admin can reset an agent's MFA from **Agents**.

## Audit log

![Audit log](images/audit-log.png)

**Admin > Audit log** records sign-ins, failed attempts, setting changes, access grants and removals, merges and file downloads. Use **Download CSV** for review.

## Recurring tickets

**Admin > Recurring tickets** creates tickets on a schedule, such as monthly patch review or a backup restore test.

## Major incidents

On the first ticket of an outage, choose **Declare major incident** and write a plain public message. A banner appears on the portal, and people can tap "This affects me too" to link their ticket.

## Backups

Run `deploy/backup.sh` from cron. It saves the database and the attachments folder from the data directory. Test a restore on a spare machine at least once.

## Updating

```bash
cd /opt/it-helpdesk && git pull && docker compose up -d --build
```

## Secrets at rest

Session tokens and the API key are stored as one-way hashes. The Snipe-IT token, Teams links, Microsoft and mail secrets and two-step sign-in seeds are encrypted with a key in the data folder (`mail.key`) or `MAIL_SECRET_KEY`. Older plain-text values are protected automatically on the first start after an upgrade. Backups include `mail.key` so a restore can read the secrets. If the key is missing, Settings shows a warning and the secrets must be entered again. The key sits on the same server as the database, so this protects copies of the database, not a fully compromised server.
