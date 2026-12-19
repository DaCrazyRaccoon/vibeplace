# vibeplace

A pixel canvas on a map of the whole world. Players zoom in anywhere, pick a colour and paint
one pixel at a time; together they cover cities with art. vibeplace is the full game: the web
app, the game server and everything staff need to run a community.

You can host your own in a few minutes. One installer asks a handful of questions and does the
rest.

## What is in it

- **The canvas:** a live world map, 64 colours, charges that refill over time, levels and droplets.
- **Community:** alliances, leaderboards (players, alliances, countries, regions), profile pictures, a store.
- **Events:** classic, colour clash, mosaic, world tour and treasure hunt, with rewards.
- **Archive:** a daily snapshot of the whole canvas with a date slider.
- **Templates:** an overlay that helps players paint an image pixel by pixel.
- **Moderation:** reports, timeouts and bans, appeals, an area tool to remove pixels (restorable), a moderation log.
- **Protection:** rate limits, bot detection with a human check, throwaway email filter.
- **Accounts:** email verification, password reset, recovery codes, optional Discord linking.

## Install

You need a computer or server with [Docker](https://docs.docker.com/get-docker/) and about
3 GB of free disk space. Nothing else.

### Windows

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it.
2. [Download vibeplace](../../archive/refs/heads/main.zip) and unzip it.
3. Double-click **`install.cmd`**.

A window opens, asks a few questions and builds the site. Full guide:
[docs/install-windows.md](docs/install-windows.md).

### Linux and macOS

```sh
git clone https://github.com/DaCrazyRaccoon/vibeplace.git
cd vibeplace
./install.sh
```

Full guide: [docs/install-linux.md](docs/install-linux.md).

### What the installer asks

| Question | What to answer |
|---|---|
| Name of your site | Shown in the page title, the header and emails. |
| How will people reach your site? | **This computer only** for a first try. A domain for a public site (three ways, see below). |
| Domain | Only for a public site, for example `play.example.com`. |
| Daily canvas snapshot | Yes, unless disk space is very tight. |
| Email | Optional. Needed for password resets by email. |

When it finishes, open the address it prints, create your account, then make yourself the owner:

```sh
./vibeplace.sh promote YOUR_NAME owner      # Linux, macOS
vibeplace.cmd promote YOUR_NAME owner       # Windows
```

For an [extra instance](docs/instances.md), add its name: `./vibeplace.sh promote --name INSTANCE YOUR_NAME owner`.

## Going public

| You have | Use | Guide |
|---|---|---|
| A server with a public address (a VPS) | Your own domain with automatic HTTPS | [docs/custom-domain.md](docs/custom-domain.md) |
| A machine at home, no open ports | A Cloudflare Tunnel | [docs/cloudflare-tunnel.md](docs/cloudflare-tunnel.md) |
| Your own nginx, Caddy or Traefik | Reverse proxy mode | [docs/custom-domain.md](docs/custom-domain.md#behind-your-own-reverse-proxy) |

Read [docs/security.md](docs/security.md) before you invite players.

## More than one site

One machine can run several sites, each with its own rules, players and port:

```sh
./vibeplace.sh new creative      # Linux, macOS
vibeplace.cmd new creative       # Windows
```

Guide: [docs/instances.md](docs/instances.md).

## Guides

| Guide | What it covers |
|---|---|
| [Commands](docs/commands.md) | Start, stop, logs, update, backup and every other command |
| [Several instances](docs/instances.md) | More than one site on one machine, each with its own rules, data and port |
| [Custom domain](docs/custom-domain.md) | DNS, HTTPS, reverse proxies |
| [Cloudflare Tunnel](docs/cloudflare-tunnel.md) | A public site from a home machine |
| [Branding](docs/branding.md) | Site name, logo, colours, texts, rules |
| [Staff and roles](docs/staff-and-roles.md) | Promote players, what each role can do, the staff pages |
| [Configuration](docs/configuration.md) | Every setting: cooldowns, rewards, limits, rules |
| [Email](docs/email.md) | Password resets and email verification |
| [Bot protection](docs/anti-bot.md) | The human check and the bot detectors |
| [Events and archive](docs/events-and-archive.md) | Run events, canvas snapshots |
| [Backups](docs/backups.md) | Back up, restore, move to another machine |
| [Updating](docs/updating.md) | Get a new version |
| [Template sharing](docs/template-sharing.md) | The template overlay and its share links |
| [Troubleshooting](docs/troubleshooting.md) | When something does not work |
| [Development](docs/development.md) | Work on the code, run the tests |

## How it is built

```
install.cmd / install.sh     the installer
vibeplace.cmd / vibeplace.sh day-to-day commands
compose.yml, docker/         the Docker stack: database, app, share codes, front proxy, optional tunnel
installer/                   the setup wizard
web/                         the web app (React, Vite, MapLibre GL)
server/                      the game server (Node.js, Prisma, MariaDB)
branding/                    your logo
instances/                   settings and backups of the extra instances (made by "new")
docs/                        the guides
```

The server serves the web app itself, so one container runs the whole game. The database is
MariaDB in a second container. Settings live in two files that the installer writes: `.env`
(ports, domain, database passwords) and `app.env` (game settings). Each extra instance has its
own two files in `instances/<name>/`.

## Credits and licence

The game server started from [openplace](https://github.com/openplaceteam/openplace) by the
openplace team. vibeplace is licensed under the [Apache License 2.0](LICENSE); see
[NOTICE](NOTICE).
