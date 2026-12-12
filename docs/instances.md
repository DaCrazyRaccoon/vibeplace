# Several instances on one machine

One vibeplace folder can run several sites at the same time. Each site is an **instance**. An
instance has its own name, rules, players, canvas, port and backups. Example: a strict public
canvas and a relaxed creative one on the same machine.

The site you installed first is the **default instance**. It stays as it is: same files, same
data, same commands.

The examples use the Linux form. On Windows type `vibeplace.cmd` where they say `./vibeplace.sh`.

## Create an instance

1. Open a terminal in the vibeplace folder.
2. Run:
   ```sh
   ./vibeplace.sh new creative
   ```
3. Answer the questions. They are the questions of the first install. The port in [brackets]
   is the next free one, for example `8081`.
4. Wait for **vibeplace is running**. Open the address it shows.
5. Create your account on the new site, then make yourself its owner:
   ```sh
   ./vibeplace.sh promote --name creative YOUR_NAME owner
   ```

The name is yours to pick: lowercase letters, digits and dashes, at most 32 characters. A name
that exists is refused. The build is quick, because it reuses what the first install built.

A new instance starts empty. Accounts, pixels, the logo and sign-ins are never shared between
instances: each has its own database, its own logo folder (`instances/NAME/branding/`) and its
own login cookie, so you can be signed in to two of them in one browser.

An instance made with an older version gets its own logo folder and cookie at its next
`rebuild`. Its players sign in once more.

## Start from the settings of another instance

```sh
./vibeplace.sh new creative --from default
```

The answers and rules of the other instance become the values in [brackets]. Without `--from`,
the installer asks whether you want this.

| Copied | Never copied |
|---|---|
| Site name, rules, cooldowns, limits, bot detectors, mail server name and user | Passwords, keys and tokens (database, sessions, email, Discord, tunnel, human check) |
| | The address, the port and the Discord return address |
| | Players, pixels, archive, backups |

Type the email password and the other keys again for the new instance.

## List the instances

```sh
./vibeplace.sh list
```

```
NAME                   STATUS   PORT     ADDRESS
default                running  8080     http://localhost:8080
creative               running  8081     http://localhost:8081
```

## Commands for one instance

Put the name after the command:

```sh
./vibeplace.sh stop creative
./vibeplace.sh start creative
./vibeplace.sh restart creative
./vibeplace.sh status creative
./vibeplace.sh logs creative
./vibeplace.sh setup creative
./vibeplace.sh rebuild creative
./vibeplace.sh backup creative
./vibeplace.sh update creative
./vibeplace.sh staff creative
./vibeplace.sh regions creative
```

Commands that take other words need `--name`:

```sh
./vibeplace.sh promote --name creative YOUR_NAME owner
./vibeplace.sh restore --name creative instances/creative/backups/2026-01-31_041500
./vibeplace.sh run --name creative npx tsx scripts/archive-snapshot.ts --yes
```

`--name` works with every command. Without a name, a command works on the default instance.

## Different rules for each instance

Each instance has its own two settings files:

| Instance | Stack settings | Game settings |
|---|---|---|
| default | `.env` | `app.env` |
| creative | `instances/creative/.env` | `instances/creative/app.env` |

Every setting in [configuration](configuration.md) can differ. Example: a strict public canvas
and a fast creative one.

1. Open `app.env` (the default instance) in a text editor and set:
   ```
   COOLDOWN_MS=30000
   REQUIRE_LINKED_TO_PAINT=true
   ANTIBOT_ENABLED=1
   ALLOW_VPN=false
   ```
2. Open `instances/creative/app.env` and set:
   ```
   COOLDOWN_MS=5000
   REQUIRE_LINKED_TO_PAINT=false
   ANTIBOT_ENABLED=
   ALLOW_VPN=true
   ```
3. Restart both:
   ```sh
   ./vibeplace.sh restart
   ./vibeplace.sh restart creative
   ```

The site name is `BRAND_NAME` in the instance's `.env`. After a change run
`./vibeplace.sh rebuild creative`. The logo in `branding/logo.png` is the same for every
instance.

