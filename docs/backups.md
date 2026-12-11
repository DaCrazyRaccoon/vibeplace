# Backups

## Make one

```sh
./vibeplace.sh backup        # Windows: vibeplace.cmd backup
```

It writes a folder `backups/<date>_<time>` with:

| File | Holds |
|---|---|
| `database.sql.gz` | Every account, pixel, alliance and setting stored in the database |
| `archive.tar` | The canvas snapshots |
| `event-media.tar` | The media files of events |
| `shares.tar` | The template share codes |
| `.env`, `app.env` | Your settings **and secret keys** |

The site keeps running during a backup.

With [several instances](instances.md), a backup holds one instance. `./vibeplace.sh backup creative`
writes to `instances/creative/backups/`. Back up each instance.

**Keep backups private and off the machine.** The folder holds the keys that sign sessions and
decrypt player emails. Copy it to another computer or an encrypted cloud folder. A backup that
lives only on the server is lost with the server.

## Every night (Linux)

```sh
crontab -e
```

Add one line (adjust the path):

```
15 4 * * * cd /home/you/vibeplace && ./vibeplace.sh backup >> backups/backup.log 2>&1
```

Delete old folders now and then, or add a second line that keeps 14 days:

```
45 4 * * * find /home/you/vibeplace/backups -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
```

On Windows use **Task Scheduler** with the program `vibeplace.cmd` and the argument `backup`.

Add one line or one task for each extra instance, with its name after `backup`
(`./vibeplace.sh backup creative`).

## Restore

```sh
./vibeplace.sh restore backups/2026-01-31_041500
```

It asks you to type `RESTORE`, then replaces the database, the archive, the event media and the share codes
with the backup and starts the site. Everything painted since that backup is gone.

For another instance, name it:
`./vibeplace.sh restore --name creative instances/creative/backups/2026-01-31_041500`.

If the secret keys changed since the backup (a fresh install), also copy the backup's `.env`
and `app.env` over the current ones before you restore, then run `./vibeplace.sh restart`.
Without the old `EMAIL_ENCRYPTION_KEY` the stored emails cannot be read.

## Move to another machine

1. Old machine: `./vibeplace.sh backup`, then `./vibeplace.sh stop`.
2. New machine: install Docker, download vibeplace, copy the backup folder into `backups/`.
3. Copy the backup's `.env` and `app.env` into the vibeplace folder.
4. Run `./install.sh` and press Enter through the questions (it keeps the copied keys), then
   `./vibeplace.sh restore backups/<folder>`.
5. Point your domain or tunnel at the new machine.

## Test your backups

A backup you never restored is a guess. Once in a while restore one on another computer (a
test install on a laptop is enough) and look at the canvas.
