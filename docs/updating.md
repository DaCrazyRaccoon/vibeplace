# Updating

```sh
./vibeplace.sh update        # Windows: vibeplace.cmd update
```

It does, in order:

1. downloads the new version (only when the folder is a Git copy),
2. makes a [backup](backups.md),
3. builds the new image,
4. upgrades the database,
5. restarts the site (a few seconds of downtime).

If the build fails, the old version keeps running. If the site does not come back, run
`./vibeplace.sh logs`.

## Several instances

`update` works on the default instance. With [several instances](instances.md):

```sh
./vibeplace.sh update creative     # one instance
./vibeplace.sh update --all        # every instance, one after the other
```

Each instance gets its own backup and database upgrade. An instance that you did not update
keeps running the old version.

## You downloaded a ZIP

Download the new ZIP, unzip it over the old folder (your `.env`, `app.env`, `branding/`,
`backups/` and `instances/` are not in the ZIP, so they stay), then run the update command.
Switching to a Git copy makes this one command.

## Going back

A database upgrade cannot be undone by installing old code. To go back, restore the backup
that the update made (`./vibeplace.sh restore backups/<folder>`) with the old code in place.

## You changed the code

Keep your changes in a fork and merge the new version into it; see
[branding](branding.md#keeping-your-changes-when-you-update).
