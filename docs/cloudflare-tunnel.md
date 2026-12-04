# Cloudflare Tunnel

A tunnel makes a machine at home reachable under your domain without opening a port on your
router. The machine connects out to Cloudflare; visitors reach Cloudflare; nobody learns your
home address. It is free.

You need a domain whose DNS is managed by Cloudflare (a free Cloudflare account; add the domain
under **Websites** and change the name servers at your registrar as Cloudflare tells you).

## 1. Create the tunnel

1. Open the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com) and go to
   **Networks > Tunnels**.
2. **Create a tunnel**, type **Cloudflared**, and give it a name such as `vibeplace`.
3. Cloudflare shows install commands. You do not need them. Copy only the **token**: the long
   text after `--token` in any of the commands. Treat it like a password.
4. Go to the **Public Hostname** tab of the tunnel and add a hostname:
   - **Subdomain / Domain:** the address of your site, for example `play` + `example.com`.
   - **Service type:** `HTTP`
   - **URL:** `front:80`
5. Save.

## 2. Tell vibeplace

```sh
./vibeplace.sh setup      # choose "My own domain through a Cloudflare Tunnel"
```

Type the domain, and paste the token when asked. To paste it later instead, open `.env` in a
text editor and set `TUNNEL_TOKEN=` to the token. Then:

```sh
./vibeplace.sh restart
```

Open `https://play.example.com`. In the Cloudflare dashboard the tunnel shows **Healthy**.

## What the setup wrote

- `.env`: `COMPOSE_PROFILES=http,tunnel`, `TUNNEL_TOKEN`, `APP_MODE=production`.
- `app.env`: `EXTERNAL_URL=https://…` and `TRUST_PROXY_HEADERS=cloudflare`, so the server reads
  the visitor's address only from the header that Cloudflare sets.

## Good to know

- The `.env` file holds the token. Do not share the file or post it in a support request.
- Cloudflare caches the map tiles for a short time, which is intended.
- If the site answers "502 Bad Gateway", the tunnel works but the app is not ready: run
  `./vibeplace.sh status`.
- The human check ([bot protection](anti-bot.md)) is also a Cloudflare product and uses the
  same account.
