# Events and archive

## Events

Admins run events under **Administration > Events**. An event has a title, a description, an
end time and an area of the map (one or more tiles, picked on a small map). Players see a
banner and a notice when it starts, and get their reward in droplets when it ends.

| Type | Idea |
|---|---|
| Classic | An area and a reward pool. Players who paint there share the pool. |
| Community mosaic | A template with milestones: rewards as the picture grows. |
| World tour | Stops around the world that unlock in order. Each stop pays; finishing pays a bonus. |
| Tile build | The area is built one tile at a time. Each finished tile pays. |
| Colour clash | Teams fight by colour. Winners get a prize, other players a smaller amount. |
| Treasure hunt | Clues lead to hidden spots. |

Some types are easy for bots to farm. The form warns you when the bot checks are off
([bot protection](anti-bot.md)).

While an event runs you can:

- **Edit** it: title, description, end time, reward amounts, template code, lower cooldown.
  The area cannot change.
- **End event now**, with or without rewards. Tick **End without rewards** if the event went
  wrong: nobody is paid and players get one notice.

Every event action is in the moderation log.

A **template code** links the event to an image that players can overlay on the map
([template sharing](template-sharing.md)).

Media files of events are stored in a Docker volume of the instance, not in the
database. `./vibeplace.sh backup` includes them.

## Archive

With `ARCHIVE_INTERVAL_HOURS=24` in `app.env` (the installer's default) the server saves a
snapshot of the whole canvas once a day, just after 00:00 UTC. The **Archive** button on the
map opens a read-only map with a date slider.

- Snapshots are files in a Docker volume, not in the database. A tile image that did not
  change costs no extra space, so a quiet canvas grows slowly.
- `ARCHIVE_INTERVAL_HOURS=168` = weekly, `0` = off.
- `ARCHIVE_KEEP_DAYS=90` deletes snapshots older than 90 days. Default: keep for ever.
- Take one now: `./vibeplace.sh run npx tsx scripts/archive-snapshot.ts --yes`.
- `./vibeplace.sh backup` includes the archive.
