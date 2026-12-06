# Updating

```sh
./vibeplace.sh update        # Windows: vibeplace.cmd update
```

It shows the version you have and what is new (from [CHANGELOG.md](../CHANGELOG.md)), then asks
`Update now? (y/N)`. After a yes it does, in order:

1. makes a [backup](backups.md),
2. puts the new files in place (only when the folder is a Git copy),
3. builds the new image,
4. upgrades the database,
5. restarts the site (a few seconds of downtime) and waits until it answers.

| Command | What it does |
|---|---|
| `./vibeplace.sh update --check` | Only shows what is new. Changes nothing. |
| `./vibeplace.sh update --yes` | Updates without the question. |
| `./vibeplace.sh update --undo` | Goes back to the version before the last update. |

A run without a terminal (cron, a script) does not ask either: it updates.

## You downloaded a ZIP

A ZIP copy cannot look for a new version itself. Download the new ZIP, unzip it over the old
folder (your `.env`, `app.env`, `branding/` and `backups/` are not in the ZIP, so they stay),
then run the update command: it shows what the new files bring and asks. Switching to a Git
copy makes this one command.

## When an update fails

The script says which of these happened and names the backup it made.

**The build fails, or the new version does not start.** The previous version comes back by
itself: the files (Git copies), the image, and the running site. Your data is untouched. Try
again later.

**The database was already upgraded.** The previous version is *not* put back by itself,
because older code may not work with an upgraded database. You choose:

- fix what the log names (`./vibeplace.sh logs`) and run the update again, or
- run `./vibeplace.sh update --undo`. It puts back the previous version together with the
  backup from before the update, after you type `RESTORE`. What was painted since that backup
  is lost.

## Going back later

`./vibeplace.sh update --undo` also works after an update that went well, until the next
update. If that update upgraded the database it puts the backup back too (and asks first);
if not, your data stays as it is.

On a ZIP copy the folder keeps the new files; only the running version goes back.

## You changed the code

Keep your changes in a fork and merge the new version into it; see
[branding](branding.md#keeping-your-changes-when-you-update). The update command refuses to
run on a copy with commits of its own, and it leaves files you edited alone.
