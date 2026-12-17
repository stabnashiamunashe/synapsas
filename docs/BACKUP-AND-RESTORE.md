# Backup and restore

Page: **Settings → Backups & restore**. Only the system **owner** sees it. Creating or showing the recovery key, changing the settings, restoring and deleting ask for the password again, and for a two-factor code when two-factor is on.

## Set up once

1. In DigitalOcean: create a **Space** (keep *File listing* on *Restricted*), then **API → Spaces Keys → Generate new key**, limited to this one Space with read, write and delete rights.
2. In the system: **Create a recovery key**. Write it down or put it in a password manager, and keep a copy away from the server. Confirm it with its last two groups.
3. Enter the region, the name of the Space and the two keys, switch the schedule on and save. Saving first tests the connection by writing, reading and deleting a small file.
4. Press **Back up now** and check that the result says *Stored in DigitalOcean*.

> **Without the recovery key nobody can open the backups**, not DigitalOcean and not the supplier. The running server knows it, so it can be shown again while the server works. After the server is lost, only your own copy helps.

## What is in a backup

Everything the council entered: the whole database and all uploaded files, in one file that is compressed and encrypted (AES-256-GCM, with a separate key for each file) before it leaves the server. Not included: `.env` and the backup settings themselves.

- Schedule: every few hours, daily or weekly, in the council's time zone. A failed backup is tried again and the owner is alerted.
- Kept: every backup for the chosen number of days, then one a month for the chosen number of months. The newest good backup is never removed. Some copies also stay on the server for a fast restore.

## Restore

Choose **Restore** next to a backup, type `RESTORE` and give your password. The system then

1. downloads the backup and checks all of it before touching anything,
2. stops accepting changes; pages can still be read,
3. makes a **safety copy** of the present data, so the restore itself can be undone by restoring that copy,
4. loads the backup next to the live data, checks it, and switches over in one step,
5. signs everyone out and restarts. Accounts and passwords are those of the moment of the backup.

If anything fails before the switch, the live data stays as it was. A backup from a newer version of the system is refused: update first with `scripts/deploy-docker.sh`.

## The server is lost

1. Install a new server (README, *Install on a new server*).
2. Sign in with the new owner account and open **Settings → Backups & restore**.
3. **Enter an existing key** and type the recovery key.
4. Enter the Space details. The old backups appear in the list.
5. Restore the newest one, then sign in with your **old** account and password.

Two-factor keeps working after this, because the backup carries what is needed to read it. SMTP and WhatsApp settings are in `.env` and must be entered again, so keep a copy of that file in a safe place.

Without DigitalOcean access, put a downloaded backup file into the server's backup folder and it appears in the list. Keep its original name:

```bash
cd /opt/ruwa && sudo docker compose exec -T app sh -c 'cat > /app/backups/NAME.synbackup' < NAME.synbackup
```

## Try it

Restore a backup on a spare server twice a year. A backup that was never restored is only a hope.
