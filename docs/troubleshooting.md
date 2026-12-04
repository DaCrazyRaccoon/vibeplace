# Troubleshooting

First look at what runs and what the server says:

```sh
./vibeplace.sh status
./vibeplace.sh logs
```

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
**Administration > Users**.

## The database

**The site does not start after I edited `.env`.** The database keeps the passwords from its
first start. Put the old `DB_PASSWORD` and `DB_ROOT_PASSWORD` back (a backup folder has them).

**Start over with an empty canvas.** `./vibeplace.sh uninstall`, then install again. This
deletes every account and pixel.

## Asking for help

Open an issue with: your operating system, the setup (test, domain, tunnel or proxy), what you
did, and the last lines of `./vibeplace.sh logs`. Remove passwords, keys and tokens first.
