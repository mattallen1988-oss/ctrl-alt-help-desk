#!/usr/bin/env bash
# Quick health report: containers, HTTPS answer, certificate expiry, newest backup, disk space.
cd "$(dirname "$0")/.."
F=docker-compose.https.yml; [ -f "$F" ] || F=docker-compose.yml
HOST="$(grep '^HELPDESK_HOST=' .env 2>/dev/null | cut -d= -f2)"
ok() { echo "OK    $1"; }; bad() { echo "FIX   $1"; rc=1; }; rc=0
[ "$(docker inspect -f '{{.State.Health.Status}}' it-helpdesk 2>/dev/null)" = "healthy" ] && ok "Help desk container is healthy" || bad "Help desk container is not healthy (docker compose -f $F logs helpdesk)"
if [ -n "$HOST" ]; then
  curl -fsS -m 10 "https://$HOST/api/health" >/dev/null 2>&1 && ok "https://$HOST answers" || bad "https://$HOST does not answer (DNS, firewall ports 80 and 443, certificate)"
  end=$(echo | openssl s_client -servername "$HOST" -connect "$HOST:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -n "$end" ]; then days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 )); [ "$days" -gt 14 ] && ok "Certificate valid for $days more days" || bad "Certificate expires in $days days"; else bad "Could not read the certificate"; fi
fi
latest=$(ls -t backups/helpdesk-*.db.gz 2>/dev/null | head -1)
if [ -n "$latest" ]; then age=$(( ( $(date +%s) - $(stat -c %Y "$latest") ) / 3600 )); [ "$age" -lt 30 ] && ok "Newest backup is $age hours old" || bad "Newest backup is $age hours old"; else bad "No backups found in ./backups"; fi
used=$(df --output=pcent . | tail -1 | tr -dc 0-9); [ "$used" -lt 85 ] && ok "Disk is $used% full" || bad "Disk is $used% full"
exit $rc
