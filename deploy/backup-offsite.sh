#!/usr/bin/env bash
# Encrypted backup with an off-server copy.
# Makes one archive (database plus attachments), checks it, encrypts it with a passphrase, copies it to
# another machine or cloud storage, removes old copies, and reports success or failure.
# Settings come from /etc/it-helpdesk-backup.conf (see backup.conf.example). Run as root or as the user
# that owns the data folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CONF="${BACKUP_CONF:-/etc/it-helpdesk-backup.conf}"
[ -f "$CONF" ] && . "$CONF"
DATA_DIR="${DATA_DIR:-$HERE/data}"
BACKUP_DIR="${BACKUP_DIR:-$HERE/backups}"
KEEP_DAYS_LOCAL="${KEEP_DAYS_LOCAL:-14}"
KEEP_DAYS_REMOTE="${KEEP_DAYS_REMOTE:-90}"
PASS_FILE="${BACKUP_PASSPHRASE_FILE:-/etc/it-helpdesk-backup.key}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"   # for example townshare:helpdesk-backups
RSYNC_TARGET="${RSYNC_TARGET:-}"     # for example backup@fileserver:/srv/helpdesk-backups
SSH_KEY="${SSH_KEY:-}"               # optional private key for RSYNC_TARGET
PING_URL="${HEALTHCHECK_URL:-}"      # optional dead-man switch, for example a self-hosted Healthchecks URL
ALERT_WEBHOOK="${ALERT_WEBHOOK:-}"   # optional, receives {"text":"..."} on failure
ALLOW_LOCAL_ONLY="${ALLOW_LOCAL_ONLY:-false}"
STATUS="$BACKUP_DIR/last-backup.json"
mirror() { d="$DATA_DIR/backup-status"; mkdir -p "$d" 2>/dev/null && cp "$STATUS" "$d/" 2>/dev/null && chmod 755 "$d" && chmod 644 "$d/$(basename "$STATUS")" || true; }  # lets the app show backup health without opening the backups folder

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.lock"; flock -n 9 || { echo "Another backup is already running"; exit 1; }
STAGE="$(mktemp -d "$BACKUP_DIR/.stage-XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

json() { printf '{"ok":%s,"time":"%s","file":"%s","bytes":%s,"tickets":%s,"users":%s,"offsite":"%s","message":"%s"}\n' "$1" "$(date -Is)" "${2:-}" "${3:-0}" "${4:-0}" "${5:-0}" "${6:-}" "${7:-}"; }
fail() {
  echo "BACKUP FAILED: $1" >&2
  json false "" 0 0 0 "" "$(printf '%s' "$1" | tr -d '"\\')" > "$STATUS"; mirror
  [ -n "$PING_URL" ] && curl -fsS -m 15 -o /dev/null "${PING_URL%/}/fail" 2>/dev/null || true
  [ -n "$ALERT_WEBHOOK" ] && curl -fsS -m 15 -o /dev/null -H 'Content-Type: application/json' -d "{\"text\":\"Help desk backup failed on $(hostname): $(printf '%s' "$1" | tr -d '"\\')\"}" "$ALERT_WEBHOOK" 2>/dev/null || true
  exit 1
}
trap 'fail "the script stopped unexpectedly near line $LINENO"' ERR

command -v sqlite3 >/dev/null || fail "sqlite3 is not installed (sudo apt install sqlite3)"
command -v gpg >/dev/null || fail "gpg is not installed (sudo apt install gnupg)"
[ -s "$PASS_FILE" ] || fail "passphrase file $PASS_FILE is missing or empty"
[ -f "$DATA_DIR/helpdesk.db" ] || fail "no database at $DATA_DIR/helpdesk.db"
if [ -z "$RCLONE_REMOTE" ] && [ -z "$RSYNC_TARGET" ] && [ "$ALLOW_LOCAL_ONLY" != "true" ]; then
  fail "no off-server destination set (RCLONE_REMOTE or RSYNC_TARGET). Set ALLOW_LOCAL_ONLY=true to keep copies on this server only"
fi

