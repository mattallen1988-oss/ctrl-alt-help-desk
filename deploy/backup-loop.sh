#!/bin/sh
# Runs inside the backup container. Once a day at BACKUP_HOUR it writes a database backup and an
# attachments archive to /backups and removes files older than KEEP_DAYS.
set -eu
apk add --no-cache sqlite >/dev/null
HOUR="${BACKUP_HOUR:-2}"; KEEP="${KEEP_DAYS:-30}"
backup() {
  stamp=$(date +%Y%m%d-%H%M%S)
  if [ ! -f /data/helpdesk.db ]; then echo "No database yet, skipping"; return 0; fi
  sqlite3 /data/helpdesk.db ".backup '/backups/helpdesk-$stamp.db'" && gzip "/backups/helpdesk-$stamp.db"
  [ -d /data/attachments ] && tar -czf "/backups/attachments-$stamp.tar.gz" -C /data attachments
  find /backups \( -name 'helpdesk-*.db.gz' -o -name 'attachments-*.tar.gz' \) -mtime +"$KEEP" -delete
  echo "$(date) backup written: helpdesk-$stamp.db.gz"
}
[ "${1:-}" = "now" ] && { backup; exit 0; }
last=""
while true; do
  today=$(date +%Y%m%d)
  h=$(date +%H); h=${h#0}; h=${h:-0}
  if [ "$h" = "$HOUR" ] && [ "$last" != "$today" ]; then backup || echo "Backup failed"; last="$today"; fi
  sleep 300
done
