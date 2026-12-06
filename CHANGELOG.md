# Changelog

What changed in vibeplace, newest first. `./vibeplace.sh update --check` (Windows:
`vibeplace.cmd update --check`) shows the entries your site does not have yet.

<!--
The update command reads this file. Keep the format:
- one "## <version>" heading per release, newest on top; the version is the release date
  (YYYY-MM-DD, with .2, .3 for another release on the same day);
- under it, "- " lines: what a player or a site owner notices, in short plain sentences;
- plain ASCII only (Windows PowerShell shows other characters wrong).
-->

## 2026-12-06

- The update command shows what is new and asks before it changes anything. `update --check` only looks.
- An update that does not start goes back to the version before. `update --undo` goes back later.
- Easy paint button: strokes select only the template pixels of your colour.
- Palette colours show their name and number.
- Undo for the last stroke (Ctrl+Z).
- Alliance dialog on the map: join with an invite, start your own, see the members and the ranking. Replacing the headquarters asks first.
- Events have types. Colour clash teams can score with up to three colours.
- The paint preview and the dates in the archive are fixed.
- The server runs on processors without AVX.
- The installer offers the city names for the regional leaderboards and says how to add them later.

## 2026-12-04

- First public version: the game, the Docker stack, the one-step installer and the guides.
- Owner role: one owner per site, given with the promote command. Admins can change a player's login name.
- Installer errors say what happened, why and what to do, with a code listed in docs/troubleshooting.md.
- New commands: stop, restart, and a numbered menu when no command is given.
- An interrupted install continues on the next run.
