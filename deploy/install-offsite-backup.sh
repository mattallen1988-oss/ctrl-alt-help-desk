#!/usr/bin/env bash
# One-time setup for encrypted, off-server backups. Run with sudo from the help desk folder.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo ./deploy/install-offsite-backup.sh"; exit 1; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"
apt-get update -qq && apt-get install -y -qq sqlite3 gnupg rsync curl >/dev/null
chmod +x "$HERE"/deploy/backup-offsite.sh "$HERE"/deploy/restore-test.sh
if [ ! -s /etc/it-helpdesk-backup.key ]; then
  umask 077; openssl rand -base64 36 > /etc/it-helpdesk-backup.key
  echo; echo "A new backup passphrase was created. COPY IT NOW to your password manager, away from this server:"
  echo; cat /etc/it-helpdesk-backup.key; echo
  echo "Without it the backups cannot be opened, and nobody can recover it for you."
fi
if [ ! -f /etc/it-helpdesk-backup.conf ]; then
  sed "s#/home/ubuntu/it-helpdesk#$HERE#g" "$HERE/deploy/backup.conf.example" > /etc/it-helpdesk-backup.conf; chmod 600 /etc/it-helpdesk-backup.conf
  echo "Created /etc/it-helpdesk-backup.conf. Edit it to choose the off-server destination."
fi
cat > /etc/cron.d/it-helpdesk-backup <<CRON
# Backup nightly at 2:15 AM, restore test from the off-server copy Sundays at 3:30 AM
15 2 * * * root $HERE/deploy/backup-offsite.sh >> /var/log/it-helpdesk-backup.log 2>&1
30 3 * * 0 root $HERE/deploy/restore-test.sh --remote >> /var/log/it-helpdesk-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/it-helpdesk-backup
echo "Schedule installed. Next: edit /etc/it-helpdesk-backup.conf, then run: sudo $HERE/deploy/backup-offsite.sh"
