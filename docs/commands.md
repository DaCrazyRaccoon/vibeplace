# Commands

Run them in a terminal in the vibeplace folder. On Linux and macOS the command is
`./vibeplace.sh`, on Windows `vibeplace.cmd`. The examples use the Linux form.

Run `./vibeplace.sh` (Windows: double-click `vibeplace.cmd`) without a command for a numbered
menu: start, stop, restart, status, backup, update.

| Command | What it does |
|---|---|
| `./vibeplace.sh start` | Start the site. |
| `./vibeplace.sh stop` | Stop the site. Data stays. |
| `./vibeplace.sh restart` | Restart with the current settings files. |
| `./vibeplace.sh status` | Show the containers and their health. |
| `./vibeplace.sh logs` | Follow the server log. Ctrl+C leaves; the site keeps running. |
| `./vibeplace.sh setup` | Ask the setup questions again. Keeps passwords, keys and your own settings. Then run `restart`. |
| `./vibeplace.sh rebuild` | Build the image again and restart. Needed after a change of site name or logo. |
| `./vibeplace.sh update` | Download the new version (Git copies), back up, build, upgrade the database, restart. |
| `./vibeplace.sh backup` | Save database, canvas archive, share codes and settings to `backups/<date>`. |
| `./vibeplace.sh restore backups/<date>` | Replace the current data with a backup. Asks first. |
| `./vibeplace.sh promote <name> <role>` | Give a player a role: `user`, `moderator`, `global_moderator`, `admin` or `owner`. The owner role can only be given here ([staff and roles](staff-and-roles.md)). |
| `./vibeplace.sh staff` | List the owner, admins and moderators. |
| `./vibeplace.sh regions` | Download city names (GeoNames) for the regional leaderboards and the region shown under the map. |
| `./vibeplace.sh run <command>` | Run a command inside the server image, for the operator scripts. |
| `./vibeplace.sh uninstall` | Delete the site, its database and settings. Asks first. Backups stay. |

## Several instances

One machine can run several sites ([several instances](instances.md)).

| Command | What it does |
|---|---|
| `./vibeplace.sh new <name>` | Make another instance with its own rules, data and port. |
| `./vibeplace.sh new <name> --from <other>` | The same, starting from the settings of another instance. No passwords, keys or data are copied. |
| `./vibeplace.sh list` | Show the name, status, port and address of every instance. |
| `./vibeplace.sh update --all` | Update every instance, one after the other. |
| `./vibeplace.sh remove <name>` | Delete one instance and its data. Offers a backup, then asks you to type the name. |

Every command in the first table works on one instance. Without a name it is the default
instance, the site you installed first. To pick another one:

```sh
./vibeplace.sh restart creative                           # the name after the command
./vibeplace.sh promote --name creative YOUR_NAME owner    # or --name, needed for promote, restore and run
```

## Operator scripts

The server has maintenance scripts. Each one prints what it would do and changes nothing until
you add `--yes`. Take a backup first.

```sh
./vibeplace.sh run npx tsx scripts/archive-snapshot.ts --yes   # take a canvas snapshot now
./vibeplace.sh run npx tsx scripts/redraw-tiles.ts             # dry run: redraw every tile from its pixels
./vibeplace.sh run npx tsx scripts/send-system-notification.ts # a notice to every player
./vibeplace.sh run npx tsx scripts/import-ip-list.ts <file>    # ban a list of addresses
```

## Plain Docker

The scripts are thin wrappers around Docker Compose. These work too:

```sh
docker compose ps
docker compose logs -f app
docker compose exec db mariadb -uroot -p vibeplace   # asks for DB_ROOT_PASSWORD from .env
```

For an instance other than the default one, add its project and its settings file:

```sh
docker compose -p vibeplace-creative --env-file instances/creative/.env ps
```
