# Configuration

Settings live in two files in the vibeplace folder. The installer writes both; you can edit
them with any text editor. Lines are `NAME=value`. After a change run `./vibeplace.sh restart`
(Windows: `vibeplace.cmd restart`).

Both files hold secrets. Never share them or post them in a support request.

With [several instances](instances.md), each extra instance has its own two files in
`instances/<name>/`, so every setting on this page can differ from one instance to the next.
Restart that instance after a change: `./vibeplace.sh restart <name>`.

## `.env`: the stack

| Setting | Default | Purpose |
|---|---|---|
| `BRAND_NAME` | `vibeplace` | Site name. A change needs `rebuild` ([branding](branding.md)). |
| `APP_MODE` | `production` | `development` = a test site over plain http (no `Secure` cookie, error details in answers). `production` = a public site over HTTPS. |
| `BIND_ADDRESS` | `127.0.0.1` | Where the site's port listens on the machine. `0.0.0.0` = also from the network. Not used with automatic HTTPS. |
| `HTTP_PORT` | `8080` | The site's port on the machine. Not used with automatic HTTPS. |
| `COMPOSE_PROFILES` | `http` | `http` = plain http on the port above (test site, or your own proxy in front). `https` = automatic HTTPS on ports 80 and 443. `http,tunnel` = Cloudflare Tunnel. |
| `SITE_ADDRESS` | `:80` | The domain for automatic HTTPS, otherwise `:80`. |
| `CLIENT_ADDRESS` | `direct` | Where the front proxy takes the visitor's address from: `direct` = the connection, `proxy` = the `X-Forwarded-For` of your own reverse proxy, `cloudflare` = the Cloudflare Tunnel. The installer sets it. A wrong value lets visitors fake their address. |
| `TUNNEL_TOKEN` | empty | Cloudflare Tunnel token. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | empty | Cloudflare Turnstile human check (both or none): at signup, at sign-in, before painting for new or flagged accounts, and before a template share code is made. Use a widget made for this site's domain. |
| `SHARE_SERVICE_ORIGIN` | empty | Empty = template share codes are stored by this stack. An https address = another share service. A change needs `rebuild` ([template sharing](template-sharing.md)). |
| `DB_PASSWORD`, `DB_ROOT_PASSWORD` | made by the installer | Database passwords. The database stores them at its first start; changing the file later does not change the database. |
| `COMPOSE_PROJECT_NAME`, `APP_ENV_FILE`, `APP_IMAGE`, `SHARE_IMAGE` | not set | Only in the `.env` of an extra instance: its Docker project, its `app.env` and its images. The installer writes them. Do not change them. |

## `app.env`: the game server

The installer writes the first block. Add any other setting from the table on its own line.
`./vibeplace.sh setup` keeps the lines you added.

A number that is empty, not a number or below its minimum uses the default.

