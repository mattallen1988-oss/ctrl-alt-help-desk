# Ctrl-Alt-Help Desk

**A free, self-hosted IT help desk that connects to Snipe-IT and Microsoft Teams. One container, one SQLite file, no external database.**

![Ticket queue with priorities, SLA timers and linked Snipe-IT assets](docs/wiki/images/hero-queue.png)

Built with local governments, schools and other small IT teams in mind. It runs on Linux or any Docker host and plugs into **Snipe-IT** (asset inventory) and **Microsoft Teams** (alerts and ticket creation from a channel). The screenshot uses the built-in sample data.

[Quick start](#quick-start-with-docker-recommended) | [Wiki and screenshot tour](docs/wiki/Home.md) | [Docker details](docs/wiki/Docker-Deployment.md) | [MIT license](LICENSE)

## What it does

| Area | Features | Borrowed from |
| --- | --- | --- |
| Queues | Open, Assigned to me, Unassigned, SLA at risk, Resolved, All, with live counts | Jira Service Management queues |
| Ticket types | Incident ("Something is broken") and Request ("I need something") | JSM request types, ITIL |
| SLAs | First-response and resolution targets per priority, business-hours calendar, clock pauses while Pending, warning window, Teams alerts on risk and breach | JSM, Freshservice, Zammad |
| Assignment | Category owners, then optional load balancing to the least busy agent | Freshservice Dispatch'r / round robin |
| Agent tools | Canned responses with placeholders, internal notes, time tracking, bulk edit, collision detection ("Jordan is typing a reply") | osTicket, Freshservice, FreeScout |
| Self-service | 5-field request portal, private status page per ticket, requester replies, thumbs up/down satisfaction survey | JSM portal, Zendesk CSAT |
| Snipe-IT | Look up people and their assigned devices, attach assets to tickets, live asset panel, repair history per device, optional notes written back to Snipe-IT | GLPI ticket and CMDB linking |
| Teams | Adaptive Card alerts through a Workflows webhook, plus `@HelpDesk` in a channel to open or check tickets | |
| Merging | Fold duplicate tickets into one main ticket: conversation, time, approvals and supply checkouts move over, the duplicate closes and locks, each requester keeps a private status link | Freshservice and Zendesk merge |
| Reports | Volume, SLA attainment, satisfaction, by category, priority, channel, agent, and top problem devices | |
| API | `POST /api/v1/tickets` for Power Automate, monitoring tools, and scripts | |

## Quick start with Docker (recommended)

Verified on Ubuntu 24.04 LTS with Docker 29 and Docker Compose v5. Any Linux host with Docker Engine and Compose v2 should work.

1. Install Docker if it is not already installed:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER   # log out and back in afterward
   ```
2. Copy this folder to the server, for example `/opt/it-helpdesk`, then:
   ```bash
   cd /opt/it-helpdesk
   cp .env.example .env
   nano .env
   ```
   At minimum set `TZ`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10+ characters), and `PUBLIC_URL`.
   Then create the data folder and give it to the container's user (UID 1000), or the database cannot be written:
   ```bash
   mkdir -p data && sudo chown 1000:1000 data
   ```
3. Build and start:
   ```bash
   docker compose up -d --build
   docker compose logs -f     # Ctrl+C to stop watching
   ```
4. Open `http://SERVER-IP:5000` from the server itself, or set up HTTPS (next section) and browse to your `PUBLIC_URL`. Sign in with the admin email and password from `.env`.
5. Go to **Settings** and connect Snipe-IT and Teams using the steps below.

The database lives in `./data/helpdesk.db` on the host. Updating is `git pull` (or copy new files) followed by `docker compose up -d --build`.

## Docker with automatic HTTPS and backups (full stack)

This is the recommended way to run it on a server. One command starts the help desk, a Caddy web server that handles HTTPS, and a backup container that saves the database every night. Needs Docker Engine and Docker Compose v2 (verified on Ubuntu 24.04 LTS with Docker 29 and Compose v5). See the Docker wiki page for details.

Before you start:
- A Linux server with ports 80 and 443 open to the people who will use it (and to the internet if you use a public name for automatic certificates).
- A DNS name pointing at the server, such as helpdesk.example.gov.

**Option A: public hostname, automatic certificate**
```bash
cd /opt/it-helpdesk
sudo ./deploy/install.sh helpdesk.example.gov
```

**Option B: internal hostname with your own certificate**
```bash
cd /opt/it-helpdesk
mkdir -p certs
cp /path/to/your.crt certs/helpdesk.crt      # certificate plus chain
cp /path/to/your.key certs/helpdesk.key
sudo ./deploy/install.sh helpdesk.corp.local --internal
```

The script installs Docker if needed, creates `.env` (keeping one that exists), sets `HELPDESK_HOST` and `PUBLIC_URL`, creates a random admin password if you left the default, starts the stack and prints the sign-in details. Then open the address it prints, sign in, and connect Snipe-IT and Teams under Settings.

Day to day:
```bash
./deploy/check.sh                      # containers, HTTPS, certificate expiry, newest backup, disk space
./deploy/update.sh                     # back up, rebuild from this folder, restart, wait until healthy
docker compose -f docker-compose.https.yml logs -f helpdesk
docker compose -f docker-compose.https.yml exec -T backup sh /backup-loop.sh now   # backup right now
```

**Ticket visibility and reports:** optional team-scoped ticket visibility and a CJIS lock (Settings, Visibility), emergency changes with a change advisory board agenda and calendar, known errors with a knowledge base draft, a read-only Auditor role and a monthly report with print and CSV. See docs/wiki/Ticket-Visibility.md, docs/wiki/Changes-and-Problems.md and docs/wiki/Reports.md. The CJIS lock hides tickets inside the app only. It is not a CJIS certification.

**AI helpers (optional, off by default):** summarize a ticket, draft a reply, and suggest a category and priority using a model you host yourself (Ollama, llama.cpp or vLLM) or a hosted service with an access key (such as Cloudflare Workers AI). Tickets marked CJIS are never sent, names, emails and phone numbers are removed, and a person approves every suggestion. See docs/wiki/AI-Helpers.md and `docker-compose.ai.yml`. Tested only against a stand-in model server.

**API and webhooks:** a documented REST API (list, create, update, tag, comment, with an OpenAPI description) and signed outgoing webhooks for ticket events. Webhook messages carry no description or requester contact details, and CJIS tickets are never sent. See docs/wiki/API-and-Webhooks.md. Tested only against a stand-in receiver.

**Alert receiver and n8n:** Uptime Kuma, Prometheus Alertmanager, Grafana or any JSON sender can open tickets, add repeats to the open ticket and resolve it on recovery. Three example n8n workflows are in docs/n8n. See docs/wiki/Alerts-and-n8n.md. Tested against sample messages, not against the running tools.

**SLA policies:** different response and resolution targets by category, team, department or ticket type, with an optional 24x7 clock. The first matching policy wins, and tickets that match none use the main targets. See docs/wiki/SLA-Policies.md.

**Saved views:** name a queue with its filters (including tags), keep it in the sidebar, and let an admin share it with everyone. See docs/wiki/Saved-Views.md.

**Intune device actions:** from a ticket, sync, quick scan, update definitions, restart or lock the requester's managed device. Off by default, limited to the requester's own devices, logged, and wipe is never offered. See docs/wiki/Intune-Actions.md. Tested against a stand-in for Microsoft only.

**Tags, child tickets and custom fields:** tags with filtering, one level of parent and child tickets, and up to 20 admin-defined optional fields. See docs/wiki/Tags-Subtickets-and-Custom-Fields.md.

**Portainer:** step-by-step guide in docs/wiki/Portainer-Stack.md. Use `docker-compose.portainer.yml`. It has no `.env` file and no folder mounts, so it works as a Portainer repository stack. In Portainer choose Stacks, Add stack, Repository, enter the repository address (with an access token if it is private), set the compose path to `docker-compose.portainer.yml`, and add the environment variables `HELPDESK_HOST`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` (the rest are optional). Data is kept in Docker volumes, and backups go to `/opt/it-helpdesk/backups` on the host (change with `BACKUP_PATH`). The error "env file .env not found" means a compose file that needs `.env` was used in Portainer.

Backups go to `./backups` (database `helpdesk-*.db.gz` and `attachments-*.tar.gz`), nightly at `BACKUP_HOUR` (default 2 AM server time), kept for `KEEP_DAYS` (default 30). Copy that folder to another machine or share, because a backup on the same disk does not survive a disk failure. Backups contain secrets such as Snipe-IT and email credentials, so protect the folder.

To restore a backup in Docker:
```bash
docker compose -f docker-compose.https.yml stop helpdesk
gunzip -c backups/helpdesk-YYYYMMDD-HHMMSS.db.gz > data/helpdesk.db
rm -f data/helpdesk.db-wal data/helpdesk.db-shm
tar -xzf backups/attachments-YYYYMMDD-HHMMSS.tar.gz -C data      # if you want the files back too
sudo chown -R 1000:1000 data
docker compose -f docker-compose.https.yml start helpdesk
```

What has been verified: the help desk and Caddy containers from `docker-compose.https.yml` have run on Ubuntu 24.04 with Docker 29 and Compose v5, with an automatic Let's Encrypt certificate, the built-in health check, in-place updates with `docker compose up -d --build`, and encrypted off-server backups with a restore test (see "Encrypted off-server backups and restore test" below). What has not been run end to end: the nightly `backup` container in the compose file, the Portainer stack, and the internal-certificate option. Run a restore on a spare machine once before you depend on any backup.

Good to know:
- The image is built from `node:24-bookworm-slim`, runs as the unprivileged `node` user (UID 1000) and has a health check on `/api/health`. Caddy waits for it to be healthy before it starts.
- The simple `docker-compose.yml` publishes the app only on `127.0.0.1:5000`. Put HTTPS in front of it, or use the full stack above.
- Updating keeps your data: `git pull`, then `./deploy/update.sh` (or `docker compose -f docker-compose.https.yml up -d --build helpdesk caddy`). Take a backup first. A rebuild can take 15 minutes or more on a small server.
- Set `PUBLIC_URL` to the address people type, so links in emails and Teams cards work. `HELP_URL` changes the target of the Help link.

## HTTPS with a reverse proxy

Teams only calls HTTPS addresses, and staff passwords should never cross the network in clear text, so put a proxy in front.

**Caddy (easiest, automatic certificates):**
```bash
sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile     # change helpdesk.example.org to your hostname
sudo systemctl reload caddy
```

**nginx with Let's Encrypt:**
```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx.conf /etc/nginx/sites-available/it-helpdesk
sudo nano /etc/nginx/sites-available/it-helpdesk   # change the hostname
sudo ln -s /etc/nginx/sites-available/it-helpdesk /etc/nginx/sites-enabled/
sudo certbot --nginx -d helpdesk.example.org
sudo systemctl reload nginx
```

If the server is internal only, Teams alerts (outbound) still work. Creating tickets from Teams (inbound) needs the server reachable from Microsoft's cloud over HTTPS, for example through a DMZ proxy, Cloudflare Tunnel, or Azure Application Proxy.

## Install without Docker (systemd)

```bash
# Node.js 24
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs build-essential python3 sqlite3

# App user and files
sudo useradd --system --home /opt/it-helpdesk --shell /usr/sbin/nologin helpdesk
sudo mkdir -p /opt/it-helpdesk && sudo cp -r . /opt/it-helpdesk
cd /opt/it-helpdesk
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo cp .env.example .env && sudo nano .env
sudo chown -R helpdesk:helpdesk /opt/it-helpdesk

# Service
sudo cp deploy/it-helpdesk.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now it-helpdesk
sudo journalctl -u it-helpdesk -f
```
With systemd the database is stored in `/var/lib/it-helpdesk`.

## Ticket workspace integrations

For email-created tickets, configure the existing Teams workflow under **Settings > Microsoft Teams** and enable **An email opens a ticket**. This switch is independent of non-email creation alerts. The card includes the ticket number and subject, not the email body, attachments, callback number or shift. Set the public URL to include an **Open ticket** button. Delivery is best effort; a Teams outage does not block mailbox intake.

### Knowledge base and contact details

Open **Service desk > Knowledge base**. Admins create or edit an article, enter a title, keywords and instructions, then choose **Draft**, **Agents only** or **Public portal and agents**. The portal, agent intake and ticket detail show up to three articles based on matching subject words against titles and keywords. Drafts are never suggested; internal articles are never returned by the public suggestion endpoint. Public articles can be read without signing in: do not publish internal procedures or credentials.

Both intake forms require **Phone number**, **Department** and **Work shift** under **Contact and scheduling**. Department is a drop-down. To change the list, open **Settings > General > Departments** and enter one department per line, then click **Save changes**. The server only accepts departments from that list on the portal and agent forms. Entra and Snipe-IT values are matched to the list ignoring case; anything that does not match is cleared so the requester picks from the list. Tickets created from email, Teams or the REST API keep whatever department they send, and agents can edit contact details from the ticket sidebar. Shift is entered manually; this integration does not infer a work schedule.

### Support teams

Support teams are the groups that work tickets (Help Desk, GIS, Network and Infrastructure, Public Safety Technology, Applications, Telecom and Security by default).

1. Open **Settings > Support teams**.
2. Click agent names under each team to add or remove members. An agent can be on more than one team.
3. Add a team by typing its name and clicking **Add**. Remove one with the trash icon (existing tickets keep the old team name until re-routed).
4. Under **Routing**, choose the **Default team** and which team each category goes to. Portal, email and Teams tickets start in the category's team or the default team.
5. Click **Save changes**.

Agents choose a team when creating a ticket, or leave **Route by category**. On a ticket, change **Team** in the sidebar to re-route it; the change is logged. In the ticket list, select several tickets and use **Route to team**. **My teams** in the left menu shows open tickets for every team you belong to, and the **Any team** filter narrows any queue. With **Settings > Assignment > Automatic assignment** set to load balanced, new tickets go to the least busy member of their team (category owners still win, and a team with no active members falls back to all agents). **Reports** shows ticket volume by team, and Teams channel cards include the team.

### Entra SSO and requester autofill

1. Use a single-tenant Microsoft Entra **Web** app registration (commercial cloud). Register the exact HTTPS callback `https://helpdesk.example.org/api/auth/entra/callback`. Use the same origin that serves the self-hosted app. Keep local admin access for recovery.
2. Grant delegated `User.Read`; the app asks for `openid profile email User.Read`. It uses [Microsoft's authorization code flow with PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) and calls [Graph `/me`](https://learn.microsoft.com/en-us/graph/api/user-get?view=graph-rest-1.0) after sign-in. There is no directory-wide user search or background profile sync.
3. Set `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_REDIRECT_URI` in the host `.env`. The portal's **Fill my details with Microsoft** loads name, email, department and business phone (mobile fallback). Missing values remain editable. Requester profile access expires after one hour, can be cleared from the form, and does not grant agent privileges.
4. For agent SSO, provision the local agent/admin first. Map the Entra **user object ID**, not the email or app ID, to that local user's **numeric ID**. Example: `ENTRA_AGENT_BINDINGS='{"11111111-1111-4111-8111-111111111111":2}'`. The authenticated admin can obtain local IDs from `/api/users` using the browser on the self-hosted origin. Unmapped or disabled agents cannot sign in to the agent workspace via SSO. Local roles remain authoritative. Apply MFA and Conditional Access in Entra.
5. Restart the service after configuration. Verify one mapped agent can sign in, an unmapped user can only use requester autofill, and local recovery works. Do not test with a live administrator first.

**Testing status (December 2026):** the **Test** button passed against a real Microsoft tenant, the settings saved, a linked agent account signed in with Microsoft, and the request form filled in the requester's details from Microsoft Entra.

### Intune device lookup

1. Create a separate confidential app in the same commercial-cloud tenant with the Microsoft Graph **application** permission `DeviceManagementManagedDevices.Read.All` and administrator consent. This permission can read devices tenant-wide; the help desk restricts its endpoint to agents and filters results to the ticket requester's UPN. Do not grant read/write or privileged device operations. Microsoft documents the permission and active Intune license requirement in [List managedDevices](https://learn.microsoft.com/en-us/graph/api/intune-devices-manageddevice-list?view=graph-rest-1.0).
2. Set `INTUNE_TENANT_ID`, `INTUNE_CLIENT_ID`, `INTUNE_CLIENT_SECRET` on the Linux host. Restrict `.env` access. Restart and check **Settings > Identity & devices**. “Configured” describes local settings, not a successful tenant test.
3. On a ticket, choose **Endpoint support > View Intune devices**. The requester email must match the device's user principal name. Aliases, shared devices and unassigned devices can yield no match. The lookup shows the name, OS, serial number, compliance and last sync, with no device commands. Snipe-IT remains the source for asset custody and consumable balances.

**Testing status (December 2026):** the **Test** button passed against a real Microsoft tenant and the settings saved. A device lookup on a ticket has not been confirmed yet. Tickets opened from Teams have no requester email, so they find no device.

### Remote-support feasibility and handoff

ITarian offers two different functions: interactive desktop takeover with configurable user prompts and timeout behavior ([Remote Control settings](https://help.itarian.com/topic-459-1-1005-14939-remote-control-settings.html)), and command-line/PowerShell support through a separately configurable remote-tools profile ([Remote Tools settings](https://wiki.itarian.com/frontend/web/topic/how-to-configure-remote-tools-settings-in-a-profile)). A desktop session is not permission to open a terminal.

**Recommendation:** Pilot a separately hosted [MeshCentral](https://github.com/Ylianst/MeshCentral) service, whose Apache-2.0 project includes browser desktop and terminal access for enrolled devices. Keep endpoint enrollment, technician authentication, device-level authorization, session logs and end-user consent in the remote-support service, not in the ticket application. Require MFA, explicit approval with deny-on-timeout, and a restricted device group for the pilot. Test those controls on the selected release before enabling real endpoints. Leave terminal access disabled unless independently approved. Do not treat this evaluation as a public-safety compliance certification.

**Alternative:** If support is mainly for already-managed servers with existing RDP or SSH access rather than roaming staff endpoints, evaluate [Apache Guacamole](https://guacamole.apache.org/). It is an Apache-2.0 browser gateway for RDP, VNC and SSH, not an endpoint inventory or enrollment system. The same help desk console handoff can point to either product.

**Implemented scope:** Set `REMOTE_SUPPORT_URL` to the HTTPS landing page of your secured console (no credentials, session tokens or query string), then restart. **Prepare support handoff** adds an internal ticket note. **Continue to support console** opens the separate console; no ticket data, tokens or commands are sent. The note records preparation, not proof of consent or a completed session. This release does not install an endpoint agent, start desktop sessions, embed a terminal, or import session recordings.

**Pilot acceptance test:** On a non-production device, verify a technician with desktop-only access cannot open a terminal, a declined or expired consent prompt never opens a session, the end user can terminate access, and the console records the technician, target device, start and end times. Have a supervisor reconcile the console log to the ticket before considering broader deployment.

## Email-to-ticket intake

The optional Microsoft 365 commercial-cloud worker reads a dedicated mailbox's Inbox every minute. It needs outbound HTTPS, not an inbound webhook, mail server or public callback. Intake is off by default.

1. Choose a dedicated Exchange Online user or shared mailbox, such as `helpdesk@example.org`. Use the mailbox's sign-in identifier (UPN), not a distribution list. Make sure routing and inbox rules deliver support messages to its Inbox and leave them there until processed.
2. Have your Microsoft 365 administrator register a single-tenant Entra application and create a client secret. Keep the secret value on the Linux host. Grant the Exchange Online **Application Mail.Read** role scoped to this mailbox; verify the help desk mailbox is in scope and an unrelated mailbox is not. Do not also grant unrestricted tenant-wide Mail.Read. Follow the [Microsoft Exchange Online application RBAC setup](https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac). Mail.ReadWrite is not needed. Mail.Send is only needed for outbound email (next section).
3. In the server `.env` file, set `EMAIL_INTAKE_ENABLED=true`, `EMAIL_MAILBOX` to the mailbox UPN, `EMAIL_TENANT_ID` to the directory GUID, `EMAIL_CLIENT_ID` to the application GUID, and `EMAIL_CLIENT_SECRET` to the secret value. Restrict access to `.env` to the service operator and account. Do not send the secret through chat or put it in source control.
4. Back up the database and deploy the updated source. For Docker, run `docker compose up -d --build --force-recreate`. For systemd, rebuild the application as described in the installation section and run `sudo systemctl restart it-helpdesk`.
5. Open **Settings > Email intake** as an admin. After activation, send a fresh message from another account. Select **Check inbox now** or wait for the scheduled check. In **All tickets**, verify the subject, sender, body and **via Email** label. Check the mailbox status and imported count if no ticket appears. A 403 usually means the mailbox scope or permissions need attention; also verify that the credential has not expired.

**Behavior:** The first start begins at activation time rather than importing the old inbox. Later restarts resume from the saved checkpoint, including messages that arrived during downtime and are still in the Inbox. The worker follows [Graph message-list pagination](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0), rechecks an overlapping time window, and commits each ticket together with its duplicate-detection record. It does not modify read status, move or delete mail, or send acknowledgments. It skips the configured mailbox's own messages, explicit automatic replies, and recognized bounces. A sender address is not proof of identity; apply anti-spoofing and spam filtering at the mail gateway.

Each eligible message opens a new ticket, unless its subject carries a ticket tag such as `[Ticket #42]` and it comes from that ticket's requester; then it is added to that ticket as a reply (see **Email replies to requesters** below). The first 20,000 characters of the plain-text body are imported. Up to 10 non-inline attachments per message are saved to the ticket as internal files. Sovereign-cloud endpoints are not included. To stop importing, set `EMAIL_INTAKE_ENABLED=false` and restart; re-enabling the same mailbox resumes its saved position.

## Email without Microsoft 365 (IMAP and SMTP)

Any mailbox that offers IMAP can open tickets, and any SMTP server can send the replies and alerts. Nothing in Microsoft 365 is needed. Setting `IMAP_HOST` selects IMAP; leaving it empty keeps the Microsoft 365 behavior above.

1. Create a dedicated mailbox such as `helpdesk@example.gov` on your mail server (Dovecot, Postfix, Zimbra, Zoho, Fastmail, Google Workspace, an on-premises Exchange server with IMAP turned on, and similar).
2. Create an app password if the provider offers one (required for Google Workspace with 2-step sign-in). Keep it on the server only.
3. In `.env`, set:

```
EMAIL_INTAKE_ENABLED=true
EMAIL_MAILBOX=helpdesk@example.gov
IMAP_HOST=imap.example.gov
IMAP_PORT=993
IMAP_SECURE=true
IMAP_USER=helpdesk@example.gov
IMAP_PASSWORD=the-app-password
IMAP_FOLDER=INBOX
```

4. To send replies and alerts through SMTP as well:

```
EMAIL_SEND_ENABLED=true
SMTP_HOST=smtp.example.gov
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=helpdesk@example.gov
SMTP_PASSWORD=the-app-password
SMTP_FROM=Help Desk <helpdesk@example.gov>
PUBLIC_URL=https://helpdesk.example.gov
```

Use port 587 with `SMTP_SECURE=false` (the connection upgrades to TLS) or port 465 with `SMTP_SECURE=true`. A relay that needs no sign-in can leave `SMTP_USER` empty. For an internal server with a self-signed certificate, set `IMAP_TLS_REJECT_UNAUTHORIZED=false` or `SMTP_TLS_REJECT_UNAUTHORIZED=false`.

5. Restart (`docker compose up -d --force-recreate`), then open **Settings > Email intake**. The card should say **IMAP inbox**. Send a fresh message from another account and select **Check inbox now**.

**Behavior:** The worker checks every minute and only reads. It never marks mail as read, moves it or deletes it. The first start ignores mail already in the folder. After a restart it resumes from the last message it handled, including mail that arrived during downtime. If the server renumbers the folder, it rereads mail received since activation and skips what it already handled. It skips the mailbox's own messages, automatic replies, bulk mail and bounces. Subjects tagged `[Ticket #42]` from the requester are added to that ticket, exactly as with Microsoft 365. Up to 10 attachments per message are saved to the ticket.

**Limits:** Extra mailboxes (`EMAIL_EXTRA_MAILBOXES`) are Microsoft 365 only. Microsoft 365 (Exchange Online) itself no longer allows basic IMAP sign-in for most tenants, so use the Graph setup above for that. This path was tested only against local test IMAP and SMTP servers, not against a live Dovecot, Gmail or Exchange server, so check one real message end to end before relying on it.

## Import tickets from ITarian (CSV)

Admins can bring existing tickets over from an ITarian Service Desk CSV export. Open **Settings > Import**.

1. In ITarian, open the ticket list, include closed tickets and the date range you need, and export to CSV. Include ticket number, subject, status, priority, help topic, requester, requester email, assigned staff, created date, closed date and description if the export lets you choose columns.
2. Choose the file on the Import tab. The help desk matches columns by name (Ticket ID, Subject, Status, Priority, Help Topic, Requester, Assigned To, Created, Closed and similar). Fix any column that was matched wrongly.
3. Review the status and priority matches, and choose a category or agent for values that had no match. Unmatched topics become Other and unmatched staff leave the ticket unassigned. The original value is kept in the description.
4. Select **Check without importing**. It reports how many tickets would be added and writes nothing.
5. Select **Import**. The whole file is saved in one step, so an error saves nothing.

**Behavior:** Imported tickets keep their original created and closed dates, and the description starts with the original ITarian ticket number. No email, Teams card, page or push alert is sent, no automation rules run, and SLA clocks stay off so old tickets do not show as breached. Importing the same file again skips tickets already imported, matched by ticket number. Slash dates are read month first unless the file contains a day above 12. Comma, semicolon and tab separated files work. Up to 20,000 tickets per file.

**Limits:** Replies, attachments and ITarian customer records are not part of a ticket list export, so they are not imported. A resolution or notes column becomes one internal note. This was tested with a sample file shaped like a typical export, not with a real ITarian export, so run the check step first and confirm the column matches.

## Encrypted off-server backups and restore test

The backup scripts in `deploy/` make one encrypted archive (database and attachments), copy it to another machine or cloud storage, remove old copies, and prove the copy can be restored. This works with the basic `docker-compose.yml` setup, which has no backup container.

**Set up (Ubuntu, about 10 minutes):**

1. From the help desk folder, run `sudo ./deploy/install-offsite-backup.sh`. It installs the tools, creates a passphrase, and adds a nightly 2:15 AM backup and a Sunday 3:30 AM restore test.
2. Copy the passphrase it prints into your password manager, on a different machine from the server. Without it the backups cannot be opened.
3. Choose where the copy goes. Edit `sudo nano /etc/it-helpdesk-backup.conf` and set one of:
   - `RCLONE_REMOTE=name:folder` for any rclone destination (SFTP, SMB share, S3, OneDrive, Backblaze). Run `sudo apt install rclone` and `sudo rclone config` first.
   - `RSYNC_TARGET=user@host:/path` for a Linux machine you reach with an SSH key. Set `SSH_KEY` to the key file, and make sure root on the server can log in without a password.
4. Check `DATA_DIR` in that file points at your data folder (for the pilot, `/home/ubuntu/it-helpdesk/data`).
5. Run the first backup: `sudo ./deploy/backup-offsite.sh`. It prints the file name, size and ticket count.
6. Run the restore test against the off-server copy: `sudo ./deploy/restore-test.sh --remote`. Add `--boot` to also start a throwaway copy of the app on the restored data (needs Docker). It never touches live data.
7. Run `./deploy/check.sh` any time to see the last backup and restore test.

**Behavior:** The database is copied with SQLite's online backup, so the app keeps running. The script checks the copy, encrypts it with AES-256, decrypts it once to prove the passphrase works, uploads it, confirms the upload is visible, then deletes local copies older than `KEEP_DAYS_LOCAL` (14) and remote copies older than `KEEP_DAYS_REMOTE` (90). On failure it writes the reason to `backups/last-backup.json`, and optionally pings `HEALTHCHECK_URL` at `/fail` (works with self-hosted Healthchecks or an Uptime Kuma push monitor) and posts to `ALERT_WEBHOOK`. A decrypted archive can also be uploaded with Settings > Costs, retention and backup > Restore.

**Limits:** Tested with a stand-in for rclone and Docker, not a real cloud or SSH server, so run steps 5 and 6 once and look at the result before relying on it. The SSH (`RSYNC_TARGET`) path was not run at all here. Lose the passphrase and the backups are unreadable. A backup contains secrets, so keep the destination private.

## Email settings in the app

Admins can enter the email settings in the app instead of editing `.env`. Open Settings, then Email intake.

1. Choose the mail service (iCloud Mail, Gmail, Other IMAP and SMTP, or Microsoft 365 Graph). The server names and ports fill in for iCloud and Gmail.
2. Enter the help desk address, the login name and an app password.
3. Turn on "Open tickets from incoming email" and, if wanted, "Send replies and alerts by email".
4. Choose Test connection. If the login name is rejected, the test tries the name part and the full address and fills in the one that works.
5. Choose Save. The new settings take effect at once, with no restart. "Send test email to me" confirms sending.

Saved settings override the matching `.env` values. "Use server settings" removes them and goes back to `.env`. The password is encrypted with a key in `DATA_DIR/mail.key` (or `MAIL_SECRET_KEY` if set) and is never shown again. After a restore onto a new server, enter the password again. Use a dedicated mailbox, because every new message in the watched folder becomes a ticket. Extra Microsoft 365 mailboxes still use `EMAIL_EXTRA_MAILBOXES`.

### Identity and endpoint settings in the app

An admin can enter the Microsoft sign-in (Entra), Intune and remote support console settings in **Settings > Identity & devices** instead of editing `.env`.

- **Microsoft sign-in:** tenant ID, client ID, client secret and redirect address (prefilled from the address in your browser). **Test** checks the tenant, client ID and secret with Microsoft. It does not complete a user sign-in, so try a real sign-in afterwards.
- **Agents:** once sign-in is filled in, a list of agents appears. Paste each agent's Entra user object ID to allow Microsoft sign-in for that agent. This replaces `ENTRA_AGENT_BINDINGS`.
- **Intune:** tenant ID, client ID and secret. **Test** signs in and tries to read managed devices, and says if the permission or admin consent is missing.
- **Remote support console:** the https address. It is validated, not contacted.
- **Save them with the Save button at the bottom of the Identity & devices form.** The **Save changes** button at the top of Settings does not include these fields, and a passing **Test** does not save anything. After saving and refreshing, each secret box reads "Saved. Leave blank to keep it".
- Saved settings override the matching `.env` values, take effect immediately, and survive restarts. Secrets are stored encrypted (same key as the saved email password, `DATA_DIR/mail.key` or `MAIL_SECRET_KEY`) and are never shown again. After a restore onto a new server, re-enter the secrets. **Use server settings** removes the saved values and goes back to `.env`.

## Secrets at rest

- **Session tokens** are stored only as a SHA-256 hash, so a copy of the database cannot be used to sign in. Signing out or a password reset ends the session as before.
- **The API key** is stored as a hash. It is shown once when generated and cannot be recovered. Generate a new one if it is lost.
- **Snipe-IT token, Teams links and secrets, Microsoft and mail secrets, and two-step sign-in seeds** are encrypted with AES-256-GCM. The key is `DATA_DIR/mail.key` (created on first start), or the value of `MAIL_SECRET_KEY` if you set one.
- **Upgrading** protects existing plain-text values automatically on the first start. People stay signed in and the API key keeps working.
- **Backups carry the key** (`mail.key`) so a restore onto a new server can read the saved secrets. The nightly encrypted backup includes it. The local `backup.sh` copies it as `mail-<time>.key` beside the database copy, so keep that folder private. If you set `MAIL_SECRET_KEY` instead, store that value in your password manager, because it is not in backups.
- If the key is missing after a restore, Settings shows a warning. Enter the Snipe-IT token and Teams links again. Agents with two-step sign-in need an admin reset.
- Limit: the key sits on the same server as the database, so this protects database copies, exports and backups taken apart from the key. It does not protect against someone with full access to the running server.

## Roles and access

Each account has a role, and each role sets one of three levels for every area of the help desk: None, View or Edit. Open Settings, then Roles to see the matrix.

- Areas: Tickets, Assets (Snipe-IT), Knowledge base, Workflows and team tasks, Projects, changes and problems, Budgets, quotes and contracts, Access register, Public safety, Reports, Automation, Canned responses, Wallboard.
- Admin always has everything. Settings, Agents, Audit log, Recurring tickets and the Service catalog stay admin only for every other role.
- Ready-made roles: Agent (full access, cannot be changed, same as before), Help desk technician, Public safety technician, Manager, Finance and Read-only. Change what they allow, or make your own with New role.
- Pick a role for each person on the Agents page. A role that is in use cannot be deleted. The last active admin cannot be demoted.
- Menu items for areas a person cannot reach are hidden, and the server also refuses the request, so a typed address does not get around it. Changes apply on the person's next click.
- Role changes are written to the audit log.

Limits: this controls which screens and actions a person has. It does not yet limit which tickets a person sees (team scoping is planned), and the CJIS flag is still an audit record, not a lock.

## Diagnostics collector

On a ticket, open the Diagnostics box and choose **Create link** (copy it) or **Email it to the requester**. The link works once and expires in 7 days.

The person opens the link, downloads a short read-only script (Windows PowerShell, or Mac and Linux shell), and runs it. The script prints everything it found and asks before sending. If they type Y, the report is saved on the ticket as an internal note from "Diagnostics collector". If the help desk cannot be reached, the script saves a text file they can attach instead.

What it reads: computer name, signed-in user name, system version, last restart, pending restart, free disk space, network adapters and DNS, connection tests (gateway, DNS lookup, the help desk server, the internet), the five busiest programs by memory, and on Windows the antivirus status, battery and counts of recent errors by source. It does not read files, passwords, browsing history or error message text, and it changes nothing.

Notes: nothing runs remotely, so it works for any device the person can reach, with no agent installed. Windows blocks unsigned downloaded scripts by default, so the page tells the person to start it with `powershell -ExecutionPolicy Bypass -File`. Ask your security team whether they want the script signed or allowlisted. The script text is in `server/diagnostics.ts` if you want to add or remove checks.

## On-call handoff notes

At shift change the person going off writes a short note for the next person on call. Open Public safety (or Automation, On call tab), type the note, pick Everyone or one team, and press Post handoff. The help desk freezes a snapshot with the note: urgent tickets (critical, high or major), open and unassigned counts, maintenance windows in progress or starting soon, and pages still waiting for a response. Whoever is on call now, and anyone on call within 24 hours for that team, gets a push notification. Each reader presses Got it, and the note lists who has read it and when. Notes you have not read from the last 3 days have an amber border. Only the author or an admin can delete a note. Posting and deleting need Edit access to Public safety, reading needs View. Handoff notes and deletions are in the audit log.

## Weekly review

Weekly review (sidebar, under Tickets) replaces opening every ticket in its own tab. It shows one list on the left and the selected ticket on the right, with its description, latest replies and notes, and quick drop-downs for status, priority and assignee. It needs Edit access to Tickets to mark tickets; View access can read it.

1. By default the list holds tickets that need a look: past their deadline, unassigned, no update in 5 days, waiting, or closed this week with an unhappy rating. Turn on All open tickets to review every open ticket instead. Pick a team to narrow it.
2. Move with the arrow buttons or the arrow keys (or J and K).
3. Mark reviewed (with an optional note), Snooze 7 days, or Add as ticket note (a private note on the ticket). Marking reviewed does not edit the ticket.
4. A reviewed or snoozed ticket leaves the list and comes back on its own if it changes afterwards. Show reviewed lists them again, and Undo clears the mark.
5. Finish review shows the week in numbers and the notes you left. Copy text, Save review (kept as a record), or Save and post to Teams.

## Approvers

Approvers (admin menu) is where you choose who can approve purchases and permission requests.

1. Open Approvers and press Add approver. Pick a help desk agent, or add a supervisor with no login by name and email (they approve from the emailed link).
2. Choose what they can approve: purchases and permissions, purchases only, or permissions only. For purchases you can also set a dollar limit. Leave it blank for no limit.
3. While the list is empty, any other agent can be chosen, as before. Once someone is on it, the approver drop-down on a ticket shows only the listed people who fit the request (the right type, and a limit that covers the amount). The server also refuses anyone else, so a hand-made request cannot get around the list.
4. Remove everyone to go back to open choice. Changes are written to the audit log. People still cannot approve their own requests.

## Adding vendors without a quote

On the Vendors page, press Add vendor and enter a name. Contact person, email, phone and notes are optional. The vendor shows up in the list and in the vendor drop-down when you add a quote or a contract. Saving the same name again updates its details, and quotes and contracts join the same entry whatever the capital letters. Open a vendor and press Edit details to change it, or Remove saved details to clear the contact info (its quotes and contracts stay).

## Snooze tickets

Use Snooze on a ticket when you are waiting on something and do not want it in your working queues. Choose Tomorrow, In 3 days, Next Monday, In 1 week, a date you pick, or Until the requester replies.

1. Open the ticket and select Snooze.
2. Pick when it should come back.
3. The ticket leaves Open, Assigned to me, My teams, Unassigned, SLA at risk and the counts. It stays in All tickets and search, and it appears under Snoozed in the sidebar.
4. It wakes at 6 AM on the chosen date, or as soon as the requester replies. A note is added to the ticket and the person who snoozed it and the assignee get an alert (switch "Snoozed tickets coming back" under Account).
5. Select Wake now on the blue banner to bring it back early. Resolving a ticket clears the snooze.

Snooze does not pause the SLA clock and does not change the status. The Weekly review leaves snoozed tickets out of its exceptions and marks them in All open mode.

## Retro theme

Select the game controller button in the top bar to switch the staff screens to a classic desktop look: gray panels, raised buttons, navy title bar and square corners. Select it again to go back. The choice is saved per browser. The requester portal keeps the standard look.


## Watchers and CC

Every ticket has a Watchers and CC card in the right column.

- **Watch:** select Watch to follow a ticket you do not own. You get a browser alert for requester replies, technician replies, internal notes, assignment, reopening, resolution, SLA misses and major incidents, except for things you did yourself. Switch it on or off under Account with "Tickets I am watching". Your followed tickets are listed under Watching in the sidebar.
- **Add staff:** choose another agent to add them as a watcher.
- **CC by email:** type an email address, for example a chief or supervisor. They get a copy of each technician reply and the resolution notice, and can reply by email to add to the ticket. Internal notes are never sent. A CC never receives the requester's status link, so they cannot reopen, rate or view the ticket in the portal.
- A ticket can have up to 15 watchers and copied people. The requester cannot be added as a CC. Adds and removals are noted on the ticket and in the audit log.

Copies go out only when email sending is set up, and only for technician replies. Copied people are not told about notes, status changes other than resolution, or the original request.

## Manager dashboard

Manager dashboard (sidebar, next to Reports) gives a manager one page to read in a few minutes. It needs View access to Reports and has a Print button. Pick the last 7, 30 or 90 days. Every figure is compared with the same length of time before it.

- **What stands out:** plain sentences, for example resolved on time fell 12 points, volume is up 40 percent, tickets are past their deadline, or one agent holds far more tickets than the rest.
- **Cards:** open tickets now (unassigned and urgent), past deadline now, tickets created and resolved, resolved on time, first response on time, average time to resolve, and satisfaction.
- **Eight-week chart:** new tickets against resolved tickets by week.
- **Oldest open tickets:** the five longest waiting, with links.
- **Tables:** by support team, category, requesting department, and workload by agent (open now, resolved, average time to resolve, satisfaction).

Merged tickets are not counted. Satisfaction needs at least 5 ratings before it is called out in the highlights.

## System health

Admins see **System health** at the bottom of the sidebar. It refreshes every minute and shows OK, Check or Problem next to each item, with what to do about it:

- **Server:** database integrity check, disk space (Check at 85 percent, Problem at 95), start time.
- **Address:** the saved Public URL (a Problem if it is `http://` while the page is served over HTTPS, the mistake that breaks diagnostics and email links), the HTTPS certificate days left, and whether staff sign-in is required.
- **Backups:** the last encrypted off-server backup (Problem if it failed or is over 30 hours old) and the last restore test (Check if over 8 days old or never run). The backup scripts now leave a small status file in `data/backup-status/` so the app can read it. After updating, run `sudo ./deploy/backup-offsite.sh` once so the file appears.
- **Connections:** Snipe-IT (answers, how fast), outgoing email, each email intake mailbox (last good check), Teams, Microsoft sign-in.
- **Scheduled jobs:** when asset alerts, the SLA summary, weekly report, access review and retention cleanup last ran.

The certificate is read from the server itself, so behind a service such as Cloudflare you see that service's certificate. The public `/api/health` address still answers a simple OK for uptime monitors.

## Outage status page

Post a notice from **Outages** in the sidebar (title, Degraded or Outage, and a plain message). Add updates as things change (Investigating, Cause found, Monitoring, Resolved). Notices appear on the public page at `/#/service-status`, which needs no sign-in, and as a banner on the request portal. Resolved notices stay for 7 days. Planned maintenance windows and known-issue banners from the Public safety page show there too. The page is hidden when the portal is turned off. Anyone with the address can read it, so keep the text free of names and sensitive details. Only admins can delete a notice. Every post, update and resolve is recorded in the audit log.

**Your choice whether it goes on the portal:** the form has a box, on by default, labelled Show on the request portal main page and the public status page. Untick it to keep a notice staff-only. Each open notice has a Hide from portal or Show on portal button, so you can decide later. Declaring a major incident has the same box. Staff-only items still show to agents and still feed canned reply variables.

## Canned replies and placeholders

Canned replies accept placeholders such as `{{requester.first_name}}`, `{{ticket.id}}`, `{{asset.tag}}`, `{{agent.name}}`, `{{today}}`, `{{status.url}}` and `{{outage.title}}`. In the editor, click a button to add one and check the preview with a sample ticket. Unknown placeholders are rejected when saving, so typos do not reach requesters.

## Related tickets and suggestions

- **Related tickets:** every ticket shows other open tickets (and ones resolved in the last 7 days) with a similar subject, the same asset or the same requester. Merged tickets are left out. A Merge button keeps the older ticket. Nothing merges by itself.
- **Outage hint:** when three or more different people report the same problem within 2 hours, the panel suggests posting a notice on the service status page.
- **While typing:** the agent New ticket form warns about likely duplicates, and the portal, New ticket form and ticket view suggest knowledge base articles from the subject and details. People can mark an article Yes or No for helpful, and the counts show on the Knowledge base page.
- **Help link:** Settings > General > Help link sets the address behind Help and guides in the sidebar and Help in the portal header. It defaults to the project wiki. Leave it empty to hide it. The `HELP_URL` environment variable sets the first default.

## Onboarding and offboarding checklists

The built-in "Employee onboarding" and "Employee offboarding" workflows now collect the person and the dates.

1. Start the workflow from New ticket, from an open ticket, or from the staff portal.
2. Fill in employee name, first day (onboarding) or last day (offboarding), and supervisor. Offboarding also asks for the employee email.
3. Each task gets a due date counted from that day. Templates set the offset per step ("Due, days from first/last day") and a Type of onboarding or offboarding.
4. Overdue tasks are flagged, and the Team tasks page has a "Coming up" panel listing running checklists, soonest first.
5. Offboarding adds a "Return list" note with Snipe-IT assets assigned to that email and access register grants, or says Snipe-IT is not connected.

Starting a workflow through the API without person details still works.

## Scheduled report emails

Admins can email reports to managers on a schedule. Open Reports, then "Scheduled report emails".

1. Pick a report: Manager summary (the same highlights and figures as the Manager dashboard), Overdue tickets, Tickets, SLA, or Costs.
2. Pick weekly or monthly, the weekday or day of the month (1 to 28), and the hour.
3. Enter the recipient emails and select Add.
4. Use Send now to test, and Pause or Resume to stop a schedule without deleting it.

If a send fails, the reason shows on the schedule and the app tries again the next day instead of repeating all day. Email sending must be turned on in Settings.

## One help desk for several clients

If you support several companies that must not learn about each other, list each one as a department and turn on **Keep clients separate** under **Settings > General**. Each client then gets its own private request link, and the client is filled in from the link.

- The public pages never list the departments, and a link shows only that client's name. `/#/submit` without a link asks people to use the one they were given.
- Outage notices, maintenance windows, known issues and knowledge articles show only to the client they are for. You choose **All clients** or one client when you post.
- Tickets from different clients cannot be merged or linked to the same major incident, and a known address of one client cannot be copied on another's ticket.
- Staff accounts see every client, so never give a client one. Service catalog items, workflow names and the help desk name are shared by all clients, so keep client names out of them. Ticket numbers are shared too.
- Turn on **Require registration** as well if requests must come from a verified address. Each person then belongs to the client whose link they registered with, and opening another link does not change that.
- For the help widget, add the last part of the link: `<script src="https://help.example.org/widget.js" data-client="LINK-KEY" defer></script>`.

## Using it on a phone

The agent screens work on a phone, and the app can be installed to the home screen (browser menu, Add to Home screen).

1. A bar at the bottom has Open, Mine, New, At risk (with counts) and Menu, which opens the full list of pages.
2. Open a ticket and the bottom bar changes to the actions you need most: Take it (assign to yourself), Call (dials the requester's phone number), Reply (jumps to the reply box and opens the keyboard) and Resolve (Reopen once it is resolved).
3. On a phone the conversation and reply box come first. Files, major incident, CJIS, workflow and purchase tools follow below them. On a computer the layout is unchanged.

![Ticket queue on a phone](docs/wiki/images/mobile-queue.png) ![Ticket on a phone with action bar](docs/wiki/images/mobile-ticket.png)

## Maintenance windows

Plan downtime from **Maintenance** in the Service desk menu (every agent can see the list, and only admins can add or cancel windows). The same list is also in Settings, Maintenance.

![Maintenance page](docs/wiki/images/maintenance-page.png) Each window has a title, a start and end time, an optional message, and two switches.

- Show a notice to staff: a yellow notice appears at the bottom of the request portal and the agent screens, from 14 days before the start until the end. The wallboard shows an amber bar while a window is running. Only the title, message and times are public.
- Pause SLA alerts and extend targets: while the window runs, no SLA warnings or breach alerts go out. When it ends, open tickets that have not been answered or resolved get their targets pushed out by the working time the window covered, and each one gets a note saying so. Pending tickets keep their own paused clock. This happens once per window, on the next minute check, including after a restart.

A window can last up to 14 days. Upcoming or running windows can be edited or cancelled. A window that has ended cannot be changed, because its targets were already moved. Creating, editing, cancelling and applying a window is written to the audit log.

Limits: windows apply to the whole help desk, not to one team, and no Teams message is sent when one starts. The SLA column on a ticket still counts down during a window and jumps back once it ends.

## Articles from tickets

Open a solved ticket and use **Create article from ticket** in the Knowledge box. It makes a draft that agents and the portal cannot see until an admin publishes it.

- The title is the ticket subject, and the keywords come from the subject and category.
- The body has the problem, the last reply to the requester as the fix, and the latest three internal notes under a heading that tells you to remove names, addresses and anything private before publishing. A last line records which ticket it came from.
- One ticket makes one draft. If a draft exists, the box links to it instead of offering the button, and a second request returns the same draft.
- In the Knowledge base, each draft shows a **From ticket** link back to the ticket.

## Systems down detector

Admins list the systems to watch under **Systems** in the Service desk menu, using a web address or a host and port. The server checks each one every 60 seconds by default. After 2 failed checks in a row the system shows as down: a red bar appears on every agent screen, the wallboard and status board show it, and Teams gets one alert, then another when it recovers. Alerts are paused during a maintenance window. Only names appear on the wallboards, never addresses. Full steps are in the wiki page Systems Down Detector.

![Systems page](docs/wiki/images/systems-page.png)

## Wallboard

A full-screen, read-only summary for a wall display. Sign in as an agent, then open the Monitor icon in the top bar, go to Settings, Wallboard and choose Open wallboard in a new tab, or go to `https://your-host/#/wallboard`.

- Tiles show open, unassigned, critical or high, SLA breached, SLA at risk, opened today, resolved today and the oldest open ticket.
- "Needs attention" lists up to 10 tickets, with major incidents first, then breached SLAs, then critical, soon-to-breach, high and unassigned tickets.
- The page refreshes every 20 seconds. If the data stops updating it turns red and says "Out of date".
- Requester names, emails and phone numbers are never sent to the wallboard. Tickets with a CJIS flag show "Restricted ticket" instead of their subject. Add `?subjects=0` to the address, as in `#/wallboard?subjects=0`, to hide every subject on a screen that visitors can see.
- The display needs a signed-in agent session. Use a dedicated agent account with the Agent role for the screen, and sign out of it if the screen is moved. If the session expires, the page returns to the sign-in screen.

## Status board

A quieter wall display for the front of the office. Open `https://your-host/#/wallboard/status`, or choose **Status board** in the wallboard header. It shows only:

- Outage alerts: open outage notices (including internal-only ones) and major incidents, in red or amber, with the latest update and how long ago they started.
- Known issues: every known error from Problems, with its workaround.
- A bar while a maintenance window is running.
- A green "All clear" banner when there are no outages or major incidents.

It refreshes every 20 seconds and turns red with "Out of date" if the data stops. No ticket text, requester names, emails or phone numbers are sent. Tickets with a CJIS flag show "Restricted ticket". Add `?subjects=0` (as in `#/wallboard/status?subjects=0`) to hide notice text, subjects and workarounds and show titles only. Like the main wallboard, it needs a signed-in agent session.

![Status board](docs/wiki/images/status-board.png)

## Email replies to requesters

The help desk can email requesters from the same mailbox. Replies to those emails thread back into the ticket.

1. Ask your Microsoft 365 admin to add the **Application Mail.Send** role to the same Entra application, scoped to the help desk mailbox only, the same way as Mail.Read. With the older Graph permission model, add Mail.Send and limit it with an [Exchange application access policy](https://learn.microsoft.com/en-us/graph/auth-limit-mailbox-access) so the app cannot send as anyone else.
2. In `.env`, set `EMAIL_SEND_ENABLED=true` and `PUBLIC_URL=https://helpdesk.example.org` (the address staff use). Links in emails need `PUBLIC_URL`.
3. Restart the app (`docker compose up -d --force-recreate` or `sudo systemctl restart it-helpdesk`).
4. Open **Settings > Requester emails**. The status line should say **Ready**. Choose which events send an email: ticket opened, agent public reply, ticket resolved.
5. Test: submit a portal request with your own address, reply as an agent, then answer the email from your mailbox. Within a minute your answer appears on the ticket as a requester reply.

**How threading works:** every email subject starts with `[Ticket #N]`. A message with that tag from the ticket's requester is added to the ticket instead of opening a new one; quoted history below the reply is removed. A reply to a resolved ticket reopens it. A reply to a closed ticket, or from a different sender, opens a new ticket. Internal notes are never emailed. When tickets are merged, each requester still gets emails tagged with their own ticket number. Every send is logged in **Settings > Requester emails > Recent emails**.

## Attachments

- On a ticket, use **Files > Attach file**. Files are internal unless you tick **Share with requester** (before upload, or per file afterward).
- Requesters can add files after submitting and on their status page. Their files are always visible to them.
- Email attachments are saved automatically (up to 10 per message).
- Allowed types: images, PDF, Office documents, text, CSV, logs, ZIP/7z, EML/MSG and short audio or video clips. 15 MB per file, 50 files per ticket. Only admins can delete a file, which is logged.
- Files are stored in `DATA_DIR/attachments` (for Docker, `/opt/it-helpdesk/data/attachments`). The backup script now saves this folder too.

## Approvals by supervisors without a login

Purchase and permission requests can go to someone who has no help desk account, for example a department head.

1. In **Request permission** (or **Request purchase approval**), set **Approver** to **Someone else, by email** and enter their name and email.
2. With outbound email set up, they get a one-time link. Without it, the ticket shows the link once; copy it and send it in Teams or email.
3. The approver opens the link, sees the request, and picks **Approve** or **Decline** (a reason is required to decline). No sign-in is needed.
4. Links expire after 14 days and work once. **New approval link** on the ticket replaces an old or lost link; the old one stops working right away.

## Temporary access and removal

1. When requesting a permission, set **Remove access on** for temporary access (contractors, interns, coverage).
2. You can add or change the date later with **Set removal date** on the request.
3. On that date the help desk opens a removal ticket for the team, linked back to the original.
4. Whoever removes the access in the system clicks **Mark as removed** on the original request. The access register and ticket log are updated.

## Access register and offboarding

- **Assets and systems > Access register** lists every grant marked as granted, with person, system, level, who granted it and when it ends. Filter by Active, Removed or All.
- Each ticket's sidebar shows **Access on record** for the requester. For an offboarding ticket, search the departing person's name or email and use **Mark as removed** on each grant.

## Periodic access reviews

1. Open **Settings > Automation > Access reviews** and set how often (90 days is common) and which team gets the review tickets.
2. On schedule, one ticket opens per system listing everyone with access. The owner confirms each person or marks access removed.
3. Admins can start one any time from **Access register > Run access review now**.

## Snipe-IT license seats

If the access uses a paid license tracked in Snipe-IT (ArcGIS, Adobe, and so on):

1. Click **Mark as granted** and search for the license. The list shows free seats.
2. Pick it and confirm. A free seat is checked out to the person's Snipe-IT user, matched by the email in **Who needs it** (or the ticket requester's email). If there is no match or no free seat, nothing is marked granted and the message says why.
3. **Mark as removed** checks the seat back in. If Snipe-IT is unreachable, the access is still marked removed and the ticket says to check the seat in by hand.

The Snipe-IT API token needs permission to view and check out licenses.

## Asset alerts from Snipe-IT

**Settings > Automation > Asset alerts** opens tickets from Snipe-IT data once a day:

- Warranty ending within N days (one ticket per asset).
- End of life within N days (one ticket per asset).
- A weekly ticket listing assets whose audit is overdue.
- A weekly ticket listing equipment still checked out past its expected check-in date in Snipe-IT (turn on **Weekly overdue-return ticket**).
- Software licenses expiring within N days (one ticket per license and date). Set the days to 0 to turn it off.

Each alert opens only once per asset and date. Set a value to 0 to turn that check off. **Check assets now** runs it immediately.

## Technical services

**Assets and systems > Technical services** lists the systems IT runs (email, network, dispatch) with a criticality, hours, owner, support team, vendor with rep, phone, email and account number, recovery target, CJIS label, runbook notes and what each depends on. Administrators edit it; anyone who can view Assets can read it. Pick a service on a ticket, and pick the affected service when posting an outage notice: everything that depends on it shows as affected until the notice is resolved. Administrators can link Snipe-IT assets to a service with the asset search; the service then shows each asset's live Snipe-IT status, location and assignee, the Assets page lists the services an asset supports, and a ticket on a linked asset offers those services in one click. Status comes only from posted notices; the asset status shown is the Snipe-IT status, not monitoring. Domain names and website certificates can be tracked at the bottom of the page: end dates are read automatically (certificates from the server, domains from the public RDAP registration record) or typed in, with Teams alerts at 30, 14 and 7 days and on expiry. See the wiki page Technical services.

**Service desk > Documents** holds records with fields you define (network configurations, vendor records, servers, procedures), optionally tied to a technical service. Every change keeps the earlier version with a line by line comparison and a restore button; administrators get the same history on knowledge base articles (recorded from the first edit after installing). Do not store passwords in documents. See the wiki page Documents and version history.

![Documents with version history](docs/wiki/images/document-history.png)

**Knowledge base > Import from SharePoint** (administrators) reads Word, text, Markdown and HTML files from a SharePoint library through Microsoft Graph and creates draft articles, with a Re-import button per article. It needs an Entra app registration with the Sites.Read.All or Sites.Selected application permission and admin consent. Text only (no images or table formatting), 10 MB and 20,000 character limits, read-only, and tested only against a stand-in for Graph. See the wiki page SharePoint import.

## My tickets and the service catalog

**My tickets** (`/#/my`) lets requesters see every request they sent, with status, who is handling it, and a "Waiting for your reply" flag. They can reply, rate the result and add files from the same page. There are two ways to sign in, and neither needs an agent account:

- **Email link.** The requester enters their work email and gets a one-time link that expires in 15 minutes. The link is only sent to addresses that already have tickets, and the page gives the same answer either way. This needs `EMAIL_SEND_ENABLED=true`, the Mail.Send permission and `PUBLIC_URL` (see the email section).
- **Microsoft sign-in**, when Entra is configured.

Once signed in, the request form is pre-filled with the name, phone, department and shift from the last ticket.

### Requiring sign-in to send a request

Turn on **Require sign-in** in Settings, General, under Request portal. Staff then sign in (Microsoft, or an emailed one-time link) before the request form appears.

- Their name, email, phone, department and shift are filled in from their last ticket. The email comes from the sign-in itself and cannot be typed over, so nobody can send a request as someone else.
- Emailed links go to people who already have tickets, agents, and any address on the domains you list in **Email domains allowed to sign in**. Microsoft sign-in needs no list.
- **Message for people who cannot sign in** appears under the sign-in options, for example the help desk phone number.
- The setting will not turn on unless Microsoft sign-in, or email sending plus the Public URL, is set up. Email intake, Teams commands and the API are not affected. Status links in emails still work without signing in.
- Device lookup on the form uses only the signed-in person's own devices.

### Registration

Turn on **Require registration** in Settings, General, to let new people sign themselves up. They enter their name and email, open the confirmation link sent to that address within 15 minutes, and are signed in. There is no password; later they sign in with an emailed link. It needs the same setup as **Require sign-in**.

- **Approve new people** holds each new person until an admin approves them. Admins get an email when somebody is waiting.
- **Admin > Registered people** lists everyone who registered. Approve, block or remove them there, or move them to another client when clients are kept separate. Blocking signs a person out and stops new requests from the portal. Status links of requests they already have keep working.
- The form gives the same answer whether or not an address is already registered.
- People who sent requests before you turned it on register once too. Their earlier requests are kept.
- Tickets that arrive by email, from staff or through the API are not affected.

**Admin > Service catalog** (formerly Ticket templates) defines the services shown as cards on the portal, such as "Printer or copier problem". Services can be grouped, show a typical time, cost note and what is included, be found by search words, and start a workflow on their own when requested. Each template has up to 12 short questions (short answer, long answer, pick one, yes or no, date) and sets the type, priority, category and team, so the requester never picks those. Six starter templates are included. Agents can start from the same templates on the New ticket page. Requesters can also attach up to 5 files (15 MB each) when they submit.

## Satisfaction follow-ups

The resolved email gives the requester two links: one to reopen the request and one to confirm it is fixed. Both open the status page with the action ready, and the requester confirms with one click, so mail scanners that open links cannot trigger anything. Every resolved request also shows a **Reopen this request** button, with an optional note. Resolved tickets reopen at any time and closed tickets for 14 days; after that the page asks for a new request. Reopening clears the rating so the next fix can be rated again.

Teams gets a card when a requester rates a ticket **Not good** (with their comment) or reopens one. Turn this off in **Settings > Teams** with "A requester rates a ticket Not good or reopens it".

## Recurring tickets

**Admin > Recurring tickets** creates tickets on a schedule: daily, weekdays, weekly, monthly, every 3 months or yearly. Set the subject, a checklist in the details, category, team, assignee and priority. Tickets open just after midnight on the run date (server time zone, set with `TZ` in `.env`). **Run now** opens one immediately without changing the schedule. Ideas: monthly backup restore test, quarterly radio programming check, yearly CJIS security awareness reminders.

## Major incidents

When many people report the same outage:

1. Open the first ticket and choose **Declare major incident**. Write a short, plain public message, such as "Email is down for all staff. We are working on it."
2. The message appears as a **Known issue** banner on the request portal, and Teams gets an alert. Staff can click **This affects me too**, which links their request to the incident.
3. Agents can link other tickets from the ticket page (**Link to an open major incident**). The queue shows **Major incident** and **Linked to #N** badges.
4. When it is fixed, click **Resolve all** and write the update. That reply goes to every linked requester and resolves every linked ticket in one step. Teams gets a resolved alert.

## Weekly report

**Settings > Automation > Weekly report** sends a 7-day summary (new, resolved, SLA met, satisfaction, busiest teams and categories, assets with the most tickets) by email, to the main Teams channel, or both, on the day and hour you choose. Save, then use **Send now** to test.

## Agent sign-in security

Settings are in **Settings > Security**.

1. **Two-step sign-in (MFA):** each agent opens **Account > Set up two-step sign-in**, scans the QR code with Microsoft Authenticator or another authenticator app, and enters a code. Set it up for your own account first; the app will not let you require it until you have. Then turn on **Require two-step sign-in**. Agents without it are sent to the setup screen on their next request. Microsoft (Entra) sign-in is exempt because Entra ID applies your tenant's MFA and Conditional Access.
2. **Lost phone:** an admin opens **Admin > Agents** and clicks **Reset** in the Two-step column. The agent is signed out and sets it up again.
3. **Password sign-in:** once Entra sign-in works, set **Password sign-in** to **Admins only**. Keep one local emergency admin with a long unique password and MFA, stored in your password vault, for when Entra ID is unavailable.
4. **Sign out after inactivity:** 30 minutes or less is recommended for CJIS environments. 0 turns it off.
5. **Audit log:** **Admin > Audit log** records sign-ins (including failures), setting changes, approvals, access grants and removals, merges, file deletions and MFA changes. Download it as CSV for audits.

## Multi-team workflows (onboarding, offboarding)

A workflow is a checklist of steps, each owned by a support team, attached to one ticket. Two templates are created on first start: Employee onboarding (7 steps) and Employee offboarding (6 steps). Edit them to match your process.

### Build or edit a template (admin)

1. Go to Work and planning, then Workflows. Select New workflow, or Edit on an existing one.
2. Enter a name and a description. The description is shown to staff on the request portal, so list what they should include (employee name, start date, supervisor).
3. Set the toggles:
   - Available to start: turn off to retire a template without deleting it.
   - Offer on the request portal: shows it under Request type when staff pick "I need something".
   - Resolve ticket when finished: resolves the ticket after the last step is done.
4. Add steps. For each step choose a Stage, a Step title, a Team and optional instructions.
   - Steps in the same stage run at the same time.
   - The next stage opens only when every step in the current stage is done or skipped.
5. Use the arrows to reorder and the trash icon to remove a step. Select Save workflow.

Deleting a template does not remove the history on tickets that already used it.

### Start a workflow

Any of these work. A ticket can have only one running workflow at a time.

- New ticket form: pick it in the Workflow field.
- An existing ticket: use Start workflow in the Workflow panel.
- Request portal: staff choose "I need something", then the Request type.
- REST API: add `"workflowId": <id>` to the ticket create call. `GET /api/workflows` lists the IDs.

### Work the steps

1. Open Work and planning, then Team tasks. It lists the ready steps for every team you belong to; the sidebar count shows how many.
2. Open the ticket. In the Workflow panel each ready step has:
   - Mark done, with an optional note (for example the new username).
   - Skip, which requires a reason (for example "Role does not use GIS").
   - Take it, to claim the step. Only admins can assign a step to someone else.
3. Reopen puts a finished step back to ready and holds later stages again until it is done.
4. An admin or the ticket assignee can Cancel workflow. Finished steps keep their history.

Every change is logged as a system comment on the ticket.

### Teams alerts for workflow steps

When a stage opens, each team with a step in it gets its own Teams card. The card shows the workflow name, the stage (for example "Stage 2 of 3"), the ticket, the requester, the priority, and each ready step with its instructions and assignee. It also has an Open ticket button when Public URL is set under Settings, General.

By default the cards post to the main help desk channel. To send a team's cards to its own channel instead:

1. In Microsoft Teams, open the team's channel and select More options (...), then Workflows.
2. Choose the template "Post to a channel when a webhook request is received". Name it, for example "Help desk GIS alerts", and confirm the team and channel.
3. Copy the URL Teams shows at the end.
4. In the help desk, go to Settings, Support teams. On the team's row, select Use a team channel, paste the URL, and select Save. Save changes first if you just added the team.
5. Select Test. A test card should appear in that channel within a few seconds.

Notes:

- The URL works like a password. After you save it, only its host name is shown, and it is never sent to the browser.
- Use main channel switches a team back to the main help desk channel.
- Removing a team also removes its saved channel.
- The switch "A workflow step is ready for a team" under Settings, Microsoft Teams turns all workflow alerts on or off, including team channels.
- Team channels work even when no main channel is set. In that case, steps for teams without a channel get no card.

## Merging duplicate tickets

When two or more tickets describe the same problem (for example, three people email about the same copier), merge them into one main ticket so the work and the replies happen in one place. A merge cannot be undone, so check the ticket numbers before you confirm.

### Merge from a ticket

1. Open the duplicate ticket (the one you do not want to keep).
2. Click **Merge** in the header.
3. Pick the main ticket. Other open tickets from the same requester are listed first; type a ticket number, subject or requester name to search for others. Closed and already merged tickets are not offered as the main ticket.
4. Optional: add a note such as "Same copier jam reported twice". It is saved on both tickets.
5. Read the summary and click **Merge into #N**. You land on the main ticket.

### Merge from the queue

1. Tick the checkbox next to two or more tickets.
2. Click **Merge** in the bar that appears.
3. The oldest open ticket is chosen as the main ticket. Pick a different one if needed.
4. Click **Merge into #N**.

### What happens

- **Moves to the main ticket:** public replies, internal notes, logged minutes, purchase and permission approvals, Snipe-IT supply checkouts and finished workflows. Each moved message shows a **From #N** badge, and the duplicate's original request is added at its original time.
- **Stays on the duplicate:** its activity log. The duplicate is closed, shows a banner linking to the main ticket and becomes read-only. Status changes, replies, workflows and approvals on it are blocked (HTTP 409 from the API), and bulk edits skip it.
- **Logged on both tickets:** a system entry recording who merged what and what moved.
- **Snipe-IT:** if the duplicate had an asset, a note "Help desk ticket #N was merged into #M" is written to the asset (when Snipe-IT notes are turned on).
- **Merging the main ticket later:** tickets already merged into it are repointed to the new main ticket, so links never chain.
- **Reports:** merged duplicates are left out of created, SLA and breakdown counts. The report includes a separate count of merges.

### Before you merge

- A ticket with a **running workflow** can't be merged. Finish or cancel the workflow first.
- A ticket with a Snipe-IT checkout still showing **Verify in Snipe-IT** can't be merged. Reconcile it first.

### What requesters see

Each requester keeps their own status link. The page shows their own subject and description, a note that the request was combined with request #M, and the status and technician of the main ticket. Replies they send from that page are added to the main ticket and reopen it if it was Pending or Resolved.

When different people's tickets are merged, nobody sees another requester's messages:

- Requesters see everything from their own tickets (matched by email address).
- From other people's tickets they only see technician replies posted after both tickets were combined. They never see the other requester's messages or replies written to them before the merge.
- Internal notes are never shown, as always.

The satisfaction survey is only offered on the main ticket.

## Automation, projects and governance

These tools are in the left menu under Service desk, Work and planning, Assets and systems, and Money and vendors.

### Automation rules, on call and SLA escalation (Automation)
- Rules sort and route tickets. Each rule has conditions (subject contains, department is, and so on) and actions (set priority, send to a team, assign, post to Teams, email, add a note). Rules run in order, and each sees the earlier changes. Use the arrows to reorder. Each rule shows how many tickets it matched.
- On call: add primary and backup shifts per team. An urgent ticket (priorities you choose, optionally only after hours) pages the primary in Teams and by push alert, assigns it, and pages the backup if nobody responds in the minutes you set.
- Escalation: supervisors get a Teams warning when a ticket has used the chosen percent of its SLA, and a daily overdue summary.

### Projects, changes, problems and contracts
- Projects: on a ticket choose Convert to project. The details carry over, the ticket closes with a message to the requester, and the requester follows progress and public updates from their status link. A workflow template can supply the first tasks.
- Changes: a planned work window with a risk level and rollback plan. Overlapping windows are flagged. An admin approves, and medium or high risk changes cannot be approved by the person who requested them.
- Problems: link repeat tickets to one record with a root cause and workaround, then resolve all linked tickets at once.
- Contracts: warranties, licenses and support agreements with a renewal date. Teams is alerted when the notice date arrives.

### Knowledge, assets and mailboxes
- Knowledge base shows how often each article was suggested, helpful votes, a Needs work flag after three unhelpful votes, and a 180 day review reminder. On a ticket, Create article from ticket drafts an article for an admin to publish.
- The embed script at `/widget.js` adds a help search box to any web page: `<script src="https://help.example.org/widget.js" defer></script>`.
- On a ticket with a Snipe-IT asset you can check it out to the requester, check it in, send it for repair or retire it. The change is written to Snipe-IT with the ticket number.
- Extra mailboxes: set `EMAIL_EXTRA_MAILBOXES="gis@example.org:GIS,fleet@example.org:Fleet"`. They use the same app credentials and route to the team named after the colon.

### Costs, exports, retention, backup and phone alerts
- Settings, Costs, retention and backup: set an hourly labor rate, a retention period (0 keeps everything, otherwise at least 30 days), and see legal holds. Retention only deletes resolved or closed tickets, skips tickets on hold or in open projects, requires a confirmation, and also runs nightly at 2 am.
- On a ticket you can add parts and other costs, and an admin can place a legal hold.
- Reports has date ranges, an SLA summary, a cost by department table, CSV downloads, and scheduled weekly or monthly report emails (a summary and a link; email sending must be on).
- Backup downloads a tar.gz of the database and attachments. It contains your settings and secrets, so store it privately. Restore validates the file and stages it. It is applied the next time the service restarts, and the old data is kept in a before-restore folder.
- Install the app from the browser (Install app, or Add to Home Screen on iPhone). Under Account, turn on alerts for assignments, on-call pages and approval requests. Push alerts require HTTPS. Once alerts are on for a device, a list under it lets each person choose which ones to get: ticket assigned to me, on-call pages, approvals waiting on me, on-call handoff notes, requester replied (on tickets assigned to you), SLA warnings and breaches (on tickets assigned to you), and new unassigned tickets (off by default because it can be busy). The choices belong to the person and apply to all of their devices.
- Teams cards for approval requests have buttons that open the ticket. Teams webhooks cannot send a click back, so you still sign in to decide.

## Gantt and budgets

- Project tasks have start and end dates, percent done and a "starts after" dependency. Moving a task pushes unfinished dependents later and posts a private schedule update with a Teams card. Drag bars to move or resize, or use the arrow keys.
- The Projects page has a Timeline tab across all projects, visible to technicians and admins. Requesters see a read-only bar on their own project.
- Budgets (menu: Budgets) are planned per department and category for a fiscal year. The year starts July 1 by default and can be changed by an admin. Spent is ticket costs plus labor at the configured hourly rate. Committed is approved purchases.
- Each purchase approval has a budget category (hardware, software, services or other), so it counts against the right line. The warning on an approval checks the category line as well as the department total.
- When staff record the real cost on the ticket in the same category, the approved amount is released and only the real cost counts, so nothing is counted twice. An approval for $300 with $100 recorded so far shows $200 committed and $100 spent.
- An over-budget purchase shows a warning on the approval and never blocks it. At 80 percent and again over 100 percent, Teams gets a card and an email goes out. Admins set the addresses on the Budgets page. Left blank, it goes to every active admin, plus the owner for a project budget. Email needs Microsoft 365 mail sending to be set up.
- Baselines: open a project, Timeline tab, and choose **Save baseline** to keep a copy of today's plan. Each task then shows a thin dark bar under it for its planned dates, and a line says how many tasks are behind plan, the worst slip in days, whether the target date moved, and how many tasks were added or removed since. **Reset baseline to now** replaces it with the current plan, and **Remove baseline** deletes it. Each project has one baseline. Saving, resetting and removing are written to the audit log and posted as internal project updates, never shown to the requester. Tasks without dates are not saved, and the project Timeline across all projects does not show baselines.
- Limits: finish-to-start dependencies only, no critical path or resource leveling. Netting is per ticket and category, so a cost recorded under a different category than the approval does not release it. Purchases approved before this version count as "other". Forecast is a simple run rate shown after 14 days.

## Vendor quotes

On any ticket, technicians can add vendor quotes under Approvals and supplies. A quote needs only a vendor and an amount. A quote file, quote number, valid-until date and note are optional. The cheapest quote is marked Lowest once there are two or more, and a quote past its valid-until date is marked Expired.

- A purchase approval can be based on a quote. Choosing one fills in the estimate and records the vendor. The approver sees amber notes if the quote is expired, a cheaper quote exists on the ticket, or the estimate is higher than the quote. The notes never block a decision.
- A quote that an approval is based on cannot be removed. Other quotes can be deleted.
- Quotes and quote files are for technicians only. Requesters and the portal never see them. People who approve by email link see the vendor, the quote number and whether it is the lowest quote, but never other vendors' prices.
- Merging tickets moves quotes to the kept ticket.
- The Vendors page groups quotes and contracts by vendor name (case does not matter) and shows quotes, purchases won, approved total, times lowest, contracts and last quote. Expand a row for the history, or download a CSV.

Limits: quotes cannot be edited (delete and add again), there are no alerts before a quote expires, and vendors are matched by name only.

## Public safety extras

### Phone paging for after-hours critical tickets
The on-call rules under Automation already page the person on call for urgent tickets, after hours by default, and escalate to the backup if nobody answers. Phone paging adds a short message to the person's phone for each of those pages, including escalations.

1. Open Public safety in the menu.
2. For each person on call, enter a text address, which is an email address your carrier turns into a text (for example 9105550100@vtext.com), and optionally a phone number. People can edit their own details. Admins can edit everyone and send a test page.
3. Optional: set a webhook address (and token) for your own text or voice relay. Each page is sent as a JSON POST with title, message, text, priority, ticketId, link and the person's name, email and phone. A token is sent as a Bearer header.
4. Check Recent pages on the same screen to see whether each page was sent or failed.

Text addresses need outbound email set up. Carrier text gateways differ and some carriers have retired them, so run a test page and use the webhook with a relay of your choice if the gateway is unreliable. Phone paging has only been tested against mock servers here.

### CJIS flag and report
Technicians can tick Touches a CJIS system on a ticket and optionally pick the system. It is off by default, so ordinary tickets need no extra field. The Public safety page lists marked tickets for a date range, with who marked them, who worked on them, status and dates, and downloads a CSV. Marking, unmarking and every report download are written to the audit log. Merging tickets keeps the mark.

This is a record to help your own CJIS audit preparation. It does not control access to CJIS systems and is not a compliance certification.

## Connect Snipe-IT

For consumables, grant the service account permission to view users, view consumables and check out consumables. Test with a designated test item and recipient first. The ordinary asset-note setting does not control consumable checkout notes.

1. Sign in to Snipe-IT as a user who can view assets and users (a dedicated "helpdesk" service account is best).
2. Click your name (top right) then **Manage API Keys**, then **Create New Token**. Name it `Ctrl-Alt-Help Desk` and copy the token. It is shown only once.
3. In the help desk, open **Settings > Snipe-IT**:
   - **Snipe-IT URL**: the base address, for example `https://snipeit.example.org` (no `/api/v1`).
   - **API token**: paste the token.
   - **Write ticket notes to Snipe-IT**: turn on if you run Snipe-IT 8.3 or newer and want "Ticket #42 opened / resolved" notes in each asset's history. The service account then also needs permission to edit assets.
4. Click **Save changes**, then **Test connection**. You should see the total asset count.

What you get: the New Ticket form looks up people in Snipe-IT and suggests the devices checked out to them, the portal offers a requester their own devices, each ticket shows a live asset panel with a link back to Snipe-IT, and **Assets** shows every ticket a device has ever had. Reports list the devices with the most tickets.

### Issue supplies from a ticket

1. Open the ticket and choose **Approvals and supplies > Issue consumables**. Check the displayed recipient email. It must match exactly one Snipe-IT user.
2. Search for the item, select the correct location and enter the quantity, for example two AA batteries. **Confirm issue** records one checkout to that user, reducing available inventory by two without editing the original purchased quantity.
3. On the ticket, check the issue history for quantity, recipient, agent and time. In the consumable's Snipe-IT activity history, look for `Help Desk ticket #42 | issue <reference>`. Existing item notes are not overwritten. The integration uses the [Snipe-IT checkout endpoint](https://snipe-it.readme.io/reference/consumablesidcheckout) and its [checkout note field](https://github.com/grokability/snipe-it/blob/master/app/Http/Controllers/Api/ConsumablesController.php).
4. If a response is lost, do not repeat the checkout. An admin should verify the reference in Snipe-IT and use **Reconcile checkout** to record the observed result. A still-pending attempt must be at least two minutes old. Leave it unresolved if the result is uncertain. The help desk blocks a second attempt for that ticket and item until reconciled.

After a successful issue, the help desk also adds a line such as `Help Desk ticket #42: 2 issued to Alicia Grant on 2026-12-05` to the consumable's own Notes field in Snipe-IT (once per ticket, never replacing existing notes). If that step fails, the item is still issued and the agent sees a warning to add the note by hand. The service account needs permission to edit consumables for this.

If the consumable has a purchase cost in Snipe-IT, the issue also adds a cost to the ticket (quantity times unit cost, category hardware, note starting `Supplies:`). It counts in Reports > Costs by department under Parts and other, and in the budget numbers. Items with no purchase cost in Snipe-IT add no cost, so fill that field in. A cost is removed again if an admin later marks the issue Not issued. Merged tickets carry their costs to the main ticket.

### Request approval for a purchase

1. Open **Approvals and supplies > Request purchase approval**. Enter the purchase, estimated total in USD and another active help desk agent as reviewer.
2. The reviewer signs in and opens **Money and vendors > Approvals**, selects the ticket and chooses **Review purchase**. They approve or decline and can include a reason.
3. The ticket retains the request and decision. Approval is internal only: it does not order anything, change inventory, send an external notification, or close the ticket. Issue existing stock separately.

### Request approval for a permission

Use this when someone needs access to a system, for example Editor rights in ArcGIS Online, a role in the records system, or a shared drive.

1. Open the ticket and choose **Approvals and supplies > Request permission**.
2. Fill in four fields:
   - **System**: the application or resource. Systems used before are suggested as you type.
   - **Permission level**: for example Read only, Standard user, Editor, Supervisor or Administrator (suggested), or type your own.
   - **Who needs it**: filled in with the ticket requester. Change it if the access is for someone else, such as a new hire.
   - **Remove access on** (optional): for temporary access. See **Temporary access and removal**.
   - **Approver**: another active help desk agent, or **Someone else, by email** for a supervisor without a login. You can't approve your own request.
3. Click **Send for approval**. The request shows on the ticket as **Pending**, and the approver sees it in **Money and vendors > Approvals**.
4. The approver opens the ticket, chooses **Review permission**, and approves or declines with an optional note.
5. Approval does not change anything in the other system. Whoever sets up the access does it there, then clicks **Mark as granted** on the ticket. The status changes to **Granted** with their name and the time.
6. Every step (requested, approved or declined, granted) is written to the ticket's activity log, so the ticket serves as the audit record of who asked, who approved and who granted the access.

## Connect Microsoft Teams

### Channel alerts (ticket created, assigned, resolved, SLA warnings)

Microsoft retired the old Office 365 "Incoming Webhook" connectors, so this uses a Workflows webhook instead.

1. In Teams, go to the channel that should receive alerts (for example **IT > Help Desk**).
2. Click the **...** next to the channel name, then **Workflows**.
3. Choose the template **Send webhook alerts to a channel**. Name it `Ctrl-Alt-Help Desk`, confirm the team and channel, and click **Add workflow**.
4. Copy the URL it shows and click **Done**.
5. In the help desk, open **Settings > Microsoft Teams**, paste it into **Channel alerts**, pick which events post a card, and click **Save changes**.
6. Click **Send test card** and check the channel.

Cards include an **Open ticket** button, which uses `PUBLIC_URL`, so set that first. The test card shows a placeholder ticket #0, so use the button on a real ticket card to check the link.

### Create and check tickets from a channel (`@HelpDesk`)

1. Make sure the help desk is reachable over HTTPS from the internet (see HTTPS above).
2. In Teams, click **...** next to the team name, then **Manage team > Apps**.
3. Click **Create an outgoing webhook** (bottom right).
4. Name: `HelpDesk` (this is what people will @mention). Callback URL: copy it from **Settings > Microsoft Teams** in the help desk, it looks like `https://helpdesk.example.org/api/teams/outgoing`. Add a short description and click **Create**.
5. Teams shows a **security token**. Copy it right away and paste it into the token box under **Create tickets from Teams** in the help desk settings, then **Save changes**.
6. In any standard (not private) channel of that team, try:
   - `@HelpDesk printer on 2nd floor is jammed` opens an incident. Words like urgent, down, outage, or emergency make it High priority.
   - `@HelpDesk request access to the shared Fire drive` opens a service request.
   - `@HelpDesk status 42` shows the status of ticket 42.
   - `@HelpDesk help` lists the commands.

Every request from Teams is checked against the HMAC signature, so nobody can forge messages without the token. Outgoing webhooks only work in standard channels, and Teams requires an answer within 5 seconds.

**If you use Cloudflare in front of the help desk:** a bot challenge can stop Teams from reaching `/api/teams/outgoing`, because Teams cannot answer it. Look under **Security > Analytics > Events** to see which feature blocked the request. A custom rule with the Skip action can exempt that path from some features, but it cannot skip Bot Fight Mode, which has to be turned off for the domain. To check, send an unsigned POST to the address: a `401` reply saying the signature check failed means requests are reaching the help desk.

**Tested against a real Teams channel (December 2026):** the test card, a new ticket card, opening a ticket from the channel with the reply in the thread, and the systems down and back up cards. Not yet tested live: the `status`, `request`, `kb` and `help` commands, and the assigned, resolved, SLA (service level agreement) warning and workflow cards.

## Request portal for staff

Share `https://helpdesk.example.org/#/submit` on the intranet, as a desktop shortcut, or in Teams. The form asks for incident or request, name, email, subject and optional details. Phone number, department and work shift are grouped in an optional section. Snipe-IT can suggest assigned devices and the knowledge base suggests public articles by subject. After submitting, requesters get a private status link for updates, replies and ratings. Turn the portal off in **Settings > General** if you only want agents logging tickets.

## Power Automate, scripts, and monitoring

1. **Settings > API > Generate key**. Copy it; it is shown once.
2. Send requests with the header `X-API-Key: <key>`.

```bash
curl -X POST https://helpdesk.example.org/api/v1/tickets \
  -H "X-API-Key: hd_xxxxx" -H "Content-Type: application/json" \
  -d '{"subject":"UPS on battery in Server Room","requesterEmail":"monitor@example.org",
       "priority":"high","category":"Network","assetTag":"AST-00123"}'
```
Other endpoints: `GET /api/v1/tickets/:id` and `POST /api/v1/tickets/:id/comments` with `{"body":"...","internal":true}`.

In Power Automate, use the **HTTP** action with the same URL, header, and JSON body, for example to turn a shared mailbox email into a ticket.

## Day-to-day tips

- **Pending** pauses the SLA clock while you wait on the requester. A requester reply moves the ticket back to Open automatically.
- **Send and resolve** sends the reply and resolves in one click. The requester sees a satisfaction survey on their status page.
- Internal notes (yellow) are never shown to requesters.
- Duplicate reports? Merge them into one ticket instead of closing them by hand, so every requester still gets the updates.
- Canned responses support `{{requester.first_name}}`, `{{requester.name}}`, `{{ticket.id}}`, `{{ticket.subject}}`, `{{agent.name}}`, and `{{asset.tag}}`.
- Critical tickets always run their SLA around the clock. Other priorities follow business hours if turned on.
- **Holidays:** under Settings, SLA, Business hours, add days when the clock stops like a weekend. The Add federal holidays buttons fill in the United States federal list for this year or next (Saturday holidays move to Friday, Sunday to Monday). Edit the list to match the Town, such as the day after Thanksgiving, then select Save changes. Due dates already set on open tickets are not recalculated. On-call paging treats a holiday as after hours.

## Backups

The whole system is one SQLite file. Back it up nightly:
```bash
sudo apt install -y sqlite3
sudo crontab -e
# add (Docker install path shown):
15 2 * * * DATA_DIR=/opt/it-helpdesk/data /opt/it-helpdesk/deploy/backup.sh
```
The script also saves `attachments-*.tar.gz` with ticket files. To restore: stop the app, replace `helpdesk.db` with an unzipped backup, extract the matching attachments archive into `DATA_DIR`, delete any `helpdesk.db-wal` and `helpdesk.db-shm` files, and start it again.

## Environment variables

See `.env.example`. Settings changed in the web UI are stored in the database and take priority over `.env` values. `SEED_DEMO=true` loads sample agents and tickets for a trial run.

## Development

```bash
npm install
SEED_DEMO=true ADMIN_PASSWORD=ChangeMe12345 npm run dev   # http://localhost:5000
node dev/mock-snipeit.mjs   # optional fake Snipe-IT on :8090 (token: mock-token)
```


## License

MIT. See the `LICENSE` file. The sample people, departments, hostnames and phone numbers in the demo data and examples are fictional.
