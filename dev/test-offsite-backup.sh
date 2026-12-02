#!/usr/bin/env bash
# npm run build && bash dev/test-offsite-backup.sh
# Uses a stand-in "rclone" (a folder) and a stand-in "docker" (runs the built app), so no cloud or Docker is needed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap 'kill $APP 2>/dev/null || true; rm -rf "$T"' EXIT
mkdir -p "$T/data" "$T/bin" "$T/remote"
# Real database made by the app itself
DATA_DIR="$T/data" PORT=15290 NODE_ENV=production SEED_DEMO=true ADMIN_EMAIL=a@example.org ADMIN_PASSWORD=pw-isolated node "$ROOT/dist/index.cjs" >/dev/null 2>&1 & APP=$!
for i in $(seq 1 60); do curl -fsS localhost:15290/api/health >/dev/null 2>&1 && break; sleep 0.2; done
mkdir -p "$T/data/attachments/1"; echo hello > "$T/data/attachments/1/a.txt"
# Stand-in rclone: remote "r:" is the folder $T/remote
cat > "$T/bin/rclone" <<'SH'
#!/usr/bin/env bash
cmd=$1; shift
R="${RCLONE_FAKE_DIR:?}"; inc=""; args=()
while [ $# -gt 0 ]; do case "$1" in --include) inc="$2"; shift 2;; --min-age|--quiet) [ "$1" = --min-age ] && shift; shift;; *) args+=("$1"); shift;; esac; done
case "$cmd" in
  copy) src="${args[0]}"; dst="${args[1]}"; [[ "$dst" == r:* ]] && dst="$R"; [[ "$src" == r:* ]] && src="$R"; for f in $src/$inc; do [ -e "$f" ] && cp "$f" "$dst/"; done;;
  lsf) for f in $R/$inc; do [ -e "$f" ] && basename "$f"; done;;
  delete) :;;
esac
exit 0
SH
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
case "$1" in
  run) while [ $# -gt 0 ]; do case "$1" in -v) d="${2%%:*}"; shift 2;; -p) p="${2##*:}"; p="${2%:*}"; port="${2#*:}"; port="${port%%:*}"; shift 2;; *) shift;; esac; done
       DATA_DIR="$d" PORT=15291 NODE_ENV=production node "$ROOT/dist/index.cjs" >/dev/null 2>&1 & echo $! > "$T/boot.pid"; echo fakecid;;
  rm) kill "$(cat "$T/boot.pid")" 2>/dev/null || true;;
esac
SH
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH" RCLONE_FAKE_DIR="$T/remote" ROOT T
export BACKUP_CONF="$T/none.conf" DATA_DIR="$T/data" BACKUP_DIR="$T/backups" BACKUP_PASSPHRASE_FILE="$T/key" RCLONE_REMOTE="r:" BOOT_PORT=15291
echo "correct horse battery staple" > "$T/key"
bash "$ROOT/deploy/backup-offsite.sh"
ls "$T/remote" | grep -q 'tar.gz.gpg$'
grep -q '"ok":true' "$T/backups/last-backup.json"
! gpg --batch --pinentry-mode loopback --passphrase bad -d "$T/remote"/*.gpg >/dev/null 2>&1   # wrong passphrase must fail
! tar -tzf "$T/remote"/*.gpg >/dev/null 2>&1                                                    # not readable without decrypting
bash "$ROOT/deploy/restore-test.sh"
bash "$ROOT/deploy/restore-test.sh" --remote
# boot check needs the 'it-helpdesk' stand-in app to answer on 15291
BOOT_PORT=15291 bash "$ROOT/deploy/restore-test.sh" --boot | tail -2
# A damaged copy must fail the test and the status file must say so
f=$(ls "$T/backups"/helpdesk-*.tar.gz.gpg | head -1); printf 'x' | dd of="$f" bs=1 seek=100 conv=notrunc 2>/dev/null
! bash "$ROOT/deploy/restore-test.sh" "$f" >/dev/null 2>&1
grep -q '"ok":false' "$T/backups/last-restore-test.json"
# A backup with no destination must refuse
! BACKUP_DIR="$T/b2" RCLONE_REMOTE="" bash "$ROOT/deploy/backup-offsite.sh" >/dev/null 2>&1
grep -q 'no off-server destination' "$T/b2/last-backup.json"
echo "PASS: encrypted backup, off-server copy, restore test, remote restore, boot check, damage detection and refusal without a destination"