## Ports

Each instance listens on its own port. The installer offers the first port from 8080 that no
instance and no other program uses, and refuses a port that is taken.

To change a port:

```sh
./vibeplace.sh setup creative
./vibeplace.sh restart creative
```

Automatic HTTPS needs ports 80 and 443, so one instance at most can use it. Give the others a
reverse proxy or a tunnel.

## Domains

Give each public instance its own domain, for example `play.example.com` and
`creative.example.com`. Do not put two instances under one domain: sign-in cookies would mix.

**Your own reverse proxy.** Choose "behind a reverse proxy I already run" in the setup of each
instance. Send each domain to the port of its instance. With Caddy:

```
play.example.com {
	reverse_proxy 127.0.0.1:8080
}
creative.example.com {
	reverse_proxy 127.0.0.1:8081
}
```

The rules for any proxy are in [custom domain](custom-domain.md#behind-your-own-reverse-proxy).

**A tunnel.** Make one tunnel for each instance and give each instance its own token
([Cloudflare Tunnel](cloudflare-tunnel.md)). The service address in the tunnel stays
`front:80` for every instance: each tunnel only sees the instance it belongs to.

## Backups

A backup holds one instance:

```sh
./vibeplace.sh backup creative
```

| Instance | Backup folder |
|---|---|
| default | `backups/<date>_<time>` |
| creative | `instances/creative/backups/<date>_<time>` |

Put a backup back into the instance it came from:

```sh
./vibeplace.sh restore --name creative instances/creative/backups/2026-01-31_041500
```

A backup of another instance is refused, so one site cannot overwrite another by a slip. More:
[backups](backups.md).

## Updating

```sh
./vibeplace.sh update creative     # one instance
./vibeplace.sh update --all        # every instance, one after the other
```

Each instance gets its own backup and its own database upgrade. The new version is downloaded
once, and the build of the second instance reuses the build of the first. If one instance
fails, the others are still updated and the command names the one that failed.

An instance that you did not update keeps running the old version.
The server program is shared by every instance. When a newer one was built for another
instance, `start`, `restart` and `rebuild` first make a backup and upgrade the database of
the instance they act on, so it never runs with a database older than the server.
A server that starts any other way (Docker restarting it, or `docker compose up`) upgrades
its database by itself, without the backup.

## Remove an instance

```sh
./vibeplace.sh remove creative
```

1. It offers a backup. Press Enter to make one.
2. It asks you to type the name of the instance.
3. It deletes the database, the archive and the settings of that instance.

No other instance is touched. The backups in `instances/creative/backups` stay; delete that
folder yourself when you no longer need them.

## What belongs to an instance

| | default | creative |
|---|---|---|
| Settings | `.env`, `app.env` | `instances/creative/.env`, `instances/creative/app.env` |
| Backups | `backups/` | `instances/creative/backups/` |
| Docker project | `vibeplace` | `vibeplace-creative` |
| Containers | `vibeplace-app-1`, `vibeplace-db-1`, ... | `vibeplace-creative-app-1`, `vibeplace-creative-db-1`, ... |
| Volumes (database, archive, event media, share codes) | `vibeplace_db-data`, ... | `vibeplace-creative_db-data`, ... |
| Network | `vibeplace_default` | `vibeplace-creative_default` |
| Images | `vibeplace-app:local`, `vibeplace-share:local` | `vibeplace-app:creative`, `vibeplace-share:creative` |
| Secrets | Made by the installer | Made again for this instance |

The `instances` folder holds secret keys. Keep it private, like `.env`.

Plain Docker commands need the project and the settings file of the instance:

```sh
docker compose -p vibeplace-creative --env-file instances/creative/.env ps
```

## Good to know

- Each instance runs its own server and database, so each one needs its own memory and disk
  space.
- On one computer, `localhost:8080` and `localhost:8081` share the cookies of the browser.
  Signing in to one test site signs you out of the other. Use a private window for the second.
- All instances run from this one folder. Do not copy the folder to make a second site.
- A Git copy ignores the `instances` folder, and a new ZIP does not contain it, so updates
  keep it.
