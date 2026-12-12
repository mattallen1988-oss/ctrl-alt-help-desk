# Portainer stack

The file `docker-compose.portainer.yml` in the repository root runs the whole help desk from Portainer. It starts three containers: the help desk, Caddy (automatic HTTPS) and a nightly backup job. It needs no `.env` file and no folder mounts. All settings come from the stack's environment variables.

## Before you start

- A Linux host with Docker and Portainer running.
- A DNS name that points at the host (for example `helpdesk.example.gov`). Ports 80 and 443 must reach the host so Caddy can get a certificate. For an internal name, see the note at the end.
- The repository address: `https://github.com/mattallen1988-oss/ctrl-alt-help-desk`. If you use a private copy, create a personal access token with read access to it.

## Deploy from the repository

1. In Portainer, open the environment, then choose Stacks, then Add stack.
2. Name the stack `helpdesk`.
3. Choose Repository as the build method.
4. Repository URL: the address above. For a private repository, turn on Authentication and enter your username and token.
5. Repository reference: `refs/heads/main`.
6. Compose path: `docker-compose.portainer.yml`.
7. Under Environment variables, add these three (required):
   - `HELPDESK_HOST` : your DNS name, for example `helpdesk.example.gov`
   - `ADMIN_EMAIL` : the first administrator's email address
   - `ADMIN_PASSWORD` : 10 or more characters
8. Optional variables: `TZ`, `APP_NAME`, `PUBLIC_URL`, `SNIPEIT_URL`, `SNIPEIT_API_TOKEN`, `TEAMS_WEBHOOK_URL`, `BACKUP_HOUR`, `KEEP_DAYS`, `BACKUP_PATH`. Everything else can be set later under Settings in the app.
9. Choose Deploy the stack. The first build can take 15 minutes or more on a small server.
10. When the containers show healthy, open `https://` plus your host name and sign in with the administrator email and password.

## Deploy by pasting the file

Choose Web editor instead of Repository, paste the contents of `docker-compose.portainer.yml`, and add the same environment variables. The file builds the image from the repository, so the Repository method is the simpler route.

## Update

1. Take a backup first (see [Backups and Restore Test](Backups-and-Restore-Test)).
2. Open the stack in Portainer, choose Pull and redeploy, and turn on Re-pull image and redeploy.
3. Wait for the help desk container to show healthy.

Data lives in Docker volumes, so an update keeps it. Backups go to `/opt/it-helpdesk/backups` on the host unless you set `BACKUP_PATH`. That folder is on the same disk, so copy it elsewhere.

## Common problems

- "env file .env not found": a compose file that needs `.env` was used. Use `docker-compose.portainer.yml`.
- "Set HELPDESK_HOST" or "Set ADMIN_PASSWORD" error: the variable is missing from the stack's environment variables.
- No certificate: check that DNS points at the host and ports 80 and 443 are open.
- Internal name: add `"--internal-certs"` to the Caddy command in the file, and have staff computers trust the Caddy root certificate.

## Limits

The Portainer stack has not been run end to end in Portainer itself. The same containers have run from `docker-compose.https.yml`. Test a restore on a spare machine before relying on the backups.
