# Bot protection

Three layers, all optional. Start with rate limits (already on), add the human check when the
site is public, turn on the detectors when bots show up.

## 1. Rate limits (on by default)

Limits per visitor address for sign-in, sign-up, password reset and painting. The values are in
[configuration](configuration.md) (`*_RATE_LIMIT_*`). They need the real visitor address, so
`TRUST_PROXY_HEADERS` must match your setup; the installer sets it.

## 2. The human check (Cloudflare Turnstile)

A small checkbox-style check at sign-up and sign-in, before painting for new or flagged
accounts, and before a template share code is made. Free.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com) open **Turnstile** and add a
   widget for your site's domain. Mode: Managed.
2. Copy the **site key** and the **secret key** into `.env`:
   ```
   TURNSTILE_SITE_KEY=...
   TURNSTILE_SECRET_KEY=...
   ```
3. `./vibeplace.sh restart`.

A widget works only on the domain it was made for. For a test site on `localhost`, add
`localhost` to the widget's domains.

## 3. Bot detectors

```
ANTIBOT_ENABLED=1
```

The server then keeps a paint log for 30 days and looks for four patterns every 10 minutes: a
machine rhythm (same-size paints at a fixed pace), probe-then-paint, rings of accounts that take
turns on the same tiles from one connection or device, and sign-up farms.

- **Nothing is punished automatically.** A flagged account must pass the human check before
  painting, and staff see the flag under **Moderation > Bot review**, where they clear it or
  act with the normal tools.
- The log keeps a scrambled address, never the address itself.
- Tuning: `ANTIBOT_NEW_ACCOUNT_HOURS`, `ANTIBOT_VERIFY_MINUTES`, `ANTIBOT_LOG_DAYS`,
  `ANTIBOT_PAINT_TICKET` ([configuration](configuration.md)).

## Other switches

- `BLOCK_TOR=1` refuses Tor at sign-up and paint (needs Cloudflare in front).
- `BAN_ON_BANNED_IP=1` bans an account that paints from a banned address.
