#!/usr/bin/env bash
# One-step install on Ubuntu or Debian: Docker, .env, HTTPS, nightly backups.
# Usage:  sudo ./deploy/install.sh helpdesk.example.gov            (public name, automatic certificate)
#         sudo ./deploy/install.sh helpdesk.town.local --internal  (your own certificate in ./certs)
# Safe to run again: an existing .env is kept and only missing settings are added.
set -euo pipefail
HOST="${1:-}"; MODE="${2:-}"
[ -n "$HOST" ] || { echo "Usage: $0 HOSTNAME [--internal]"; exit 1; }
cd "$(dirname "$0")/.."
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
docker compose version >/dev/null || { echo "Docker Compose v2 is required"; exit 1; }
[ -f .env ] || cp .env.example .env
setv() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
setv HELPDESK_HOST "$HOST"
setv PUBLIC_URL "https://$HOST"
if [ "$MODE" = "--internal" ]; then
  setv CADDYFILE ./deploy/Caddyfile.docker.internal
  [ -f certs/helpdesk.crt ] && [ -f certs/helpdesk.key ] || { mkdir -p certs; echo "Copy your certificate to certs/helpdesk.crt and key to certs/helpdesk.key, then run this script again."; exit 1; }
else
  setv CADDYFILE ./deploy/Caddyfile.docker
fi
GENERATED=""
if grep -q "^ADMIN_PASSWORD=change-me" .env; then GENERATED="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"; setv ADMIN_PASSWORD "$GENERATED"; fi
mkdir -p data backups certs
chown 1000:1000 data
chmod 600 .env
docker compose -f docker-compose.https.yml up -d --build
echo "Waiting for the help desk to start..."
for i in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' it-helpdesk 2>/dev/null)" = "healthy" ] && break; sleep 3
done
docker compose -f docker-compose.https.yml ps
echo
echo "Open https://$HOST and sign in as $(grep '^ADMIN_EMAIL=' .env | cut -d= -f2)."
[ -n "$GENERATED" ] && echo "Admin password (shown once, also stored in .env): $GENERATED"
echo "Backups: ./backups every night. Health check: ./deploy/check.sh"
