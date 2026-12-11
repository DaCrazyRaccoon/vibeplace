# Install on Linux and macOS

Time: about 15 minutes. Tested on Ubuntu 24.04. Any Linux with Docker works.

## What you need

- 2 GB of RAM (4 GB is comfortable; the build is the hungry part), 3 GB of free disk.
- Docker Engine with the Compose plugin, or Docker Desktop on macOS.
- For a public site: a domain name.

## 1. Install Docker

On Ubuntu or Debian, `./install.sh` offers to install Docker with the official script from
get.docker.com. To do it yourself:

```sh
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker $USER
```

Sign out and in again so your user may use Docker. Check with `docker run --rm hello-world`.

On macOS install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it.

## 2. Download and install

```sh
git clone https://github.com/DaCrazyRaccoon/vibeplace.git
cd vibeplace
./install.sh
```

The installer asks:

1. **Name of your site.**
2. **How will people reach your site?**
   - `1` a test site on this machine (plain http, a port of your choice),
   - `2` your own domain with automatic HTTPS: see [custom domain](custom-domain.md),
   - `3` your own domain through a [Cloudflare Tunnel](cloudflare-tunnel.md),
   - `4` behind a reverse proxy you already run.
3. **Domain** or **port**, depending on the choice.
4. **Daily snapshot** and **email** (optional, can be added later).

It then builds the image (5 to 15 minutes the first time), creates the database and starts the
site. It prints the address when the site is ready.

To install without questions (a test site on <http://localhost:8080>): `./install.sh --defaults`.

## 3. Make yourself an admin

Create your account on the site, then:

```sh
./vibeplace.sh promote YOUR_NAME owner
```

## 4. City names (optional)

The install ends by asking whether to download city names (GeoNames). They feed the regional
leaderboards and the region shown under the map. You can skip it and add them later, also on a
site that is already running:

```sh
./vibeplace.sh regions
```

It asks which list to use: `cities500` (most places, largest), `cities1000` or `cities5000`.

## Day to day

```sh
./vibeplace.sh            # a numbered menu: start, stop, restart, backup, update
./vibeplace.sh stop       # stop the site, data stays
./vibeplace.sh start      # start it again
./vibeplace.sh status     # what is running
./vibeplace.sh logs       # follow the server log
./vibeplace.sh backup     # save database, archive and settings to ./backups
./vibeplace.sh update     # new version: backup, build, database upgrade, restart
```

All commands: [commands.md](commands.md). The containers restart by themselves after a reboot
as long as the Docker service starts at boot (`sudo systemctl enable docker`). A site you stopped with `stop` stays stopped until `start`.

Tested with Docker 20.10 and Compose 2.3 (2022) up to the current versions, from Docker's own
packages and from Ubuntu's (`docker.io` with `docker-compose-v2`).

## Next

[Security checklist](security.md), [branding](branding.md), [staff and roles](staff-and-roles.md),
[backups](backups.md), [a second site on the same machine](instances.md).
