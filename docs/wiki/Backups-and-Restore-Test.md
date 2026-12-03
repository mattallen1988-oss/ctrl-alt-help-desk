# Backups and Restore Test

The backup scripts in `deploy/` make one encrypted archive (database and attachments), copy it to another machine or cloud storage, remove old copies, and prove the copy can be restored. This works with the basic `docker-compose.yml` setup, which has no backup container.

**Set up (Ubuntu, about 10 minutes):**

1. From the help desk folder, run `sudo ./deploy/install-offsite-backup.sh`. It installs the tools, creates a passphrase, and adds a nightly 2:15 AM backup and a Sunday 3:30 AM restore test.
2. Copy the passphrase it prints into your password manager, on a different machine from the server. Without it the backups cannot be opened.
3. Choose where the copy goes. Edit `sudo nano /etc/it-helpdesk-backup.conf` and set one of:
   - `RCLONE_REMOTE=name:folder` for any rclone destination (SFTP, SMB share, S3, OneDrive, Backblaze). Run `sudo apt install rclone` and `sudo rclone config` first.
   - `RSYNC_TARGET=user@host:/path` for a Linux machine you reach with an SSH key. Set `SSH_KEY` to the key file, and make sure root on the server can log in without a password.
4. Check `DATA_DIR` in that file points at your data folder (for the pilot, `/home/ubuntu/it-helpdesk/data`).
5. Run the first backup: `sudo ./deploy/backup-offsite.sh`. It prints the file name, size and ticket count.
6. Run the restore test against the off-server copy: `sudo ./deploy/restore-test.sh --remote`. Add `--boot` to also start a throwaway copy of the app on the restored data (needs Docker). It never touches live data.
7. Run `./deploy/check.sh` any time to see the last backup and restore test.

**Behavior:** The database is copied with SQLite's online backup, so the app keeps running. The script checks the copy, encrypts it with AES-256, decrypts it once to prove the passphrase works, uploads it, confirms the upload is visible, then deletes local copies older than `KEEP_DAYS_LOCAL` (14) and remote copies older than `KEEP_DAYS_REMOTE` (90). On failure it writes the reason to `backups/last-backup.json`, and optionally pings `HEALTHCHECK_URL` at `/fail` (works with self-hosted Healthchecks or an Uptime Kuma push monitor) and posts to `ALERT_WEBHOOK`. A decrypted archive can also be uploaded with Settings > Costs, retention and backup > Restore.

**Limits:** Tested with a stand-in for rclone and Docker, not a real cloud or SSH server, so run steps 5 and 6 once and look at the result before relying on it. The SSH (`RSYNC_TARGET`) path was not run at all here. Lose the passphrase and the backups are unreadable. A backup contains secrets, so keep the destination private.


## Encryption key

Backups now include `mail.key`, the key that protects saved secrets. The nightly encrypted backup carries it inside the archive. Keep the local backup folder private, since `mail-<time>.key` sits there too. If you use `MAIL_SECRET_KEY` instead of the file, save that value in your password manager.
