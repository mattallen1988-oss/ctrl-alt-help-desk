#!/usr/bin/env bash
# Nightly backup of the help desk database. Safe while the app is running.
# Cron example (2:15 AM): 15 2 * * * /opt/it-helpdesk/deploy/backup.sh
set -euo pipefail
DATA_DIR="${DATA_DIR:-/opt/it-helpdesk/data}"
DEST="${BACKUP_DIR:-/var/backups/it-helpdesk}"
KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
sqlite3 "$DATA_DIR/helpdesk.db" ".backup '$DEST/helpdesk-$STAMP.db'"
gzip "$DEST/helpdesk-$STAMP.db"
# Ticket attachments live next to the database
if [ -d "$DATA_DIR/attachments" ]; then
  tar -czf "$DEST/attachments-$STAMP.tar.gz" -C "$DATA_DIR" attachments
fi
# The key for saved secrets (keep this folder private; it is as sensitive as the database)
[ -f "$DATA_DIR/mail.key" ] && install -m 600 "$DATA_DIR/mail.key" "$DEST/mail-$STAMP.key"
find "$DEST" \( -name 'helpdesk-*.db.gz' -o -name 'attachments-*.tar.gz' -o -name 'mail-*.key' \) -mtime +"$KEEP_DAYS" -delete
echo "Backup written to $DEST/helpdesk-$STAMP.db.gz"
