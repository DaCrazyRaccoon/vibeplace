# Install on Windows

Time: about 20 minutes, most of it waiting.

## 1. Install Docker Desktop

vibeplace runs inside Docker, a free program that keeps the game and its database in their own
boxes ("containers") so nothing else on your PC changes.

1. Download [Docker Desktop](https://www.docker.com/products/docker-desktop/) and install it.
   Keep the default options. Restart Windows if it asks.
2. Start **Docker Desktop** from the Start menu. Accept its terms.
3. Wait until the bottom-left corner of its window says **Engine running**.

If `install.cmd` does not find Docker, it offers to install Docker Desktop for you with
`winget`. After that, restart Windows, start Docker Desktop once and run `install.cmd` again.

## 2. Download vibeplace

Download the ZIP from the repository page (**Code > Download ZIP**) and unzip it, for example
to `C:\vibeplace`. Avoid a folder that OneDrive syncs.

With Git: `git clone https://github.com/DaCrazyRaccoon/vibeplace.git C:\vibeplace`. A Git
copy can update itself later (`vibeplace.cmd update`).

## 3. Run the installer

Double-click **`install.cmd`** in the vibeplace folder. If Windows shows "Windows protected
your PC", choose **More info > Run anyway**: the file is a plain text script that you can open
in Notepad to read.

A window opens and asks:

1. **Name of your site.** Anything you like.
2. **How will people reach your site?** Type `1` for a first try on this PC.
3. **Port.** Press Enter for `8080`.
4. **Home network.** `y` lets phones and other PCs on your Wi-Fi open the site.
5. **Daily snapshot** and **email.** Press Enter for the defaults.

Then it builds the site. The first build downloads about 1 GB and takes 5 to 15 minutes. When
you see **vibeplace is running**, open the address it shows, normally <http://localhost:8080>.

## 4. Make yourself an admin

1. On the site, choose **Sign in > Create account**.
2. Open a terminal in the vibeplace folder: in File Explorer, click the address bar, type `cmd`
   and press Enter.
3. Run `vibeplace.cmd promote YOUR_NAME owner` with the name you just created.
4. Reload the site. Your avatar menu now has **Administration** and **Moderation**.

## City names (optional)

The install ends by asking whether to download city names (GeoNames). They feed the regional
leaderboards and the region shown under the map. You can skip it and add them later, also on a
site that is already running: run `vibeplace.cmd regions`. It asks which list to use:
`cities500` (most places, largest), `cities1000` or `cities5000`.

## Day to day

Double-click `vibeplace.cmd` for a numbered menu: start, stop, restart, backup, update.
Or run these in a terminal in the vibeplace folder ([all commands](commands.md)):

| Command | What it does |
|---|---|
| `vibeplace.cmd stop` | Stop the site |
| `vibeplace.cmd start` | Start it again |
| `vibeplace.cmd logs` | Watch the server log |
| `vibeplace.cmd backup` | Save everything to the `backups` folder |
| `vibeplace.cmd update` | Install a new version |

The site starts by itself when Docker Desktop starts. To have it start with Windows, turn on
**Start Docker Desktop when you sign in** in Docker Desktop's settings. A site you stopped with `stop` stays stopped until `start`.

## Next

- A test site on your PC is reachable only from your PC or home network. To open it to the
  world, see [Cloudflare Tunnel](cloudflare-tunnel.md) (the easy way from home).
- [Branding](branding.md), [staff and roles](staff-and-roles.md), [troubleshooting](troubleshooting.md).
- A second site on the same PC, with other rules: [several instances](instances.md).
