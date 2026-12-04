# Your own domain

Three ways to put the site on a domain such as `play.example.com`. Pick one.

| Way | Good for | Open ports |
|---|---|---|
| [Automatic HTTPS](#automatic-https-caddy) | A server with a public IP address (a VPS) | 80 and 443 |
| [Cloudflare Tunnel](cloudflare-tunnel.md) | A machine at home or behind a firewall | none |
| [Your own reverse proxy](#behind-your-own-reverse-proxy) | You already run nginx, Caddy or Traefik | yours |

## Automatic HTTPS (Caddy)

The stack includes [Caddy](https://caddyserver.com), a web server that gets a free certificate
for your domain and renews it by itself.

1. **Point the domain at the server.** At your DNS provider, add an `A` record for the name
   (for example `play`) with the server's public IPv4 address. Add an `AAAA` record if the
   server has IPv6. Wait until `ping play.example.com` shows the right address.
2. **Open ports 80 and 443** in the firewall of the server and of the hosting provider:
   `sudo ufw allow 80,443/tcp && sudo ufw allow 443/udp`.
3. **Run the setup** and choose option 2:
   ```sh
   ./vibeplace.sh setup      # "My own domain, this machine is reachable from the internet"
   ./vibeplace.sh restart
   ```
4. Open `https://play.example.com`. The first load can take a minute while Caddy gets the
   certificate. `docker compose logs front-https` shows its progress.

What the setup wrote: `COMPOSE_PROFILES=https` and `SITE_ADDRESS` (the domain) in `.env`,
`EXTERNAL_URL=https://…` and `TRUST_PROXY_HEADERS=true` in `app.env`, `APP_MODE=production`.

To change the domain later, run the setup again with the new name and restart.

**With Cloudflare in front** (orange cloud on the DNS record): set the SSL mode to
**Full (strict)** in Cloudflare, `CLIENT_ADDRESS=cloudflare` in `.env` and
`TRUST_PROXY_HEADERS=cloudflare` in `app.env`, then restart. You must also allow ports 80 and
443 only from [Cloudflare's address ranges](https://www.cloudflare.com/ips/): otherwise a
visitor who reaches the server directly can fake any address. A tunnel avoids that step.

## Behind your own reverse proxy

Choose option 4 in the setup. The site then listens on `127.0.0.1:<port>` (default 8080) and
expects your proxy to add HTTPS. Send everything to that one port: the game and the template
share codes are both behind it.

Caddy:

```
play.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

nginx:

```nginx
server {
	server_name play.example.com;
	listen 443 ssl http2;
	# ssl_certificate ... (certbot)
	client_max_body_size 12m;
	location / {
		proxy_pass http://127.0.0.1:8080;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $remote_addr;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_http_version 1.1;
		proxy_buffering off;        # /live is an event stream
		proxy_read_timeout 1h;
	}
}
```

Rules for any proxy:

- Send the real visitor address in `X-Forwarded-For`, as in the example. Bans and rate limits
  use it. The stack reads the last address your proxy added, so a value that a visitor sent
  is not taken.
- Do not buffer `/live`.
- Keep the `Host` header.

## Why a public site needs HTTPS

With a domain the site runs in production mode: the sign-in cookie is marked `Secure`, so
browsers send it only over HTTPS. Over plain http nobody can stay signed in. The test mode
(option 1) is the only one meant for plain http.
