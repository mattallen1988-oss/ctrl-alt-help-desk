#!/usr/bin/env bash
# Proves a backup can be restored, without touching the live data.
# Usage: restore-test.sh [file.tar.gz.gpg] [--remote] [--boot]
#   no file     tests the newest local backup
#   --remote    first downloads the newest backup from the off-server location
#   --boot      also starts a throwaway copy of the app on the restored data (needs Docker)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CONF="${BACKUP_CONF:-/etc/it-helpdesk-backup.conf}"
[ -f "$CONF" ] && . "$CONF"
DATA_DIR="${DATA_DIR:-$HERE/data}"; BACKUP_DIR="${BACKUP_DIR:-$HERE/backups}"
PASS_FILE="${BACKUP_PASSPHRASE_FILE:-/etc/it-helpdesk-backup.key}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"; RSYNC_TARGET="${RSYNC_TARGET:-}"; SSH_KEY="${SSH_KEY:-}"
IMAGE="${APP_IMAGE:-it-helpdesk:latest}"; PING_URL="${RESTORE_PING_URL:-}"
FILE=""; REMOTE=0; BOOT=0
for a in "$@"; do case "$a" in --remote) REMOTE=1;; --boot) BOOT=1;; *) FILE="$a";; esac; done
mkdir -p "$BACKUP_DIR"; STATUS="$BACKUP_DIR/last-restore-test.json"
mirror() { d="$DATA_DIR/backup-status"; mkdir -p "$d" 2>/dev/null && cp "$STATUS" "$d/" 2>/dev/null && chmod 755 "$d" && chmod 644 "$d/$(basename "$STATUS")" || true; }  # lets the app show backup health without opening the backups folder
WORK="$(mktemp -d)"; CID=""
cleanup() { [ -n "$CID" ] && docker rm -f "$CID" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
bad() { echo "RESTORE TEST FAILED: $1" >&2; printf '{"ok":false,"time":"%s","message":"%s"}\n' "$(date -Is)" "$(printf '%s' "$1" | tr -d '"\\')" > "$STATUS"; mirror; [ -n "$PING_URL" ] && curl -fsS -m 15 -o /dev/null "${PING_URL%/}/fail" 2>/dev/null || true; exit 1; }
ok() { echo "OK    $1"; }

if [ "$REMOTE" = 1 ]; then
  mkdir -p "$WORK/remote"; SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new); [ -n "$SSH_KEY" ] && SSH_OPTS+=(-i "$SSH_KEY")
  if [ -n "$RCLONE_REMOTE" ]; then
    newest=$(rclone lsf "$RCLONE_REMOTE" --include 'helpdesk-*.tar.gz.gpg' | sort | tail -1)
    [ -n "$newest" ] || bad "no backups found at $RCLONE_REMOTE"
    rclone copy "$RCLONE_REMOTE" "$WORK/remote" --include "$newest*" --quiet || bad "download from $RCLONE_REMOTE failed"
  elif [ -n "$RSYNC_TARGET" ]; then
    host="${RSYNC_TARGET%%:*}"; rpath="${RSYNC_TARGET#*:}"
    newest=$(ssh "${SSH_OPTS[@]}" "$host" "ls -1 '$rpath'/helpdesk-*.tar.gz.gpg 2>/dev/null | sort | tail -1 | xargs -r basename") || bad "could not list $RSYNC_TARGET"
    [ -n "$newest" ] || bad "no backups found at $RSYNC_TARGET"
    rsync -a -e "ssh ${SSH_OPTS[*]}" "$RSYNC_TARGET/$newest" "$RSYNC_TARGET/$newest.sha256" "$RSYNC_TARGET/$newest.info" "$WORK/remote/" || bad "download from $RSYNC_TARGET failed"
  else bad "--remote needs RCLONE_REMOTE or RSYNC_TARGET in $CONF"; fi
  FILE="$WORK/remote/$newest"; ok "Downloaded $newest from the off-server copy"
fi
[ -n "$FILE" ] || FILE=$(ls -1 "$BACKUP_DIR"/helpdesk-*.tar.gz.gpg 2>/dev/null | sort | tail -1)
[ -n "$FILE" ] && [ -f "$FILE" ] || bad "no backup file found"
NAME="$(basename "$FILE")"; echo "Testing $NAME"
[ -s "$PASS_FILE" ] || bad "passphrase file $PASS_FILE is missing"

if [ -f "$FILE.sha256" ]; then ( cd "$(dirname "$FILE")" && sha256sum -c "$NAME.sha256" >/dev/null 2>&1 ) && ok "Checksum matches" || bad "checksum does not match, the file is damaged"; fi
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASS_FILE" -d "$FILE" > "$WORK/plain.tar.gz" 2>/dev/null || bad "could not decrypt (wrong passphrase or damaged file)"
ok "Decrypted with the passphrase"
tar -tzvf "$WORK/plain.tar.gz" | awk '{print substr($1,1,1)" "$NF}' | while read -r t n; do
  case "$t" in -|d) ;; *) echo "unexpected entry $n" >&2; exit 9;; esac
  case "$n" in /*|*..*) echo "unsafe path $n" >&2; exit 9;; esac
done || bad "the archive contains links or unsafe paths"
mkdir -p "$WORK/data"; tar -xzf "$WORK/plain.tar.gz" -C "$WORK/data"
[ -f "$WORK/data/helpdesk.db" ] || bad "the archive has no helpdesk.db"
[ "$(sqlite3 "$WORK/data/helpdesk.db" 'PRAGMA integrity_check;')" = "ok" ] && ok "Database passes its integrity check" || bad "the restored database is damaged"
TABLES=$(sqlite3 "$WORK/data/helpdesk.db" ".tables")
for t in users tickets comments settings; do echo "$TABLES" | tr -s ' ' '\n' | grep -qx "$t" || bad "the restored database is missing the $t table"; done
TICKETS=$(sqlite3 "$WORK/data/helpdesk.db" 'SELECT COUNT(*) FROM tickets;'); USERS=$(sqlite3 "$WORK/data/helpdesk.db" 'SELECT COUNT(*) FROM users WHERE active=1;')
[ "$USERS" -ge 1 ] || bad "the backup has no active users, so nobody could sign in"
ok "Restored $TICKETS tickets and $USERS active users"
if [ -f "$FILE.info" ]; then exp=$(grep '^tickets=' "$FILE.info" | cut -d= -f2); [ "$exp" = "$TICKETS" ] && ok "Ticket count matches what was recorded at backup time" || bad "ticket count is $TICKETS but $exp was recorded"; fi
FILES=0; [ -d "$WORK/data/attachments" ] && FILES=$(find "$WORK/data/attachments" -type f | wc -l); ok "$FILES attachment files restored"
if [ -f "$DATA_DIR/helpdesk.db" ]; then live=$(sqlite3 "$DATA_DIR/helpdesk.db" 'SELECT COUNT(*) FROM tickets;' 2>/dev/null || echo "?"); echo "INFO  The live system has $live tickets now, this backup has $TICKETS"; fi

if [ "$BOOT" = 1 ]; then
  command -v docker >/dev/null || bad "--boot needs Docker"
  PORT="${BOOT_PORT:-5999}"
  # The app runs as the "node" user (uid 1000) inside the container, so it must own the restored copy
  chown -R 1000:1000 "$WORK/data" 2>/dev/null || true; chmod 755 "$WORK"
  CID=$(docker run -d --rm -e DATA_DIR=/data -e PORT=5000 -e NODE_ENV=production -p "127.0.0.1:$PORT:5000" -v "$WORK/data:/data" "$IMAGE") || bad "could not start $IMAGE"
  up=0; for _ in $(seq 1 40); do curl -fsS -m 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && { up=1; break; }; sleep 1; done
  if [ "$up" = 1 ]; then ok "The app started on the restored data"
  else logs=$(docker logs --tail 5 "$CID" 2>&1 | tr '\n"\\' '   ' | cut -c1-300); docker logs --tail 15 "$CID" >&2 2>&1 || true; bad "the app did not start on the restored data. ${logs:-No container output. Check that the image $IMAGE exists (docker images)}"; fi
fi
printf '{"ok":true,"time":"%s","file":"%s","tickets":%s,"users":%s,"attachments":%s,"boot":%s}\n' "$(date -Is)" "$NAME" "$TICKETS" "$USERS" "$FILES" "$([ "$BOOT" = 1 ] && echo true || echo false)" > "$STATUS"; mirror
[ -n "$PING_URL" ] && curl -fsS -m 15 -o /dev/null "$PING_URL" 2>/dev/null || true
echo "PASS: $NAME can be restored"
