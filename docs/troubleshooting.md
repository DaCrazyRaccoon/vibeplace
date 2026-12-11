# Troubleshooting

First look at what runs and what the server says:

```sh
./vibeplace.sh status
./vibeplace.sh logs
```

## Error codes

When something stops the installer or a command, it says what happened, why, and what to do,
and ends with a code. The same information, by code:

| Code | Meaning | What to do |
|---|---|---|
| `VP-FILES` | Files of vibeplace are missing: a broken download, or `install.cmd` was started inside the ZIP. | Download again, extract the whole archive, start the installer from the extracted folder. |
| `VP-DOCKER-MISSING` | Docker is not installed. | Windows and macOS: install Docker Desktop. Linux: `./install.sh` offers to install it. |
| `VP-DOCKER-STOPPED` | Docker is installed but does not answer. | Windows: the installer starts Docker Desktop for you; if it still fails, open Docker Desktop and answer what it asks. Linux: `sudo systemctl start docker`. |
| `VP-DOCKER-PERMISSION` | Linux: your user is not in the `docker` group. | `sudo usermod -aG docker $USER`, sign out and in again. |
| `VP-COMPOSE-MISSING` | Docker has no Compose version 2. | Ubuntu or Debian: `sudo apt-get install docker-compose-plugin` (Docker from the Ubuntu store: `docker-compose-v2`). Windows: update Docker Desktop. |
| `VP-DOCKER-OLD` | Docker is older than 20.10, or Compose older than 2. | Update Docker. |
| `VP-WINDOWS-CONTAINERS` | Docker Desktop is in Windows container mode. | Right-click the Docker icon, **Switch to Linux containers**. |
| `VP-OTHER-FOLDER` | vibeplace is already installed from another folder on this machine. | Use that folder, or uninstall there first. |
| `VP-SETTINGS-LOST` | The database of an earlier install exists but `.env` is gone. | Put `.env` and `app.env` back from a backup folder, or `uninstall` to start fresh. |
| `VP-SETUP` | The setup questions did not finish. | Run it again. Move vibeplace out of a read-only or protected folder. |
| `VP-PORT` | A port the site needs is used by another program or by another instance. | Stop that program, or run `setup` and pick another port. With automatic HTTPS the ports are 80 and 443. |
| `VP-NETWORK` | A download failed. | Check the internet connection and run it again. "too many requests" from Docker Hub: wait an hour. |
| `VP-DISK` | Less than 1.5 GB of disk left for Docker. | Free space (`docker system prune`), run it again. |
| `VP-MEMORY` | Docker has less than 2 GB of memory. | Windows and macOS: Docker Desktop > Settings > Resources. Linux: add swap (below). |
| `VP-FOLDER` | Windows: Docker cannot read the folder. | Move vibeplace to a normal folder such as Documents or Downloads. |
| `VP-BUILD` | The build stopped for another reason. | Run it again: it continues where it stopped. The first line with `ERROR` names the step. |
| `VP-DATABASE` | The database did not start or answer. | Wait a minute, run it again; `docker compose logs db` shows why. |
| `VP-DATABASE-PASSWORD` | `.env` holds other passwords than the database was created with. | Put the original `.env` back. |
| `VP-DATABASE-UPGRADE` | An upgrade of the database stopped half-way on a site with accounts. | Restore the last backup, then update again. |
| `VP-START` | The site did not report ready within 3 minutes. | The last log lines are shown; `logs` shows all. |

An install that was closed or lost power half-way is safe to start again: the questions show
your earlier answers, the build continues where it stopped, and a database that was only
half created (nobody had an account yet) is created again by itself. Ctrl+C is safe at any
moment.

One machine runs one vibeplace folder. Moving or renaming the folder is fine: start it from the
new place. A second copy of the folder next to the first is refused (`VP-OTHER-FOLDER`). For a
second site, make an instance in the same folder: [several instances](instances.md).

## Installing

**"Docker is not installed" / "not running".** Install Docker and start it. On Windows, open
Docker Desktop and wait for **Engine running**. On Linux: `sudo systemctl start docker`.

**"permission denied ... docker.sock" (Linux).** Your user may not use Docker yet:
`sudo usermod -aG docker $USER`, then sign out and in again.

**The build stops with "Killed" or the machine freezes.** Not enough memory. The build needs
about 2 GB free. Close other programs, or add swap on a small server:
`sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`.

**"port is already allocated".** Another program uses the port. Run `./vibeplace.sh setup`,
pick another port (for example 8090), then `./vibeplace.sh start`. With automatic HTTPS the
ports are 80 and 443: stop the other web server.

**Windows: "running scripts is disabled" or the window closes at once.** Start `install.cmd`,
not the `.ps1` file. Run it from a normal folder, not from inside the ZIP.

**Windows: Docker Desktop asks for WSL.** Accept. If it fails, run `wsl --install` in an
administrator terminal and restart.

## Running

**I cannot stay signed in.** The site is in production mode but you opened it over plain http.
Use the https address, or switch to test mode with `./vibeplace.sh setup` (option 1).

**"Cross-site request refused" when I sign in.** The page was opened under a different address
than the server knows, usually through a proxy that changes the `Host` header. Keep the `Host`
header in the proxy and set `EXTERNAL_URL` in `app.env` to the public address.

**The map is empty or grey.** The base map comes from tiles.openfreemap.org. Check that the
visitor's network reaches it. The pixel canvas itself is served by your server.

**Everyone has the same address in the logs, or one ban hits everybody.**
`CLIENT_ADDRESS` or `TRUST_PROXY_HEADERS` does not match the setup: run the setup again
([security](security.md)).

**The region under the map says nothing, regional leaderboards are empty.** City names are an
optional download: `./vibeplace.sh regions`.

**No certificate with automatic HTTPS.** The domain must point at this machine and ports 80 and
443 must be open from the internet. `docker compose logs front-https` names the reason.

**Cloudflare shows 502 or 1033.** 502: the app is not healthy, see the logs. 1033: the tunnel
is not connected, check `TUNNEL_TOKEN` in `.env` and `docker compose logs cloudflared`.

**No email arrives.** See [email](email.md#test-it).

**Share codes of templates do not work.** `docker compose logs share` names the reason. Behind
your own proxy, send every path to the site's port ([template sharing](template-sharing.md)).

**I forgot my admin password.** Promote a second account to admin from the terminal
(`./vibeplace.sh promote OTHER_NAME admin`) and reset the first one under
**Administration > Users**. For the owner account, admins cannot start the reset: use
**Forgot password** with your verified email, or make yourself an admin for a moment
(`./vibeplace.sh promote YOUR_NAME admin`), reset, then `promote YOUR_NAME owner` again.

## The database

**The site does not start after I edited `.env`.** The database keeps the passwords from its
first start. Put the old `DB_PASSWORD` and `DB_ROOT_PASSWORD` back (a backup folder has them).

**Start over with an empty canvas.** `./vibeplace.sh uninstall`, then install again. This
deletes every account and pixel.

## Several instances

**The command changed the wrong site.** Without a name, a command works on the default
instance. Name the other one: `./vibeplace.sh restart creative`. `./vibeplace.sh list` shows
the names.

**"Port ... belongs to the instance ...".** Two instances cannot share a port. Run
`./vibeplace.sh setup <name>` and take the port it offers.

**Signing in to one test site signs me out of the other.** `localhost:8080` and
`localhost:8081` share the cookies of the browser. Use a private window for the second site.

## Asking for help

Open an issue with: your operating system, the setup (test, domain, tunnel or proxy), what you
did, and the last lines of `./vibeplace.sh logs`. Remove passwords, keys and tokens first.
