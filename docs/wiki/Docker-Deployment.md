# Docker Deployment

The full stack runs three containers: the help desk, Caddy (automatic HTTPS) and a nightly backup job.

## Install

You need a Linux server with Docker, ports 80 and 443 open, and a DNS name pointing at it.

Public name with an automatic certificate:

```bash
cd /opt/it-helpdesk
sudo ./deploy/install.sh helpdesk.example.gov
```

Internal name with your own certificate:

```bash
mkdir -p certs
cp /path/to/your.crt certs/helpdesk.crt
cp /path/to/your.key certs/helpdesk.key
sudo ./deploy/install.sh helpdesk.corp.local --internal
```

The script installs Docker if needed, writes `.env`, creates a random admin password if you kept the default, starts everything and prints the sign-in details. Running it again is safe.

## Check, update and back up

```bash
./deploy/check.sh
./deploy/update.sh
docker compose -f docker-compose.https.yml exec -T backup sh /backup-loop.sh now
```

`check.sh` reports container health, whether the HTTPS address answers, days left on the certificate, the age of the newest backup and disk space. It prints OK or FIX for each line.

`update.sh` takes a backup first, rebuilds from the folder and waits until the app is healthy. If you installed from git, run `git pull` first.

## Backups

Backups are written to `./backups` every night at `BACKUP_HOUR` (default 2) and kept `KEEP_DAYS` days (default 30). Each run saves the database and the attachments. Copy the folder to another machine, and protect it because it contains stored credentials.

## Restore

```bash
docker compose -f docker-compose.https.yml stop helpdesk
gunzip -c backups/helpdesk-YYYYMMDD-HHMMSS.db.gz > data/helpdesk.db
rm -f data/helpdesk.db-wal data/helpdesk.db-shm
tar -xzf backups/attachments-YYYYMMDD-HHMMSS.tar.gz -C data
sudo chown -R 1000:1000 data
docker compose -f docker-compose.https.yml start helpdesk
```

## Using Caddy's own private certificate

In `deploy/Caddyfile.docker.internal`, replace the `tls /certs/...` line with `tls internal`. Then export the root certificate and install it on staff computers:

```bash
docker compose -f docker-compose.https.yml exec caddy cat /data/caddy/pki/authorities/local/root.crt > caddy-root.crt
```

## Portainer

For step-by-step instructions see [Portainer stack](Portainer-Stack). If you manage the server with Portainer, use `docker-compose.portainer.yml`. It does not rely on a `.env` file next to the stack. Set the values in the stack's Environment variables section instead. HTTPS is handled by Caddy with automatic certificates, so set `HELPDESK_HOST` to your hostname.

## Limits

- Verified: the help desk and Caddy containers have run on Ubuntu 24.04 with Docker 29 and Compose v5, with an automatic Let's Encrypt certificate, the health check, in-place updates, and encrypted off-server backups with a restore test.
- Not yet run end to end: the nightly `backup` container in the compose file, the Portainer stack, and the internal-certificate option. Test a restore on a spare machine before relying on any backup.
- Updating: `git pull`, then `./deploy/update.sh`. Take a backup first. A rebuild can take 15 minutes or more on a small server, and the old version keeps running while the new one builds.
- Teams commands that create tickets need the server reachable from Microsoft's cloud over HTTPS. Alerts out to Teams work from an internal server.
- Backups stay on the same disk until you copy them elsewhere. See [Backups and Restore Test](Backups-and-Restore-Test) for encrypted off-server copies.
