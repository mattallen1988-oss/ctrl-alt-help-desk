# Security and Admin

## Settings

![Settings](images/settings.png)

Admins configure everything under **Settings**: General (name, logo, categories, departments), SLA and hours, Assignment, Support teams, Snipe-IT, Microsoft Teams, Email intake, Identity and devices, Requester emails, Security, Automation and API.

## Sign-in hardening

1. Turn on MFA for your own account under **Account**, then require it for all agents under **Settings > Security**. The help desk blocks the change until your own account has MFA, so you cannot lock yourself out.
2. Set a password policy and an idle sign-out time. Thirty minutes or less is common for sensitive environments.
3. An admin can reset an agent's MFA from **Agents**.

## Roles and access

Each account has a role, and each role sets one of three levels for every area of the help desk: None, View or Edit. Open Settings, then Roles to see the matrix.

- Areas: Tickets, Assets (Snipe-IT), Knowledge base, Workflows and team tasks, Projects, changes and problems, Budgets, quotes and contracts, Access register, Public safety, Reports, Automation, Canned responses, Wallboard.
- Admin always has everything. Settings, Agents, Audit log, Recurring tickets and the Service catalog stay admin only for every other role.
- Ready-made roles: Agent (full access, cannot be changed, same as before), Help desk technician, Public safety technician, Manager, Finance and Read-only. Change what they allow, or make your own with New role.
- Pick a role for each person on the Agents page. A role that is in use cannot be deleted. The last active admin cannot be demoted.
- Menu items for areas a person cannot reach are hidden, and the server also refuses the request, so a typed address does not get around it. Changes apply on the person's next click.
- Role changes are written to the audit log.

Limits: this controls which screens and actions a person has. It does not yet limit which tickets a person sees (team scoping is planned), and the CJIS flag is still an audit record, not a lock.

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

## System health

Admins see **System health** at the bottom of the sidebar. It refreshes every minute and shows OK, Check or Problem next to each item, with what to do about it:

- **Server:** database integrity check, disk space (Check at 85 percent, Problem at 95), start time.
- **Address:** the saved Public URL (a Problem if it is `http://` while the page is served over HTTPS, the mistake that breaks diagnostics and email links), the HTTPS certificate days left, and whether staff sign-in is required.
- **Backups:** the last encrypted off-server backup (Problem if it failed or is over 30 hours old) and the last restore test (Check if over 8 days old or never run). The backup scripts now leave a small status file in `data/backup-status/` so the app can read it. After updating, run `sudo ./deploy/backup-offsite.sh` once so the file appears.
- **Connections:** Snipe-IT (answers, how fast), outgoing email, each email intake mailbox (last good check), Teams, Microsoft sign-in.
- **Scheduled jobs:** when asset alerts, the SLA summary, weekly report, access review and retention cleanup last ran.

The certificate is read from the server itself, so behind a service such as Cloudflare you see that service's certificate. The public `/api/health` address still answers a simple OK for uptime monitors.