# 1. Consistent copy of the database (safe while the app runs) and the attachments
mkdir -p "$STAGE/pack"
sqlite3 "$DATA_DIR/helpdesk.db" ".backup '$STAGE/pack/helpdesk.db'"
[ "$(sqlite3 "$STAGE/pack/helpdesk.db" 'PRAGMA integrity_check;')" = "ok" ] || fail "the database copy failed its integrity check"
TICKETS=$(sqlite3 "$STAGE/pack/helpdesk.db" 'SELECT COUNT(*) FROM tickets;')
USERS=$(sqlite3 "$STAGE/pack/helpdesk.db" 'SELECT COUNT(*) FROM users;')
FILES=0
if [ -d "$DATA_DIR/attachments" ]; then cp -a "$DATA_DIR/attachments" "$STAGE/pack/attachments"; FILES=$(find "$STAGE/pack/attachments" -type f | wc -l); fi

# The encryption key for saved secrets goes in the same (encrypted) archive, so a restore can read them
[ -f "$DATA_DIR/mail.key" ] && cp "$DATA_DIR/mail.key" "$STAGE/pack/mail.key"
# 2. One archive in the same layout the app's Restore button accepts, then encrypt it
STAMP="$(date +%Y%m%d-%H%M%S)"
NAME="helpdesk-$STAMP.tar.gz.gpg"
( cd "$STAGE/pack" && tar -czf "$STAGE/plain.tar.gz" helpdesk.db $([ -f mail.key ] && echo mail.key) $([ -d attachments ] && echo attachments) )
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASS_FILE" --symmetric --cipher-algo AES256 -o "$BACKUP_DIR/$NAME" "$STAGE/plain.tar.gz"
# Prove the passphrase opens it before trusting it
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASS_FILE" -d "$BACKUP_DIR/$NAME" 2>/dev/null | tar -tz >/dev/null || fail "the new backup could not be decrypted again"
BYTES=$(stat -c %s "$BACKUP_DIR/$NAME")
( cd "$BACKUP_DIR" && sha256sum "$NAME" > "$NAME.sha256" )
printf 'tickets=%s\nusers=%s\nattachment_files=%s\ncreated=%s\n' "$TICKETS" "$USERS" "$FILES" "$(date -Is)" > "$BACKUP_DIR/$NAME.info"
chmod 600 "$BACKUP_DIR"/helpdesk-*.gpg* 2>/dev/null || true

# 3. Copy off the server
DEST="local only"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new); [ -n "$SSH_KEY" ] && SSH_OPTS+=(-i "$SSH_KEY")
if [ -n "$RCLONE_REMOTE" ]; then
  command -v rclone >/dev/null || fail "rclone is not installed (sudo apt install rclone)"
  rclone copy "$BACKUP_DIR" "$RCLONE_REMOTE" --include "$NAME*" --quiet || fail "the upload to $RCLONE_REMOTE failed"
  rclone lsf "$RCLONE_REMOTE" --include "$NAME" | grep -qx "$NAME" || fail "the uploaded file is not visible at $RCLONE_REMOTE"
  rclone delete "$RCLONE_REMOTE" --include 'helpdesk-*' --min-age "${KEEP_DAYS_REMOTE}d" --quiet || true
  DEST="$RCLONE_REMOTE"
elif [ -n "$RSYNC_TARGET" ]; then
  command -v rsync >/dev/null || fail "rsync is not installed (sudo apt install rsync)"
  RSH="ssh ${SSH_OPTS[*]}"
  rsync -a -e "$RSH" "$BACKUP_DIR/$NAME" "$BACKUP_DIR/$NAME.sha256" "$BACKUP_DIR/$NAME.info" "$RSYNC_TARGET/" || fail "the copy to $RSYNC_TARGET failed"
  host="${RSYNC_TARGET%%:*}"; rpath="${RSYNC_TARGET#*:}"
  ssh "${SSH_OPTS[@]}" "$host" "test -s '$rpath/$NAME' && find '$rpath' -name 'helpdesk-*' -mtime +$KEEP_DAYS_REMOTE -delete" || fail "the copy is not visible on $host"
  DEST="$RSYNC_TARGET"
fi

# 4. Remove old local copies, then report
find "$BACKUP_DIR" -maxdepth 1 -name 'helpdesk-*' -mtime +"$KEEP_DAYS_LOCAL" -delete
json true "$NAME" "$BYTES" "$TICKETS" "$USERS" "$DEST" "ok" > "$STATUS"; mirror
[ -n "$PING_URL" ] && curl -fsS -m 15 -o /dev/null "$PING_URL" 2>/dev/null || true
trap - ERR
echo "Backup $NAME ($BYTES bytes, $TICKETS tickets, $FILES attachment files) copied to $DEST"
