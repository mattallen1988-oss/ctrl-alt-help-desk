#!/usr/bin/env bash
# Update to the code in this folder: back up, rebuild, restart, and wait until healthy.
# If you installed from git, run `git pull` first.
set -euo pipefail
cd "$(dirname "$0")/.."
F=docker-compose.https.yml; [ -f "$F" ] && [ -n "$(docker compose -f $F ps -q 2>/dev/null)" ] || F=docker-compose.yml
if [ "$F" = docker-compose.https.yml ]; then docker compose -f $F exec -T backup sh /backup-loop.sh now; fi
docker compose -f $F up -d --build
for i in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' it-helpdesk 2>/dev/null)" = "healthy" ] && { echo "Updated and healthy."; exit 0; }; sleep 3
done
echo "The help desk did not become healthy. Check: docker compose -f $F logs --tail 100 helpdesk"; exit 1