| Setting | Default | Purpose |
|---|---|---|
| `EXTERNAL_URL` | `""` | Public root URL (`https://play.example.com`). Email links and the cross-site write check use it. |
| `JWT_SECRET` | required | Signs the sessions. The server does not start without it or with the old example value. |
| `EMAIL_ENCRYPTION_KEY` | unset | Encrypts stored emails and recovery-code copies (16 characters or more). Without it, email features are off. Never change it once emails exist; keep it with every backup. |
| `SMTP_HOST` | unset | Mail server. Without it no email is sent: production refuses email linking and verification (HTTP 503), and a reset link goes only by Discord DM. |
| `SMTP_PORT` | `587` | |
| `SMTP_SECURE` | unset | `1` = TLS from the start (port 465). |
| `SMTP_USER`, `SMTP_PASS` | unset | Login for the mail server (both or none). |
| `SMTP_FROM` | set by the installer | Sender address. |
| `TRUST_PROXY_HEADERS` | trusted | Client address from `cf-connecting-ip` / `x-forwarded-for` unless exactly `false`. `cloudflare` = only `cf-connecting-ip` (use it when every request comes through Cloudflare, for example a Cloudflare Tunnel). |
| `ENABLE_RATE_LIMIT` | on | Off only for `false`, `0`, `off` or `no`. |
| `LOGIN_RATE_LIMIT_ATTEMPTS`, `LOGIN_RATE_LIMIT_MS` | `5`, `300000` | Login attempts per window per client address. |
| `SIGNUP_RATE_LIMIT_ATTEMPTS`, `SIGNUP_RATE_LIMIT_MS` | `2`, `3600000` | Signups per window. |
| `PASSWORD_RESET_RATE_LIMIT_ATTEMPTS`, `PASSWORD_RESET_RATE_LIMIT_MS` | `3`, `600000` | Reset requests per window. |
| `PAINT_RATE_LIMIT_ATTEMPTS`, `PAINT_RATE_LIMIT_MS` | `60`, `10000` | Paint requests per window. |
| `MAX_PIXELS_PER_REQUEST` | `10000` | Most pixels in one paint request. |
| `LIVE_MAX_STREAMS` | `5000` | Most open `/live` streams for the whole server (8 per user in any case). |
| `PIXEL_APPEAL_DAYS` | `90` | Days that staff-deleted pixels stay restorable in the recycle bin. |
| `OVERVIEW_TTL_MS` | `3600000` (1 hour) | Safety net only: an overview tile is rebuilt when a native tile below it changes; a tile older than this is rebuilt too. A low value makes the server re-render large parts of the overview again and again. |
| `TICKET_REMIND_HOURS` | `24` | Hours an open ticket can wait before staff get a notification about it, then once a day. `0` = off. |
| `ARCHIVE_INTERVAL_HOURS` | `0` (off) | Hours between two snapshots of the canvas archive. `24` = one a day, just after 00:00 UTC; `168` = one a week. `0` takes none. |
| `ARCHIVE_KEEP_DAYS` | `0` (for ever) | Days a snapshot is kept. Older snapshots, and the tile images only they used, are removed after each new snapshot. The newest one always stays. |
| `COOLDOWN_MS` | `30000` | Time for one charge. Applies to accounts created after you change it. |
| `COOLDOWN_APPLY_TO_ALL` | `false` | `true` = at every start, existing accounts get `COOLDOWN_MS` too (not those on a Discord role cooldown). |
| `EMAIL_VERIFIED_COOLDOWN_MS`, `DISCORD_LINKED_COOLDOWN_MS` | `0`, `0` | Faster charge time for accounts with a verified email or a linked Discord. `0` = off. |
| `QUIET_BOOST_PLAYERS`, `QUIET_BOOST_FACTOR` | `0`, `0.5` | Quiet-server boost: the fewer players online, the faster everyone's charges come back. `QUIET_BOOST_PLAYERS` is the count of players online at which the boost is gone (`0` = off); alone on the server the charge time is multiplied by `QUIET_BOOST_FACTOR`. |
| `STREAK_BOOST_PERCENT`, `STREAK_BOOST_MAX_DAYS` | `0`, `6` | Percent off the charge time per day of a player's daily streak (`0` = off), for at most that many days. |
| `BOOST_FLOOR_MS` | `5000` | The two boosts together never bring a charge time under this. |
| `ACTIVE_COOLDOWN_MS`, `BOOSTER_COOLDOWN_MS`, `SPECIAL_COOLDOWN_MS` | `15000`, `10000`, `5000` | Cooldowns for Discord active members, boosters, special. |
| `COOLDOWN_OVERRIDE_FOR_SPECIAL` | `false` | `true` = everyone gets `SPECIAL_COOLDOWN_MS`. |
| `LEVEL_BASE_PIXEL`, `LEVEL_EXPONENT` | `30`, `0.65` | Level formula. |
| `LEVEL_UP_DROPLETS_REWARD`, `LEVEL_UP_MAX_CHARGES_REWARD`, `PAINTED_DROPLETS_REWARD` | `500`, `2`, `1` | Rewards. |
| `BAN_ON_BANNED_IP` | off | `1` = ban an account that paints from a banned address. |
| `BLOCK_TOR` | off | `1` = refuse Tor (Cloudflare country `T1`) at signup and paint. |
| `ANTIBOT_ENABLED` | off | `1` = anti-bot checks: the paint log (scrambled address, kept `ANTIBOT_LOG_DAYS`), the bot detectors, the staff review queue (Moderation > Bot review), the device cookie and the /48 signup limit. |
| `ANTIBOT_STEPUP` | on | `false` = no human check before painting (signup and sign-in keep it). |
| `ANTIBOT_PAINT_TICKET` | off | `1` = every paint request needs a short-lived signed ticket from `/antibot/ticket` (stops the simplest scripts that only replay the paint call). |
| `ANTIBOT_NEW_ACCOUNT_HOURS` | `24` | Accounts younger than this pass the human check before painting. |
| `ANTIBOT_VERIFY_MINUTES` | `30` | How long a passed check lasts. |
| `ANTIBOT_LOG_DAYS` | `30` | Days the paint log is kept. |
| `ANTIBOT_SIGNUP_48_ATTEMPTS` | `6` | Signups per signup window from one IPv6 /48 (with `ANTIBOT_ENABLED`). |
| `REQUIRE_LINKED_TO_PAINT` | `false` | `true` = only linked accounts can paint. Needs a way to link: email, Discord or the form below. Without one, nobody can paint. |
| `REQUIRE_LINKED_FOR_SOCIAL` | `false` | `true` = chat, friend requests, kudos, new alliances, treasury donations, votes, gallery uploads and pictures need a linked account. Event droplets of other players wait until they link. |
| `EMAIL_ENABLED` | on | `false` = the site never asks for an email address: signup, account page and linking hide it. For servers that cannot send email. |
| `PAINT_AREA` | empty | Painting is only open inside this block of tiles: `left,top,right,bottom`, both ends included. Example: `PAINT_AREA="1100,670,1103,672"`. Empty = the whole map. Admins can paint everywhere. |
| `LINK_FORM_ENABLED` | `false` | `true` = players can link with a form that an admin reviews. For servers without email or a Discord bot. |
| `LINK_FORM_QUESTIONS` | empty | The questions of that form: up to 5, separated by `\|`. Example: `LINK_FORM_QUESTIONS="Who invited you?\|What will you paint?"` |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URL` | unset | Discord account linking. |
| `DISCORD_BOT_TOKEN`, `DISCORD_SERVER_ID`, `DISCORD_ACTIVE_ROLE_IDS`, `DISCORD_BOOSTER_ROLE_IDS` | unset | Discord bot: role cooldowns, reset DMs. |
| `ALLOW_MULTI_ACCOUNT`, `ALLOW_OFFENSIVE_CONTENT`, `ALLOW_EXPLICIT_CONTENT`, `ALLOW_GRIEFING`, `ALLOW_POLITICAL_GRIEFING`, `ALLOW_VPN`, `ALLOW_BOTS` | `false` | Rules on `/login/rules` (`1` or `true` = allowed). |
| `ALLOW_KIND_GRIEFING` | `true` | Rule. |
| `EXTRA_RULES` | unset | Extra rule text. |
| `BRAND_NAME` | from `.env` | Site name in emails and Discord messages. Set in `.env`. |

Set by the stack, do not add them: `NODE_ENV`, `BACKEND_PORT`, `DATABASE_URL`, `ARCHIVE_DIR`,
`EVENT_MEDIA_DIR`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (those two are in `.env`).
`ARCHIVE_DIR` and `EVENT_MEDIA_DIR` are folders on Docker volumes of the instance, so the
canvas snapshots and the event media survive a restart and an update.

## Common changes

**Faster or slower painting.** `COOLDOWN_MS` is the time for one charge in milliseconds
(default 30 seconds). `COOLDOWN_MS=10000` gives a charge every 10 seconds.

**Bigger rewards.** `PAINTED_DROPLETS_REWARD` (droplets per pixel), `LEVEL_UP_DROPLETS_REWARD`,
`LEVEL_UP_MAX_CHARGES_REWARD`.

**Only linked accounts paint.** Set `REQUIRE_LINKED_TO_PAINT=true`. Players then link an
account with an email, with Discord or with the form (`LINK_FORM_ENABLED=true`) before they
paint. `./vibeplace.sh setup` asks about all three and warns when no way to link is set up.

**Painting for everyone, the rest for linked accounts.** Set `REQUIRE_LINKED_FOR_SOCIAL=true` in
`app.env`. It keeps throwaway accounts out of chat, votes and event rewards.

**A server without email.** Set `EMAIL_ENABLED=false` in `app.env`. Nobody is asked for an email
address. A forgotten password can then only be reset by an admin or through the Discord bot.

**A smaller map to paint on.** Click a pixel in the top left corner of the area you want, then one
in the bottom right corner. The first two numbers in the pixel panel are the tile, for example
`[1100, 670]`. Put both together in `app.env`: `PAINT_AREA="1100,670,1103,672"`. The rest of the
map is dimmed and stays visible.

**A private site for friends.** Keep the test mode and share it on your home network, or put a
public site behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/).

**Discord.** `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `DISCORD_REDIRECT_URL`
(`https://<your domain>/discord/callback`) let players link a Discord account. The bot settings
give members of your server shorter cooldowns and send password-reset links by DM.

## What the server does by itself

- **Rate limits** are on. Only `ENABLE_RATE_LIMIT=false` turns them off.
- **Cleanup** runs at start and every hour: expired sessions, and recycle-bin pixels older than
  `PIXEL_APPEAL_DAYS`.
- **Security headers** on every answer, and HSTS in production mode.
- **The database schema** changes only in `install` and `update`, never at a restart.
