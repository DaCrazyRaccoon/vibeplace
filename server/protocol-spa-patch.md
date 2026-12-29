# Protocol — routes added by the SPA patch

`protocol.md` documents the upstream openplace/Wplace protocol. This file covers the routes that
`openplace-backend-spa.patch` adds on top of it: appeals, game events, the live stream, account
security, the moderation log, the pixel recycle bin and a few map helpers, and the upstream routes
whose answers the patch changed ("Changed upstream routes" below). Everything else in
`protocol.md` still applies unchanged.

Conventions used here:

- **Auth** — `public` (no session), `session` (`j` cookie), `staff` (session + role `moderator`,
  `admin` or `owner`; a banned or timed-out staff account gets `403`), `admin`
  (session + role `admin` or `owner`, not suspended).
- **Owner** `owner` has every admin right and is set by the operator only, never through the API.
  A route that changes an account (role, name, email, droplets, pictures, pixels, recovery code,
  password reset, ban, timeout, or the name and leader of an alliance the owner leads) answers
  `403` `The owner cannot be changed by other staff` when the target is the owner and the caller
  is not. Lookups, staff notes and notifications stay open to admins.
- Errors follow the shape in `protocol.md` (`{ "error": …, "status": … }`); `400` for a malformed
  body, `401` without a session, `403` for the wrong role, `404` for an unknown id. Older routes
  keep their own shapes (for example `{ "err", "suspension" }` for a refused paint and `{}` or
  `{ "success": true }` for success); new routes use `{ "error", "status" }` for errors.
- Times are ISO-8601 UTC strings. Pixel coordinates are `tileX`/`tileY` (0–2047) plus `x`/`y`
  (0–999) unless a route says "global pixels" (`tileX * 1000 + x`).

## Map

| Route | Auth | Purpose |
|---|---|---|
| `GET /:season/region/:tileX/:tileY?x&y` | public | Region of one pixel only: `{ region: { id, cityId, name, number, countryId, flagId } }`. KD-tree lookup, no database read. Answers `Cache-Control: public, max-age=3600` — a region never changes. |
| `GET /region/points` | public | `{ points: [[lat, lng], …] }`: every region site. The map draws the region borders as the Voronoi diagram of these points. `Cache-Control: public, max-age=86400`. |
| `GET /files/:season/overview/:level/:x/:y.png` | public | Zoomed-out overview tile. A tile that is being rendered again for longer than `OVERVIEW_WAIT_MS` (300 ms) answers its previous image with `Cache-Control: public, max-age=5`. `level` 1–7; one tile covers 2^level × 2^level native tiles. A pixel is painted when any world pixel of its block is painted, in the average colour of the block's painted pixels (so the image is not limited to palette colours). Built from the native tile PNGs and cached (`OverviewTile`); a paint or redraw marks every tile above it stale, and a stale tile renders again at its next request (`OVERVIEW_TTL_MS`, 1 hour by default, is only a safety net). `Cache-Control: public, max-age=60`, `ETag` and `Last-Modified`; a matching `If-None-Match` (or, without it, `If-Modified-Since`) answers `304`. |
| `GET /heatmap?window=1h\|24h\|7d` | public | Where painting happened in the last hour, day (default) or week, for the map's activity layer: `{ window, generatedAt, cellSize, max, total, cells }`. A cell is `cellSize` (100) x 100 canvas pixels, 10 x 10 per tile; `cells` is `[[cellX, cellY, pixels], …]`, strongest first, at most 4000, with `cellX = floor(globalX / cellSize)`. `max` is the strongest cell, `total` every pixel painted in the window (cells past the cap included). Summed from `PaintEvent` (written only with `ANTIBOT_ENABLED`, so empty when the paint log is off); a paint request counts in the cell under the centre of its bounding box. Totals only: no account, address or painter count. Kept in memory per window (1h: 60 s, 24h: 5 min, 7d: 15 min) and sent with `Cache-Control: public, max-age=` the same time, so a Cloudflare cache rule for `/heatmap` can serve it. `400` for another `window`; 30 requests a minute per address, then `429`. |
| `GET /archive/snapshots` | public | `{ snapshots: [{ id, takenAt, tiles }] }`, oldest first: the snapshots of the canvas archive. `id` is the UTC minute of the snapshot, `YYYYMMDD-HHmm`. `Cache-Control: public, max-age=60`. |
| `GET /files/:season/archive/:id/tiles/:x/:y.png` | public | Native tile of snapshot `id`. A transparent tile where the snapshot has no image; `404` for an unknown snapshot. `Cache-Control: public, max-age=31536000, immutable`: a snapshot never changes. |
| `GET /files/:season/archive/:id/overview/:level/:x/:y.png` | public | Overview tile of snapshot `id`, same rules. `level` 1–11: levels 8–11 exist only in the archive, level 11 is one tile for the whole world. |

## Account security

| Route | Auth | Body / query | Purpose |
|---|---|---|---|
| `POST /me/email` | session | `{ email }` | Link an email address, once (staff change it after that). Stored AES-256-GCM encrypted with `EMAIL_ENCRYPTION_KEY`, plus a lookup hash. Sends a verification link. Rejects disposable domains and addresses already linked to another account (`409`). 5 attempts per hour per account. `503` without `EMAIL_ENCRYPTION_KEY`, and in production without SMTP. |
| `POST /me/email/unlink` | session | — | Always `403`: players cannot remove or change their address; staff do it (`/admin/users/set-email`). |
| `POST /me/email/verify` | public | `{ token }` | Confirm an address from the emailed link (24 h). |
| `POST /me/email/resend-verification` | session | — | Send the link again. Throttled to one request per 60 s per account (`429` otherwise). |
| `POST /me/update` | session | `{ name?, showLastPixel?, discord? }` | `name` is the display name (the nickname; not unique). Display name rule: after trimming, the login name pattern `^[\w-]{3,16}$` (3 to 16 letters, digits, `_` or `-`) and the login name word filter. `400 "The display name must be 3 to 16 letters, digits, _ or -"`; `400 "Username contains offensive words"`. Only a changed name is checked: a name stored before this rule stays, and sending it back unchanged with other settings is accepted. A banned account gets `403 "Suspended accounts cannot change their name"` for a changed name. |
| `DELETE /me/sessions` | session | — | Sign out every session of the account, the current one included. |
| `DELETE /me` | session | `{ confirmText }` | Delete the account: role becomes `deleted`, sessions, tokens and profile pictures are dropped, email, hashes, recovery secrets, IPs and picture are cleared, the alliance is left (the longest-standing member takes over, or an empty alliance is removed). `confirmText` must equal the account's nickname exactly as typed, or its login name when it never set a nickname. |
| `POST /auth/request-password-reset` | public | `{ email }` or `{ username }` | Self-service reset. The link goes to the account's **verified** address when SMTP can send it; otherwise by Discord DM to a linked Discord account (the bot must run; this also works in production without SMTP). An account with neither channel gets nothing. A banned account may reset (it signs in to appeal); `deleted` and `disabled` accounts get nothing. The answer is always `{ success: true }`, whether or not the account exists. In development without SMTP the link of a verified address is logged; production never logs a link. |
| `POST /auth/reset-password` | public | `{ token, password }` | Set a new password (8 characters minimum, one-hour token). |

## Appeals

A suspended player may appeal once per suspension; `User.suspendedAt` marks when the current one
began.

| Route | Auth | Body / query | Purpose |
|---|---|---|---|
| `GET /appeal/eligibility` | session | — | Whether this account may appeal now, and why not. |
| `POST /appeal` | session | `{ message }` | File the appeal for the current suspension (10–2000 characters; one pending appeal at a time). |
| `GET /appeal/mine` | session | — | This account's appeals with their decisions. |
| `GET /appeal?status=` | staff | `status` = `pending` (default), `approved`, `rejected` or `all` | Appeal queue. |
| `GET /appeal/pending-count` | staff | — | Badge counter: `{ count }`. |
| `POST /appeal/claim` | staff | `{ count? }` (1–10, default 1) | Claim the oldest unclaimed pending appeals for 15 minutes. One appeal goes to one staff member; the claim is advisory (resolve does not check it). |
| `POST /appeal/:id/resolve` | staff | `{ decision, reviewNote? }` | `decision` `approved` lifts the appealed ban or timeout, and only that one (a lifted ban restores the pixels it wiped, in the background); it answers `409` when the suspension changed after the appeal was sent. `rejected` records the note and is final for that suspension. Nobody resolves their own appeal; the appeal of a staff member, or of a ban that an admin issued, needs an admin. Of two parallel resolutions one wins; the other gets `409`. |

## Game events

| Route | Auth | Body | Purpose |
|---|---|---|---|
| `GET /event/active` | public | — | `{ events: [{ id, title, message, tiles, locationLat, locationLng, templateCode, rewardDroplets, lowerCooldown, cooldownMs, startsAt, endsAt }] }`: the running events. `cooldownMs` is the recharge while `lowerCooldown` is on (2000 unless the admin chose another). The server keeps the list 15 s; `Cache-Control: public, max-age=30`. |
| `GET /admin/game-events` | admin | — | The newest 50 events, with their tiles and, once settled, their payouts. |
| `POST /admin/game-events` | admin | `{ title, message?, tiles, endsAt, rewardDroplets, templateCode?, lowerCooldown?, cooldownMs? }` | Create an event over 1–100 game tiles (`tiles: [{ x, y }]`) that ends at the future time `endsAt`. `rewardDroplets` 0–100,000,000 is split by pixels painted in the event tiles; `lowerCooldown: true` sets everyone's recharge to `cooldownMs` while it runs (whole seconds, 1000 to 30000; 2000 when left out; never slower than a player's own recharge). Every player gets a broadcast with the event location. |
| `POST /admin/game-events/:id/end` | admin | `{ rewards?: false }` | End it now. With `rewards: false` nothing is paid (no pool, bonus or prizes; what a typed event already paid stays), the payout record carries `noRewards: true` and players get one "ended by the staff" notice. Settlement is atomic (claimed with `endedAt: null`, payouts and the payout record in one transaction), so the 30-second sweep and this route can never pay twice. |
| `POST /admin/game-events/:id/edit` | admin | any of `{ title, message, endsAt, rewardDroplets, lowerCooldown, cooldownMs, templateCode, stopRewards, prize, participation }` | Change a running event. `templateCode` only on classic and mosaic; `stopRewards` (one pool per stop, in order) only on tour and tile build, and a completed stop keeps its pool; `prize` and `participation` only on clash. The event area and template cannot change. The "Event started" notice is rewritten to match. |
| `GET /event/active` (event types) | public | — | Each event also has `type` (`classic`, `mosaic`, `tour`, `tilebuild`, `clash`, `treasure`), `activeTiles` (tiles with a template to paint now) and `play` (the type's progress: percent and milestones, the open stop, team scores, or clues). Later tour stops and unfound treasure spots are not sent. |
| `GET /event/mine` | player | — | `{ events: [{ id, team, teamColorId, teamColors, teamName, droplets }] }`: the caller's team and earnings in each running event. `teamColors` is every colour the caller may paint in a colour clash area (`teamColorId` is the main one); both are `null` outside a clash team. |
| `POST /event/:id/join` | player | — | Join a colour clash. The server picks the smallest team. `{ success, team, teamColorId, teamColors, teamName }`. |
| Colour clash team palettes | — | — | A clash team has a palette of 1 to 3 colours; a pixel in any of them scores for the team, counts for a member's minimum and may be painted by its members in the area (owned or not). Other colours are refused there: `400 Only your team colours can be painted in the colour clash area.` No colour may be in two teams. On create, each entry of `config.teams` is `{ preset }` (one of `red` 6/7/33, `yellow` 9/10/11, `green` 12/13/14, `teal` 15/16/17, `blue` 18/19/20, `indigo` 21/22/46, `purple` 23/24/25, `pink` 26/27/28, `brown` 29/30/31, `gray` 2/3/4), `{ colors: [..] }` or, as before, `{ colorId }` (a one-colour palette). The stored team is `{ colorId, colors, name }`; a clash stored before palettes has `{ colorId }` only and is read as a one-colour palette (no migration). In `play.teams` of `GET /event/active` each team is `{ colorId, colors, name, score, size }`. |
| `GET /event/:id/template/:stop/:tileX/:tileY` | public | — | PNG of one template tile of a running event. 404 for a stop that is not open yet. |
| `POST /admin/game-events/targets?uploadId&stop&tileX&tileY` | admin | deflated 1000x1000 colour id grid (`application/octet-stream`) | Stage one template tile for an event about to be created. Unused uploads are dropped after a day. |
| `POST /admin/game-events` (event types) | admin | adds `type?`, `config?`, `uploadId?` | `config` holds the type's settings (milestones, stops, teams and prizes, or treasure spots). `uploadId` names the staged template of a mosaic, tour or tile build. Without `type` the event is classic, as before. A stop of a tour or tile build may carry a `templateCode`. A tour or tile build starts at its first stop that is not painted yet (400 `This template is already painted on the canvas` when all are). A tile build keeps one notice: its start notice moves to each tile that opens (place, share code, last line `Tile N of M is open now.`, unread again). When an event ends, its broadcasts (`eventId`) are deleted. |
| Share codes made by the server | admin | env `TEMPLATE_SHARE_KEY` (32+ characters, the share service's `ADMIN_SHARE_KEY`), optional `TEMPLATE_SHARE_ORIGIN` | With the key set, `POST /admin/game-events` makes the missing template share codes itself after the event is saved (one for a mosaic, one per open stop of a tour or tile build) by sending the template to the share service with header `X-Share-Key`, and answers `shareCodes: { made, wanted }` for the codes it waited for: the mosaic's, or the first open stop's. The codes of later stops are made after the answer and saved as they arrive. A code that fails is left out; the event still starts. `GET /admin/game-events` answers `shareCodes: "server"` or `"browser"` so the admin page knows who makes them. |

## Live stream

| Route | Auth | Purpose |
|---|---|---|
| `GET /live` | session | Server-sent events. Every client receives `notification` and `suspension` signals; staff sessions also receive `ticket` and `appeal`. The staff flag is read from the database, not from the token, and is checked again for each staff signal. Clients refetch what a signal names; no payload is sent. At most 8 streams per account (the oldest closes) and `LIVE_MAX_STREAMS` (default 5000) in total (`503` above it). |

## Moderation log

Every staff action is recorded (`ModerationLog`): actor, action, target, details and an optional
PNG image (a preview of the affected pixels).

| Route | Auth | Query | Purpose |
|---|---|---|---|
| `GET /admin/moderation-logs` | admin | `page`, `limit`, `action`, `actorId`, `targetUserId` | Paged log. 32 action values exist (ban, unban, timeout, wipe-user, area-wipe, erase, restore-batch, restore-user, purge, event-end, …; `ModerationAction` in `src/services/moderation-log.ts`). |
| `GET /admin/moderation-logs/:id/image` | admin | — | The PNG of one entry, or 404. |

## Pixel recycle bin

Staff deletions move pixels to `DeletedPixel` for the appeal window (`PIXEL_APPEAL_DAYS`, default
90) instead of removing them. A wipe writes one `DeletionBatch` summary row (cause, staff member,
times, count, bounding box). Expired rows are purged hourly and cannot be recovered afterwards.
Long operations report progress under a caller-supplied `opId`.

A moderator acts on players only: staff targets need an admin, and a moderator's area wipe keeps
the pixels that staff painted there (`keptStaffPixels` in the answer).

| Route | Auth | Body / query | Purpose |
|---|---|---|---|
| `POST /moderator/pixels/wipe-user` | staff | `{ userId, opId? }` | Move every pixel of one player to the bin. |
| `POST /moderator/pixels/clear-area` | staff | `{ season, x0, y0, x1, y1, userIds? }` | Move an area (global pixels) to the bin, or only the pixels of `userIds` (1–100 ids) in it. At most 1,000,000 pixels and at most 4 × 4 tiles: a larger span answers `400` with `Area spans too many tiles (W × H; max 4 × 4 tiles)`, where W and H count the tiles the rectangle touches. |
| `POST /moderator/pixels/area-painters` | staff | `{ season, x0, y0, x1, y1 }` | `{ painters: [{ userId, name, banned, count }] }` for the area. Same limits and `400` answers as `clear-area`. |
| `POST /moderator/pixels/area-pixels` | staff | `{ season, x0, y0, x1, y1, userIds }` (1–1000 ids) | `{ painters: [{ userId, xy }], count, truncated }`: where those painters have live pixels in the area. `xy` is a flat `[dx, dy, dx, dy, …]` list of offsets from `(x0, y0)`. At most 250,000 pixels an answer; `truncated` is true when the area holds more. Same limits and `400` answers as `clear-area`. |
| `GET /moderator/pixels/deletions?userId` | staff | `userId` optional | `{ batches, appealDays }`: recent batches with cause, staff name, count, top painters, bounding box and expiry. |
| `GET /moderator/pixels/batch-preview?batchId` | staff | `batchId` | PNG preview of one batch. |
| `POST /moderator/pixels/restore` | staff | `{ batchId, opId? }` | Restore one batch; coordinates repainted since stay as they are. A moderator cannot restore an admin's `erase` batch or the ban batch of a player who is still banned. |
| `POST /moderator/pixels/restore-user` | staff | `{ userId, opId? }` | Restore the player's `ban` and `user-wipe` batches that are still in the bin. |
| `GET /moderator/pixels/progress?opId` | staff | `opId` | `{ done, total, finished }` for a running wipe or restore. |
| `GET /moderator/:season/pixel/:tileX/:tileY` | public | — | Redirect to `/:season/pixel/:tileX/:tileY` with the same query (legacy path). |
| `GET /moderator/pixel-area/:season/:tileX/:tileY?x0&y0&x1&y1` | staff | `x0`–`y1`: 0–999 inside the tile | `application/octet-stream`: one little-endian uint32 painter id per pixel of the rectangle, row by row (0 = not painted). |

## Staff tools

| Route | Auth | Body / query | Purpose |
|---|---|---|---|
| `GET /moderator/tickets/browse` | staff | `page`, `limit` (1–100, default 20), `status` (`all`, `open`, `closed`), `resolution`, `reason`, `reportedUserId` | Unified ticket browser with each reported player's recycle-bin state. |
| `GET /moderator/users/profile` | staff | `userId` | `{ userId, loginName, nickname, displayName, picture, banned, timedOut, role, pictures: [{ id, url, deleted }] }`. |
| `POST /moderator/users/punish` | staff | `{ userId, action, reason?, opId? }` | `timeout` (3 days) or `ban`; a ban wipes the pixels in the background. Admins cannot be punished; staff accounts need an admin. |
| `POST /moderator/users/pfp/delete`, `/pfp/restore` | staff | `{ pictureId }` | Hide or restore one saved profile picture (a hidden picture in use is also removed from the profile). |
| `POST /moderator/users/reset-pfp`, `/reset-name` | staff | `{ userId }` | Reset the picture, or set the nickname to `user<id>`. |
| `POST /admin/users/set-role` | admin | `{ userId, role }` | `user`, `moderator`, `admin`. Not on the own account. `owner` answers `403` for everyone; so does any change of the owner's role. |
| `POST /admin/users/set-name` | admin | `{ userId, name }` | Set the player's nickname (the display name; not unique). The display name rule of `POST /me/update` applies to every name set here, with the same two `400` answers. The login name does not change. |
| `POST /admin/users/set-login-name` | admin | `{ userId, name }` | Set the name the player signs in with. The sign-up rules apply (3–16 characters, letters, digits, `_` and `-`) plus the word filter. `409` when another account has the name, `400` for a closed account or an unchanged name, `403` for the owner unless the owner asks. The player gets a notice with the old and the new name; sessions stay valid. Logged as `login-name-set` with both names. `GET /admin/users` carries the current one as `login_name`, and `email_verified` (true once the player clicked the link sent to their address). |
| `POST /admin/users/set-email` | admin | `{ userId, email }` | Set a player's address; a new address gets a verification link and counts only after the player clicks it. An empty `email` clears it. `503` without `EMAIL_ENCRYPTION_KEY`, and in production without SMTP; `409` when another account has the address. |
| `POST /admin/users/verify-recovery-code` | admin | `{ userId, code }` | Check the recovery code a player supplied in a ticket: `{ match, hasCode }`. |
| `POST /admin/users/send-password-reset` | admin | `{ userId }` | Issue a reset. Delivery: the verified email when SMTP works, else a Discord DM, else (development and tests only) an in-app notification; the answer's `delivery` is `email`, `discord`, `notification` or `manual`, and a `manual` answer carries the `url` for the admin to pass on. |
| `POST /admin/notifications` | admin | `{ target, userId?, icon, title, message }` | `target` `user` (with `userId`) or `all` (a broadcast). `icon`: `info`, `warning`, `maintenance`, `moderation` or `gift`; `title` up to 120 and `message` up to 4000 characters. |
| `POST /admin/alliances/rename` | admin | `{ allianceId, name }` | Rename an alliance (1–16 characters, word filter; `409` when the name is taken). |
| `GET /admin/users/search?q=` | admin | - | Players whose login name or display name matches `q` (2 to 32 characters): `{ results: [{ id, name, login_name, role, banned, timeout_until, pixels_painted }] }`, 20 at most; exact matches first, then names that start with `q`, then names that contain it, most pixels first within each. |
| `GET /admin/users/same-ip?userId=` | admin | - | The accounts behind `same_ip_accounts`: `{ total, accounts: [{ id, name, login_name, role, banned, ban_reason, timeout_until, pixels_painted, match }] }`, most pixels first, 100 at most; `match` is `last`, `registration` or `both`. The addresses are never sent. |
| `POST /admin/alliances/ban-all` | admin | `{ allianceId, reason? }` | Ban every unbanned member with role `user` (reason default `griefing`; other roles count as `skipped`): `{ success, banned, skipped, failed }`; `failed` lists the members whose ban failed. |
| `POST /admin/alliances/set-owner` | admin | `{ allianceId, userId }` | Hand the alliance to another member. |

## Notifications

| Route | Auth | Body | Purpose |
|---|---|---|---|
| `POST /notification/delete` | session | `{ notificationIds }` | At most 100 ids. Personal rows are deleted; broadcasts (negative ids) are hidden for this account only, because the row is shared. |
| `POST /notification/delete/all` | session | none | Every personal row is deleted and every broadcast hidden for this account, except the notices of events that have not ended. |
| `POST /favorite-location/rename` | session | `{ id, name }` | Rename a favourite (the name is cut to 64 characters). |

## Link previews

For Discord and other chat apps that show a card for a pasted link. Code: `services/link-preview.ts`,
`routes/link-preview.ts`.

| Route | Auth | Answer |
|---|---|---|
| `GET /preview/spot.png?lat=&lng=&zoom=` | none | An 800 x 450 PNG of the canvas around that place (`zoom` 0 to 22, 11 when missing). Zoomed in, each canvas pixel is a whole number of picture pixels (at most 16); zoomed out it uses the overview tiles. `400` for a missing or bad place. 60 requests per minute per address. `Cache-Control: public, max-age=300`. |

A page load (`GET`, a path without a file extension) from a link-preview crawler (Discordbot,
Twitterbot, Slackbot and similar, by `User-Agent`) gets the same `index.html` with tags added to
`<head>`: Open Graph and Twitter tags, and Discord's
`<script id="discord:component-embed" type="application/json">` (one container; left out if it
would pass 3,000 bytes). These answers are `Cache-Control: private, no-store`. Browsers get the
plain file, as before. What the card shows:

| Link | Card |
|---|---|
| `/?lat=&lng=[&zoom=]` | The place name, the picture of that spot, button "Open map". |
| `/?lat=&lng=[&zoom=]&template=<10-character share code>` | The same picture, button "Open template", and under the picture how much of the template is painted: a 16-block bar, the percentage, "N of M pixels" and when it was counted. Open Graph gets the percentage at the end of the description. See "Template progress" below. |
| `/join?invite=<id>` | The alliance name, members, pixels, the picture of its headquarters, button "Join". An unknown invite gets the site card. |
| anything else | The site, a picture, player and pixel totals (cached 10 minutes), a running event with its end time, button "Play". The picture is the running event (all its tiles, or its location when it names none); with no event, the tile with the most pixels painted in the last 24 hours (the paint log), else the most recently painted tile. |

The public address in these tags is `EXTERNAL_URL` when set, else `https://<Host header>`.

### Template progress

Code: `services/template-progress.ts`. Only a crawler's page load asks for it; browsers never do.

The server reads the template from the share service (`GET <TEMPLATE_SHARE_ORIGIN>/v1/share/<code>`,
4 seconds at most) and compares it with the stored tile pictures, the pixels the template tool
compares with in the browser. A template pixel counts when its alpha is over 128; its colour is the
nearest palette colour; colours the sharer hid are left out. The percentage is rounded down to one
decimal, so 100% means every pixel.

| Bound | Value |
|---|---|
| Answer kept per code | 60 seconds |
| Templates worked on at once | 2 (another asker gets the card without the bar) |
| Largest template | 4,000,000 pixels (width x height) on at most 16 tiles |
| Wait of one page load | 2.5 seconds, then the card goes without the bar and the answer is ready for the next load |
| Decoded templates kept | 8,000,000 pixels in all (a code's template never changes) |

No bar either when the code is unknown, the share has no place or no visible pixel, the share
service fails, or the sharer resized the image (the tool's resampling cannot be repeated exactly).

Discord keeps a card as it was when the link was posted: the number is from that moment, and the
card says so ("as of" with a relative time). Discord also stores cards for a while on its side, so the same link posted again soon after may
show the stored card.

## Events extra

Past events, the leaderboard of a running event, template polls and the timelapse video. Code:
`routes/event-extra.ts`, `services/event-history.ts`, `services/event-poll.ts`; migration
`20261213000000_events_extra` (tables `GameEventImage`, `EventPoll`, `EventPollOption`,
`EventPollVote`). The public routes answer display names, account ids, pixels and droplets of an
event and nothing else of a player. "viewer" = the session cookie is read when there is one; the
route works without it.

| Route | Auth | Body | Purpose |
|---|---|---|---|
| `GET /event/history?before=&limit=` | public | `limit` 1 to 30 (12 by default); `before`: an ISO time, only events that ended earlier | `{ events, nextBefore }`: ended events, newest end first. `nextBefore` is the `before` of the next page or `null`. `Cache-Control: public, max-age=30`. `400` on a bad value. |
| `GET /event/history/:id` | viewer | | One ended event: the list entry plus `message`, `location` (`{ lat, lng, zoom }`, `null` for a treasure hunt), `leaderboard` (the first 100) and `me` (the viewer's own row, or `null`). `404` for an event that is running or unknown. |
| `GET /event/history/:id/image.png` | public | | The final picture (PNG, longest side at most 1024 px, unpainted pixels transparent). `ETag`, `304` on `If-None-Match`; cached for a year with `?v=` (the form `imageUrl` has), 5 minutes without. `404` when the event has none. |
| `GET /event/:id/leaderboard` | viewer | | A running event: `{ id, type, updatedAt, totalPixels, participants, counts, players, me }`. `players`: the first 50 by pixels, each `{ rank, userId, name, pixels }`; `me`: the viewer's row wherever it ranks, or `null`. Built at most every 30 s. `counts` says what a pixel is here: `pixels` (classic), `correct` (template pixels of a mosaic, tour or tile build), `team` (pixels in the team's colours, clash) or `finds` (treasure). `404` when the event is not running. |
| `GET /files/events/:id/timelapse.mp4` | public | `?download=1` adds `Content-Disposition: attachment` with a file name from the title | The timelapse video. `Accept-Ranges: bytes`; one `Range` is answered with `206` and `Content-Range`, a range outside the file with `416`. `ETag`; cached for a year with `?v=` (the form `timelapseUrl` has). `404` when there is none. |
| `POST /admin/game-events/:id/delete` | admin | | Removes an ENDED event: its row, teams, award records, template, notices, final picture and timelapse file. Droplets it paid stay. `400` while it runs, `404` unknown. Log `event-delete`. |
| `GET /event/polls` | viewer | | `{ polls, voteBlock, rules }`: the open polls and those closed in the last 3 days. `voteBlock`: why the viewer cannot vote (`"new"`, `"pixels"`, `"suspended"`) or `null`. `rules`: `{ minAccountAgeHours: 24, minPixels: 100 }`. |
| `GET /event/polls/:pollId/options/:optionId/image.png` | public | `?download=1` for a download name | The PNG of one option, cached for a year, `ETag`. |
| `POST /event/polls/:pollId/vote` | session | `{ optionId }` | Casts the vote or moves it. `403` with the reason for an account younger than 24 hours, with fewer than 100 pixels painted, banned or timed out; `404` unknown poll; `409` closed; `400` an option the poll does not have; `429` after 20 votes a minute. |
| `GET /admin/event-polls` | admin | | `{ polls }`: the newest 30 with their counts. |
| `POST /admin/event-polls/images` | admin | the PNG file, `Content-Type: image/png`, at most 512 KiB and 4000 px a side | `{ success, imageId, width, height }`. A picture no poll takes within a day is removed. `400` not a PNG, `413` too large. |
| `POST /admin/event-polls` | admin | `{ title, closesAt, options: [{ title, imageId }] }` | Creates a poll with 2 to 6 options. `title` up to 120 characters, an option's up to 80, no control characters; `closesAt` in the future, 60 days at most; each `imageId` from the upload route, used once. `{ success, id }`. Log `event-poll`. |
| `POST /admin/event-polls/:pollId/close` | admin | | Closes it now. `400` when it is closed already. |
| `POST /admin/event-polls/:pollId/delete` | admin | | Removes the poll, its options and votes. |

A history entry is `{ id, title, type, startsAt, endedAt, rewardDroplets, noRewards, totalPixels,
participants, winners, result, hasImage, imageUrl, imageWidth, imageHeight, hasTimelapse,
timelapseUrl }`. `participants` is a count. `winners`: the first three of the leaderboard. A
leaderboard row is `{ rank, userId, name, pixels, percent, droplets }`, ordered by pixels, then
droplets, then account id; rows with the same pixels and droplets share a rank. `name` is the
name the player goes by today. `result` depends on the type: `null` (classic),
`{ kind: "clash", teams: [{ name, colorId, score, members, winner }] }`,
`{ kind: "mosaic", percent, correct, total }`, `{ kind: "stops", done, stops }` (tour, tile build)
or `{ kind: "treasure", found, spots }`.

**Final picture.** When an event ends (the payout or "end without rewards"), the server draws
its area from the canvas and stores the PNG in `GameEventImage`: the template's box for a mosaic,
tour or tile build, the box around the event tiles for a classic event or a clash, nothing for a
treasure hunt. A box wider than the zoomed-out tiles can show at 2048 px is cut to the event's
first tile. A failure is logged and the event stays settled.

**Recap notice.** The personal "Event ended" notice keeps its sentence and gains labelled lines:
`**Rank** 3 of 41`, `**Pixels**`, `**Share**`, `**Droplets**`, for a clash `**Team**` and
`**Team result**`, for a mosaic `**Template**` and `**Milestones**`, and last
`**Event page** /events/<id>`, which the notification panel shows as a button to that page.

**Polls.** A player has one vote per poll (`EventPollVote`, key poll and player) and may move it
until `closesAt`. A poll entry is `{ id, title, createdAt, closesAt, closedAt, open,
winnerOptionId, totalVotes, options: [{ id, title, imageUrl, width, height, votes, percent }] }`,
plus `myVote` in `GET /event/polls`. `totalVotes`, `votes` and `percent` are `null` for a player
until they voted or the poll closed; an admin always gets them. Closing (the 30 s event sweep once
`closesAt` passed, or the admin) stores the winner: most votes, the earlier option on a tie, none
without votes. Every player gets the notice "Vote closed: <title>" with the winner and its share.
No event is created: the admin downloads the winning picture and makes the mosaic with the event
form. A deleted account's votes are removed.

**Timelapse upload** (the outside bot, same key and rules as the other `/bot/*` routes):
`POST /bot/events/:id/timelapse`, headers `Authorization: Bearer <BOT_API_KEY>` and
`Content-Type: video/mp4`, body the raw MP4 file, at most 25 MiB. `200 { ok: true }`; a second
upload replaces the file. `404` unknown event, `409` not ended yet, `413` too large, `415` another
content type, `400` not an MP4, `401` wrong key. The file is `timelapse-<id>.mp4` in
`EVENT_MEDIA_DIR` (default `event-media` in the working directory). `GET /bot/events` says
`timelapse: true` on an event whose file is there.

## Discord bot

For the outside Discord bot, a separate program that reaches the app over the private Docker
network. Code: `routes/bot.ts`, `services/bot-link.ts`. No database migration.

Everything is off unless `BOT_API_KEY` holds 32 or more characters. With it unset (or shorter) the
`/bot/*` paths answer like any path no route serves (`404 { error: "Not Found", status: 404 }`),
`GET /discord/bot-link` says `{ enabled: false }` and the site behaves as before.

Every `/bot/*` request carries `Authorization: Bearer <BOT_API_KEY>`. Both sides are hashed with
SHA-256 and compared in constant time. A wrong or missing key answers
`401 { error: "Unauthorized", status: 401 }`. A request with a `cf-connecting-ip` or `cf-ray`
header (it came through the public Cloudflare tunnel) gets the same `404` as an unknown path,
whatever key it carries. The key and the header are never logged.

| Route | Body | Answer |
|---|---|---|
| `GET /bot/ping` | | `{ ok: true, time, brand, archive: { snapshots, lastTakenAt } }`: `brand` is `BRAND_NAME`, `snapshots` the number of archive snapshots, `lastTakenAt` the ISO time of the newest one or `null`. |
| `POST /bot/link` | `{ code, discordUserId, discordName }` | Links the account that made the link code. `discordUserId`: 15 to 22 digits; `discordName`: trimmed, cut to 32 characters, not empty; `code`: case, dashes and spaces are ignored. `200 { userId, name, displayName }` (login name, nickname or login name); the account gets `discordUserId` and `discord`, and the code is used up. `400` bad body; `404 "Unknown or expired code"`; `409 "This Discord account is already linked to another player"` (the code stays valid); `409 "This player is already linked to another Discord account"` when the account got a different Discord account after the code was made (the code is used up). |
| `POST /bot/unlink` | `{ discordUserId }` | `200 { success: true, userId }`; `404` when no account has it. Resets the role cooldown like `POST /discord/unlink`. |
| `POST /bot/lift-suspension` | `{ userId, staffDiscordId, note? }` | Lifts a ban or a timeout in the name of the staff account whose `discordUserId` is `staffDiscordId`. `note`: trimmed, at most 1,000 characters. See below. `200 { success: true, lifted: "ban" \| "timeout", appealId, staff: { id, name } }`. |
| `GET /bot/events?days=N` | | `{ now, events }`: every running event and every event that ended in the last `N` days (1 to 30, 7 by default), newest start first, at most 50. See below. |
| `GET /bot/badges?limit=N&after=ID` | | `{ now, milestones, topPainter, players, next }`: the milestone ladder, the top painter and the linked players with a milestone. See "Player badges". |
| `GET /bot/badges/:discordUserId` | | `{ userId, discordUserId, pixelsPainted, milestone, topPainter }` of one linked player; 404 when no account that can hold a badge is linked. |
| `POST /bot/charges-full/claim` | `{ limit? }` | `{ players: [{ userId, discordUserId, name, charges, maxCharges }] }`: the players to send the "charges are full" DM now. `limit`: an integer from 1, 50 by default, capped at 200; `400` otherwise. See "Charges are full DM". |

`POST /bot/lift-suspension`, in this order: `400` bad body; `403 "Link your staff account to
Discord first"` when no account has `staffDiscordId`; `403 "Forbidden"` when that account has no
staff role or is itself banned or timed out; `404 "User not found"`; `403` with the reason when the
rules of `POST /appeal/:id/resolve` refuse (nobody lifts their own suspension; a staff member's
suspension and a ban an admin issued need an admin; only the owner acts on the owner);
`409 "This player is not suspended"`. A banned player's ban is lifted (`lifted: "ban"`, a timeout
on the same account stays); otherwise the running timeout (`lifted: "timeout"`).

- A pending appeal about this suspension is decided as approved, as the resolve route does it:
  atomic claim, `reviewedById` the staff account, `reviewNote` the note, notification "Appeal
  approved", log `appeal-approve` with `via: "discord"`; the appeal reopens when the lift fails.
  `appealId` is its id.
- Without one (`appealId: null`): a ban is lifted with the usual `unban` log row (pixels come back
  in the background), a timeout with a `remove-timeout` row. That row carries `via: "discord"` and
  the note. The player gets the notification "Suspension lifted".

`GET /bot/events`: each event is `{ id, title, message, type, rewardDroplets, lowerCooldown, cooldownMs,
startsAt, endsAt, endedAt, tiles, activeTiles, locationLat, locationLng, templateCode, play,
timelapse, result }`. `timelapse` is true once the site holds the event's video
(`POST /bot/events/:id/timelapse`, section "Events extra"). `tiles` to `play` are the view of `GET /event/active`, so treasure coordinates and later
tour stops never leave the server. `result` is `null` until `endedAt` is set (also for the few
seconds between `endsAt` and the payout), then:
`{ totalPixels, noRewards, participantCount, participants, clash, winnerUserIds }`.
`participants`: the first 100 of the stored payout order, each
`{ userId, name, pixels, percent, droplets, discordUserId }` (`discordUserId` a string or `null`).
`clash`: `null`, or for a colour clash `{ scores, winners, teams }` (final team scores; the indexes of the
teams with the best score when it is above 0; `teams`, added with team palettes, is
`[{ name, colorId, colors }]` by team index: the team name such as "Red" or "Team 2", its main
colour and every colour of its palette). `play.teams` carries the same `colors` and `name`. `winnerUserIds`: for a colour clash the players who
were paid the prize, else `[]`.

`GET /deck/counts` is for a Stream Deck and has its own key: `Authorization: Bearer <DECK_KEY>` (32
or more characters; unset = the route does not exist). Unlike `/bot/*` it also answers through
Cloudflare. Read only: `{ now, discordTickets, appeals, restoreRequests, reports, botFlags, raids,
bot: { lastSeen }, nextEvent: { title, startsAt } | null }`, each count as `{ open, newest }`. `raids`
counts the raid alerts of the last 24 hours. `bot.lastSeen` is null until the bot called once after
the server started.

Player routes (session):

| Route | Answer |
|---|---|
| `GET /discord/bot-link` | Always `200 { enabled }`: true when `BOT_API_KEY` is set. |
| `POST /discord/bot-link/code` | `{ code, expiresAt }`: a link code such as `ABCD-EFGH` (8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`), valid 10 minutes, single use, kept in memory only (a restart drops pending codes). A new code replaces the account's previous one. `503 "Discord linking is not configured"` when off; `400 "Discord account is already linked"`; `429` after 5 codes in one hour for the account. |

### Charges are full DM

Opt-in, off for everyone by default. Code: `services/charges-full.ts`. Migration
`20261207010000_charges_full_dm`: `User.chargesFullDm` (false), `User.chargesFullNotifiedAt` (null)
and the index `User_chargesFullDm_idx`.

`GET /me` carries `chargesFullDm` (boolean).

`POST /me/charges-full-dm` (session), body `{ enabled: boolean }`: `200 { success: true,
chargesFullDm }`. `400 "Bad Request"` without a boolean. Turning it on needs the bot routes
(`503 "Discord linking is not configured"`) and a linked Discord account (`400 "Link your Discord
account first"`); off is always allowed. Turning it on with full charges stamps
`chargesFullNotifiedAt`, so the first DM comes after the player next spends charges; turning it on
during a refill clears the stamp, so that refill gives the DM. Every unlink (`POST /discord/unlink`,
`POST /bot/unlink`, account deletion) switches it off.

`POST /bot/charges-full/claim` returns each due player once and stamps `chargesFullNotifiedAt` in
the same call; the bot sends the DM and does not report back (a DM that fails is not retried). A
player is due when all of this holds: the switch is on; a Discord account is linked; not banned,
not timed out, role not `deleted` or `disabled`; they painted after the last stamp
(`chargesLastUpdatedAt > chargesFullNotifiedAt`, or there is no stamp) and that paint left them below the maximum; the
charge formula of `GET /me` (with a lower-cooldown event) says they are full now; and they have no
open `GET /live` stream (a player with the site open is not stamped and becomes due when the
stream closes). `charges` and `maxCharges` are whole numbers; `name` is the nickname or the login
name. Players that do not fit in `limit` come with the next call. Raising the maximum in the store
gives no DM by itself.

## Discord bot: staff

Staff features of the outside Discord bot. Code: `routes/bot-staff.ts`, `routes/maintenance.ts`,
`services/bot-alerts.ts`, `services/raid.ts`, `services/digest.ts`, `services/maintenance.ts`,
`services/announcement.ts`. No database migration: a report claim, a raid alert and the maintenance
state are `ModerationLog` rows (`ticket-claim`, `raid-alert` with actor 0, `maintenance`).

Every `/bot/*` route below is behind the key check of "Discord bot" (404 with the key unset or
through the tunnel, 401 on a wrong key). The bot is never trusted with a role. A route that changes
something takes `actorDiscordId` (15 to 22 digits) in the body; the site finds the account with
that `discordUserId`, checks its stored role and runs the action as that account through the
service the website uses, so the limits, the staff protections and the moderation log are the
website's. In this order: `400` bad `actorDiscordId`; `403 "Link your staff account to Discord
first"`; `403 "Forbidden"` (no staff role, or banned or timed out); `403 "Only admins can do this"`
on an admin route; `429 "Too Many Requests"` (per staff account: 30 a minute for reports, timeouts
and previews, 6 a minute for a rollback or its undo, 5 per 10 minutes for announcements, 10 a minute
for the banner). No answer holds an address, an email, a password hash, session data or a device id.

| Route | Actor | Body or query | Answer |
|---|---|---|---|
| `GET /bot/recap/:userId?year=YYYY` | | `year`: 2025 to the current year, the current year by default | The JSON of `GET /me/wrapped` for that player. `400` bad id or year; `404 "User not found"` (unknown, deleted or disabled); `403 "The recap is not open to this player yet"` while the audience switch of `services/wrapped.ts` refuses that player's role (today everyone but the owner). |
| `GET /bot/users/:userId/cooldown` | | | `{ cooldownMs }`: the recharge interval the site uses for that player right now (verified tier, quiet-server and streak boosts, events), the value of `charges.cooldownMs` in `GET /me`. `400` bad id; `404 "User not found"` (unknown, deleted or disabled). |
| `GET /bot/reports?after=&limit=` | | `after`: a report id or `now`; `limit` 1 to 50, 20 by default | `{ now, reports, next, more }`: the open reports after `after`, oldest first (order: `createdAt`, `id`). `after=now` answers no reports and the newest id as `next`. A report younger than 3 seconds waits for the next call. `400 "Unknown report id in after"`. |
| `GET /bot/reports/:id` | | | One report with its state, open or not. `404 "Ticket not found"`. |
| `POST /bot/reports/:id/claim` | staff | `{ actorDiscordId }` | `{ success, report }`. The website has no claim: this writes a `ticket-claim` log row and the first row of a ticket is its claim. It locks nothing. `404`; `409 "Ticket already resolved"`; `409 "Already claimed"` with `claimedBy` when someone else has it; the claimer's own second call succeeds. |
| `POST /bot/reports/:id/dismiss` | staff | `{ actorDiscordId }` | `{ success, report }`: the "ignore" resolution of `POST /moderator/set-ticket-status`. `404`; `409 "Ticket already resolved"`. |
| `POST /bot/users/:id/timeout` | staff | `{ actorDiscordId, reason, minutes?, reportId? }` | `{ success, userId, minutes: 4320, timeoutUntil, report }`. The website's timeout is three days: `minutes` may only be 4320 (`400` with `allowedMinutes` otherwise). `reason`: a ban reason other than `ip-list`. With `reportId` the report is resolved as "timeout" (the website's ticket action); without it the account is timed out like `POST /moderator/users/punish`. `404 "User not found"`; `403 "Administrators cannot be banned or timed out"`; `403 "Only admins can punish staff"`; `404`/`409` of the ticket; `400 "This report is about another player"`. |
| `GET /bot/alerts?after=&limit=` | | `after`: the `cursor` of the last answer, or nothing or `now`; `limit` 1 to 200, 50 by default | `{ now, items, cursor, more }`. See below. |
| `POST /bot/rollback/preview` | admin | `{ actorDiscordId, area?: { x0, y0, x1, y1 }, userId?, from, to }` | `{ painted, painters, kept, max, tooMany, bounds, target, userId, area, from, to }`; nothing changes. The checks of `POST /admin/area-rollback/preview`. With `userId` alone the area is the box around that player's pixels of the window; `400` when they are more than 250,000 or the box breaks the area limits. `404 "User not found"`. |
| `POST /bot/rollback` | admin | the same | `{ removed, batchId, kept, bounds, target, userId, area, from, to, by }` through `rollbackArea` (the `area-rollback` log row with its preview image). `400` over 250,000 pixels (with the preview counts); `409` when another pixel operation runs. |
| `POST /bot/rollback/:batch/undo` | admin | `{ actorDiscordId }` | `{ restored, skipped, tiles, batchId, by }`: `restoreBatch` on a bin batch whose cause is `area-wipe`. `404 "No rollback has this batch"`; `409` once the batch has expired. |
| `POST /bot/announcements` | admin | `{ actorDiscordId, title, message, icon? }` | `{ id, icon, title, message, createdAt, by }`: the "all players" notification of `POST /admin/notifications` (title 1 to 120 characters, message 1 to 4,000, Markdown; `icon` one of info, warning, maintenance, moderation, gift; info by default). `400` with `limits` otherwise; `400 "Announcements have no end time on this site"` when `endsAt` is sent. |
| `GET /bot/digest?date=YYYY-MM-DD` | | a UTC day from 366 days back to today; yesterday by default | `{ date, from, to, complete, newPlayers, pixelsPainted, activePainters, topPainter, reports: { opened, closed, openNow }, linkRequestsWaiting, events: { started, ended } }`. Kept 10 minutes for a finished day, 60 seconds for today. `pixelsPainted`, `activePainters` and `topPainter` come from the paint log (0 and null with the anti-bot settings off or past `ANTIBOT_LOG_DAYS`). `linkRequestsWaiting` is null with the link form off. |
| `POST /bot/maintenance` | admin | `{ actorDiscordId, on, message?, endsAt? }` | `{ on, message, endsAt, updatedAt, by }`. See "Maintenance banner". |

`GET /bot/alerts` joins three streams, each in the order of an id the site already keeps, and the
cursor is the three last-seen ids (`"<flag>.<user>.<raid>"`, opaque to the bot). Without `after`
(or with `now`) it answers no items and the cursor of now, so old alerts are never replayed; the
bot stores the cursor of every answer. A row younger than 3 seconds waits for the next call.
- `antibot`: a new `BotFlag` row. `{ kind, id, createdAt, player: { id, name }, detector, hits, summary, partnerIds }`.
- `same_address`: a new account whose signup address is the signup or last address of a banned or timed-out account. `{ kind, id, createdAt, player, matches: [{ id, name, state: "banned" | "timeout" }], matchCount }` (at most 5 matches listed). The address is never sent.
- `raid`: a `raid-alert` row. `{ kind, id, createdAt, tile: { x, y }, bounds, area, url, pixels, accounts, windowMinutes, usualPixels, from, to }`; `bounds` are pixels inside the tile, `area` the same box in global pixels (the `area` of a rollback).

The raid detector (`services/raid.ts`) runs every 5 minutes with `ANTIBOT_ENABLED` (it reads the
paint log; `RAID_ALERTS=false` switches it off). A tile alerts when, in the last
`RAID_WINDOW_MINUTES` (10), at least `RAID_MIN_PIXELS` (3000) pixels were painted on it by at least
`RAID_MIN_ACCOUNTS` (8) accounts, and that is at least `RAID_FACTOR` (4) times the tile's average
window of the 24 hours before. Tiles of a running event are skipped, and a tile alerts again only
after `RAID_COOLDOWN_MINUTES` (60). It never bans and never changes the canvas.

### Maintenance banner

A notice at the top of the site while staff have it on. It only informs: no route is blocked. The
state is the newest `maintenance` row of the moderation log, so it survives a restart, and is kept
in memory between changes.

| Route | Auth | Body | Answer |
|---|---|---|---|
| `GET /maintenance` | none | | `{ on, message, endsAt, updatedAt }`, `Cache-Control: no-store`, 30 a minute per address. `message` and `endsAt` are null while off; `updatedAt` is null when it was never switched. |
| `POST /admin/maintenance` | admin | `{ on, message?, endsAt? }` | The new state. |
| `POST /bot/maintenance` | bot key, admin actor | `{ actorDiscordId, on, message?, endsAt? }` | The new state and `by`. |

`on`: a boolean. `message`: text, white space folded to single spaces, at most 160 characters, no
control characters; empty or left out means the app's own sentence. `endsAt`: an ISO-8601 time in
the future, at most 30 days ahead. Both are dropped when `on` is false. `400` names the field. Each
change is a `maintenance` log row and sends the live signal `maintenance` to every open
`GET /live` stream; the app also asks every two minutes.

## Player badges

One list, `MILESTONES` in `src/services/badges.ts`, is the ladder of lifetime pixels painted
(1 000 up to 100 000 000). A player card carries two optional fields: `milestone` (the highest
step reached, a number of the list; absent below the first) and `topPainter` (`true` only for the
head of the all-time player board: staff included, most pixels, lower id on a tie; kept 60 seconds).
They are on `GET /me`, on `paintedBy` of `GET /:season/pixel/:tileX/:tileY` (not for a suspended
painter), on the rows of the player boards and on the rows of the alliance member board. On a
period board `pixelsPainted` is the count of the period; the badge fields always come from the
lifetime count.

`GET /bot/badges` (bot key): `players` holds linked accounts that are not banned, deleted or
disabled and have reached the first step, as `{ userId, discordUserId, pixelsPainted, milestone }`
in user id order, `limit` 1 to 1000 (500 by default); `next` is the `after` value of the next page
or `null`. `topPainter` is `{ userId, name, pixelsPainted, discordUserId }` or `null`.

## Staff activity

`GET /admin/stats/activity` (admins and the owner; a moderator gets 403):
`{ generatedAt, days, hours, online, onlineNow }`.

- `days`: `{ date, painters, pixels }` per UTC day (`YYYY-MM-DD`) over the whole history, from
  `UserRegionStatsDaily`. A day nobody painted is left out.
- `hours`: `{ hour, painters, pixels }` per UTC hour (ISO start) for 30 days, from `PaintEvent`.
  That table is written only with `ANTIBOT_ENABLED` and kept `ANTIBOT_LOG_DAYS` days, so the list
  is empty when the paint log is off.
- `online`: `{ hour, players, streams }` per UTC hour for 30 days: the highest sample of the hour
  from `OnlineSample` (migration `20261206000000_online_sample`). The server writes one sample
  every 5 minutes (signed-in players with an open live stream, and open streams) and keeps 90 days.
  The counts are those of one server process.
- `onlineNow`: `{ players, streams }` right now. The rest of the answer is kept 5 minutes.

## Public status

`GET /status/summary` (no login; 30 requests a minute per address; kept 60 s in memory; sent with
`Cache-Control: no-store` so no proxy answers for a stopped server). The page itself is the SPA
route `/status`.

`{ now, since, state, uptime, days, incidents, lastSnapshotAt }`

- The server writes one `UptimeSample` row (migration `20261207020000_uptime_sample`: `at`, the
  start of the slot, unique; `dbMs`, how long `SELECT 1` took) per five-minute slot of the wall
  clock. It looks once a minute whether the current slot has its row, so a short database error is
  tried again inside the slot. Rows are kept 90 days; the very first row stays, for `since`.
  A slot without a row is downtime: a stopped server cannot record itself. Only the slots from
  `since` up to the one before the current slot count.
- `since`: start of the first slot ever recorded (ISO), or null.
- `state`: `"operational"` when `SELECT 1` answered within 1 s for this answer, `"degraded"` when
  it was slower or failed (then the numbers are the last ones read, or empty).
- `uptime`: `{ day, week, month, quarter }`, percent (4 decimals) of the counted slots of the last
  24 h, 7, 30 and 90 days that have a row; null when the window has no counted slot.
- `days`: the last 90 UTC days, oldest first: `{ date, expected, seen }`. `expected` is 0 before
  `since`; today counts up to the current slot.
- `incidents`: runs of 2 or more missing slots in the last 30 days, newest first, at most 20:
  `{ from, to, minutes }` (ISO start of the first missing slot, end of the last one).
- `lastSnapshotAt`: time of the newest canvas archive snapshot, or null when
  `ARCHIVE_INTERVAL_HOURS` is 0 or there is none.

Nothing else is in the answer: no host names, versions, player counts or staff data.

## Account templates

Templates a signed-in player saves to the account (table `UserTemplate`, migration
`20261207000000_user_templates`; rules in `services/user-templates.ts`). Every route needs a
session and reads or changes only the caller's own templates; a suspended account keeps them.
Errors are `{ error, status }`: 400 for a refused field or picture, 401, 404 `Template not found`
(also for a template of another account), 409 `Template limit reached (max 30)`, 413 for a
picture over 2 MiB, 429 after 60 creates and changes in a minute.

`TemplateMeta` is `{ id, name, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h, opacity,
visible, locked, aspectLock, easyPaint, disabled, sortOrder, updatedAt }`; `disabled` is a list of
palette ids, `updatedAt` an ISO string.

- `GET /me/templates`: `{ templates: TemplateMeta[], limits: { maxTemplates, maxImageBytes,
  maxImagePixels, maxSide } }`, ordered by `sortOrder`, then `id`. No picture bytes.
- `GET /me/templates/:id/image`: the picture, byte for byte as it was uploaded, with its stored
  type, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment` and
  `Cache-Control: private, max-age=31536000, immutable`. The client adds `?h=<imageHash>` so a
  replaced picture has a new address; the server does not read it.
- `POST /me/templates`, body `{ name, image, gx, gy, w, h, opacity, visible, locked, aspectLock,
  easyPaint, disabled, sortOrder? }`: 201 `{ template }`. `image` is a data URL
  (`data:image/<png|jpeg|webp|gif>;base64,…`).
- `PUT /me/templates/:id`, body any of the same fields: `{ template }`. An `image` replaces the
  picture and its hash.
- `DELETE /me/templates/:id`: `{ success: true }`.

The picture: at most 2 MiB decoded, 4000 pixels per side and 4,000,000 pixels; its first bytes
must fit the named type and sharp must read its header. The stored size is the one a browser
shows (the first frame of an animation, a JPEG turned by its EXIF orientation). The fields: the
name loses control characters and outer spaces and is cut to 200 characters; `gx`, `gy`, `w`,
`h` and `sortOrder` are rounded; `w` and `h` are 1 to 4000 and at most 4,000,000 together; `gx`
wraps around the 2,048,000 pixels of the world and `gy` is clamped so the template stays on it;
`opacity` is clamped to 0..1; `disabled` is unique ids 1 to 63, ascending. On `POST` only `name`,
`image`, `gx`, `gy`, `w` and `h` are required. These two routes read a JSON body of up to 3 MiB
(every other route: 1 MiB).

## Template gallery

Templates that players publish for everyone (tables `TemplateGalleryEntry` and
`TemplateGalleryImport`, migration `20261214000000_gallery_bookmarks`; rules in
`services/template-gallery.ts`, routes in `routes/template-gallery.ts`). An entry holds its own
PNG copy of the picture (re-encoded, so no file metadata becomes public) and a small picture for
the grid; changing or deleting the source template does not change it. Entries that staff removed
and entries of banned authors are hidden from every public route (404).

`GalleryEntry` is `{ id, title, description, tags, author: { id, name }, width, height, gx, gy,
imports, imageHash, createdAt }`: `author.name` is the display name, `width`/`height` the placed
size and `gx`/`gy` the top-left corner in canvas pixels, `createdAt` an ISO string. `limits` is
`{ maxEntries: 10, minAccountAgeHours: 24, minPixels: 500, titleMin: 3, titleMax: 40,
descriptionMax: 200, maxTags: 5, tagMin: 2, tagMax: 16 }`.

- `GET /gallery?q=&sort=new|popular&before=&offset=` (public): `{ entries: GalleryEntry[],
  nextBefore, nextOffset, limits }`, 24 per page. `q` (at most 40 characters) searches the title,
  the tags and the author's display name. `sort=new` (default) is newest first and pages with
  `before=<nextBefore>`; `sort=popular` is most imports first and pages with
  `offset=<nextOffset>` (at most 2400). The value that does not apply is `null`, as is the one of
  the last page. 400 for a refused value.
- `GET /gallery/mine` (session): `{ entries, limits }`, the caller's own entries, newest first,
  each with `removed` (true when staff took it down).
- `GET /gallery/:id` (public): `{ entry }`, or 404 `Gallery template not found`.
- `GET /gallery/:id/image.png` and `GET /gallery/:id/thumb.png` (public): the PNG and its small
  copy (at most 256 pixels per side), with `ETag`, `Cache-Control: public, max-age=3600` and
  `X-Content-Type-Options: nosniff`; 304 for a matching `If-None-Match`.
- `POST /gallery` (session), body `{ templateId, title, description?, tags? }`: 201 `{ entry }`.
  Publishes one of the caller's account templates. Title 3 to 40 characters, description at most
  200, at most 5 tags of 2 to 16 letters, digits or hyphens (stored lower case, a leading `#` is
  dropped); whitespace runs become one space, control characters are refused, and every text
  passes the word filter of user names. 400 for a refused field, 403 for a banned or timed-out
  account, for an account younger than 24 hours and for one with fewer than 500 painted pixels,
  404 `Template not found`, 409 `Gallery limit reached (max 10)` (entries that staff removed do
  not count), 413 when the PNG copy is over 2 MiB, 429 after 5 publishes in an hour.
- `POST /gallery/:id/import` (session): `{ imports, counted }`. Counts an import once per
  account; the author's own imports never count. The client adds the template itself from the
  entry and its picture.
- `POST /gallery/:id/report` (session), body `{ reason?, notes? }`: `{ success: true }`. Files a
  ticket about the author like `/report-user` does, with `Gallery template #<id> "<title>"` and
  the notes (at most 500 characters) as the ticket notes, the entry picture as its image and the
  centre of the entry as its place. `reason` is a ban reason (default `inappropriate-content`).
  The limits of a player report apply (429, and 409 for a second open report about the same
  player); 400 for the caller's own entry, 403 for a banned or timed-out account.
- `DELETE /gallery/:id` (session): `{ success: true }`. The author deletes the entry for good.
  A moderator or admin (not suspended) takes an entry of another account down: the row stays
  with `removedBy`, the moderation log gets `gallery-remove` (`{ entryId, title }`) and the
  author gets a notification that does not name the staff member. 403 for anyone else.

Imports, reports and deletes share 60 writes per minute and account. Deleting an account
removes its entries and its import rows.

## Favourite folders

Folders for favourite locations (table `FavoriteFolder`, column `FavoriteLocation.folderId`,
migration `20261214000000_gallery_bookmarks`; `routes/favorite-folders.ts`). Every route needs a
session and changes only the caller's own rows; 60 writes per minute and account (429). Folder
names are private: 1 to 24 characters after trimming, no control characters.

- `GET /me` also answers `favoriteFolders: { id, name, position }[]` (ordered by `position`),
  `maxFavoriteFolders: 20`, and `folderId` (a folder id or `null`) on every favourite location.
- `POST /favorite-folder`, body `{ name }`: `{ success: true, folder: { id, name, position } }`.
  400 `Invalid folder name`, 403 `Maximum favorite folders reached` at 20.
- `POST /favorite-folder/rename`, body `{ id, name }`: `{ success: true, name }`.
- `POST /favorite-folder/delete`, body `{ id }`: `{ success: true }`. Its favourites stay,
  without a folder.
- `POST /favorite-folder/reorder`, body `{ ids }` (every folder id of the account, in the new
  order): `{ success: true }`, 400 `Invalid folder order` otherwise.
- `POST /favorite-location/move`, body `{ id, folderId }` (`folderId: null` takes it out of its
  folder): `{ success: true, folderId }`.

Ids are JSON numbers. 400 `Invalid folder ID` / `Invalid location ID`, 404
`Favorite folder not found` / `Favorite location not found` (also for rows of another account).

## Alliance template

One template per alliance that the members paint together (table `AllianceTemplate`, migration
`20261207040000_alliance_template`; code in `services/alliance-template.ts`). The row is a copy
of an account template (name, picture, place, size), so it stays when its source is deleted or
the player who set it leaves; it is removed with the alliance. Every route needs a session and
a membership: a player in no alliance gets 403 `Forbidden`. Setting and removing is for the
alliance role `admin`, the role that edits the description and the headquarters.

- `PUT /alliance/template`, body `{ templateId }` (alliance admin): copies the caller's own
  account template with that id and replaces the alliance's template. `{ success: true }`; 404
  `Template not found` for an id that is not the caller's, 429 after 10 in a minute.
- `DELETE /alliance/template` (alliance admin): `{ success: true }`, also when none was set.
- `GET /alliance/template` (member): `{ template: null }`, or `{ template: { name, gx, gy, w, h,
  naturalW, naturalH, imageHash, imageMime, setAt, setBy: { id, name } }, progress: { total, correct,
  percent }, board: [{ userId, name, picture?, pixels, percent }], me?, others }`.
  - `progress`: the template pixels (alpha over 128, nearest palette colour) and how many have
    their colour on the canvas. `percent` is whole and is 100 only when every pixel is right.
  - `board`: each template pixel that has its colour on the canvas now is one point for the
    player who painted it. Current members only, most pixels first (then the lower id), at most
    50, nobody with 0. `percent` is the share of `total`, one decimal, rounded down. A pixel
    that was painted over stops counting, and painting a pixel again gives nothing more.
  - `me`: the caller's row with its `rank`, only when the caller has points and is below the 50.
  - `others`: correct pixels painted by players who are not members now.
- `GET /alliance/template/image` (member): the picture bytes with the stored type, `nosniff`,
  `Content-Disposition: attachment` and an `ETag` of the hash. With `?h=<imageHash>` of the
  current picture: `Cache-Control: private, max-age=31536000, immutable`; else `private,
  no-cache`. 404 without a template.
- `GET /alliance` carries `template: { name, imageHash, setAt }` when one is set (no key
  otherwise).

Cost: the count reads the `Pixel` rows under the template in one pass (by tile, at most 200,000
rows a statement), one count at a time per process, and is kept 60 s per alliance; setting or
removing the template drops it. The largest template (4,000,000 pixels) on a fully painted area
reads 4,000,000 rows. Membership is read on every request, so a player who left is off the board
at once. A template placed at another size than its picture is scaled on the server; the
template tool scales in the browser, so edge pixels of a resized template can differ.

## Alliance additions

Treasury, goals and missions, avatar and banner, and the public headquarters (tables
`AllianceExtra`, `AllianceLedger`, `AllianceImage`, `AllianceClaim`, `AllianceCashback`, migration
`20261211000000_alliance_additions`; code in `services/alliance-additions.ts`). Every route needs
a session and a membership (a player in no alliance gets 403 `Forbidden`) unless it says public.
Leader = alliance role `admin`. Errors are `{ error, status }`.

- `GET /alliance` gains `treasury`, `hqPublic`, `avatarHash`, `bannerHash` (null without a
  picture), `costs: { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 }` and
  `hqBonus: { radius: 500, pixelsPerDroplet: 20 }`.
- `POST /alliance/treasury/donate`, body `{ amount }` (a whole number from 1 to the caller's
  droplets): `{ success: true, treasury, droplets }`. 400 `The amount must be a whole number of
  at least 1`, 403 `Not enough droplets`. Droplets never leave a treasury again except through
  the purchases below; an alliance that loses its last member takes its treasury with it.
- `GET /alliance/treasury`: `{ treasury, entries: [{ id, userId, name, kind, amount, createdAt }] }`,
  newest first, 50 at most. `kind`: `donate` (amount above 0), `avatar`, `banner`, `hq-show`,
  `hq-move` (amount below 0).
- `GET /alliance/progress`: `{ achievements: [{ key, kind, goal, progress, reward, done, claimed }],
  missions: [{ key, period, goal, progress, reward, myPixels, minPixels, done, claimed, endsAt }] }`.
  `progress` stops at `goal`.
  - Goals (`kind`): `pixels-100k`, `pixels-1m`, `pixels-10m` (`pixels`: the alliance's lifetime
    count; rewards 250, 1000, 5000); `members-10`, `members-25`, `members-50` (`members`: members
    now; 100, 250, 500); `active-5`, `active-15`, `active-30` (`active`: members now who painted
    today or in the 7 UTC days before; 100, 300, 750).
  - Missions: `daily-2k` (2000 pixels this UTC day, reward 50, `minPixels` 50) and `weekly-20k`
    (20,000 pixels since Monday 00:00 UTC, reward 300, `minPixels` 300). `myPixels` is the
    caller's share; `endsAt` is when the period ends.
  - Pixels per day come from `UserRegionStats`, the counter of the leaderboards: pixels that
    moderation removed are taken off, and a player's rows move with them on a join or a leave.
- `POST /alliance/progress/claim`, body `{ key }`: `{ success: true, reward, droplets }`. Checked
  in this order: 400 `Unknown goal`, 409 `Already claimed`, 400 `Not completed yet`, 403 `Rewards
  can be claimed after 24 hours in the alliance`, 403 `Paint at least N pixels in this period to
  claim`. A goal pays a player once for ever, also after a move to another alliance; a mission
  once per player and period. The claim row (unique on player, key, period) and the droplets
  commit together. Mission claims are deleted after 60 days.
- `PUT /alliance/avatar` and `PUT /alliance/banner`, body `{ image }` (a PNG, JPEG or WebP data
  URL; leader): stored as sent. Avatar 256x256 at most, banner 960x320, each 300 KB at most.
  Paid from the treasury on every upload: `{ success: true, hash, treasury }`. 400 for a bad
  image (the text says why), 403 `Forbidden` for a member who is not leader, 403 `The treasury
  needs N droplets to set the avatar` (or `banner`). A body over 1 MB is 413 like on any route.
- `DELETE /alliance/avatar`, `DELETE /alliance/banner` (leader, free, no refund):
  `{ success: true }`, also when none was set.
- `GET /alliance/image/:hash` (public): the bytes with the stored type, `nosniff`,
  `Content-Disposition: attachment`, `Cache-Control: public, max-age=31536000, immutable`. 404
  once the picture was replaced or removed.
- `POST /admin/alliances/image-delete`, body `{ allianceId, kind: "avatar" | "banner" }` (admin):
  `{ success: true }`; 404 `Alliance not found` or `Image not found`. Moderation log action
  `alliance-image-delete`. `GET /admin/alliances/:id/full` gains `treasury`, `hqPublic`,
  `avatarHash`, `bannerHash`.
- `POST /alliance/update-headquarters`: the first headquarters is free; another place costs
  `costs.hqMove` from the treasury (403 `The treasury needs 5000 droplets to move the
  headquarters`); the same place again is free. The answer gains `treasury`.
- `POST /alliance/hq/show` (leader): pays `costs.hqShow` once and sets `hqPublic`:
  `{ success: true, treasury }`. 400 `Set a headquarters first`, 409 `The headquarters is already
  shown`, 403 `The treasury needs 10000 droplets to show the headquarters`.
- `POST /alliance/hq/hide` (leader): takes it off the map, free: `{ success: true }`. Showing it again
  is free too: the payment stands in the ledger (`GET /alliance` answers `hqPaid`).
- `GET /alliances/hq` (public, `Cache-Control: public, max-age=60`, kept 60 s on the server):
  `[{ id, name, latitude, longitude, avatarHash }]` for alliances with `hqPublic` and a
  headquarters.
- Cashback: a pixel a member paints with a colour (not the eraser) at most `hqBonus.radius`
  world pixels from the headquarters pixel on both axes counts; every 20 pay 1 droplet in the
  paint transaction and the rest waits in `AllianceCashback` until the player leaves the
  alliance. The headquarters pixel is read at most every 30 s per alliance and process.

## Alliance social

Chat, activity feed, contribution table, levels, join requests, invite link limits, the public
alliance page and the alliance template on every member's map (tables `AllianceMessage`,
`AllianceActivity`, `AllianceJoinRequest`, `AllianceMemberPref`, new columns
`AllianceExtra.acceptRequests`, `AllianceExtra.levelSeen`, `AllianceInvite.expiresAt`, `maxUses`,
`uses`; migration `20261212000000_alliance_social`; code in `services/alliance-social.ts`,
`alliance-activity.ts`, `alliance-levels.ts`, routes in `routes/alliance-social.ts`). Every route
needs a session; all but the player's join-request routes need a membership (403 `Forbidden`
without one). Leader = alliance role `admin`. Errors are `{ error, status }`. Text a player
writes is trimmed, refused with control characters, and refused (400 `The text contains
offensive words`), never censored, when the username word filter matches. It is stored and sent
as typed: clients show it as text, never as HTML.

- Levels: the level (1 to 10) comes from the alliance's lifetime pixels and is not stored.
  Thresholds: 0, 10,000, 50,000, 150,000, 400,000, 1,000,000, 2,500,000, 5,000,000, 10,000,000,
  25,000,000. A level only adds a treasury discount: 5% per level above 1, 40% at most, applied
  by the server to every treasury purchase. `GET /alliance` gains `level`, `levelStart`,
  `nextLevelAt` (null at level 10), `discountPercent`, `levels: [{ level, pixels,
  discountPercent }]`, `baseCosts` (the prices before the discount; `costs` are now the prices of
  this alliance), `acceptRequests`, `chatLatestId` (0 without a message) and, for leaders,
  `requests` (open join requests). A level reached since the last look is announced once (a
  conditional update of `levelSeen`): one `level` activity row and a notification to each leader.
- `GET /alliance/chat[?before=<id>]`: `{ messages: [{ id, userId, name, picture?, body,
  createdAt }], hasMore, canModerate }`. The newest 50 (older than `before`), oldest first.
  `canModerate` is true for a leader. 400 for a bad `before`.
  A message the caller reported carries `reported: true`.
- `POST /alliance/chat`, body `{ body }` (1 to 300 characters): `{ message }`. 403 `Suspended
  accounts cannot post in the chat` for a banned or timed-out account, 400 for bad text, 429 past
  5 messages in 10 s per account. An alliance keeps its newest 500 messages. Every member with an
  open `/live` stream gets the signal `alliance-chat`.
- `DELETE /alliance/chat/:id` (the author or a leader): `{ success: true }`; 403 for another
  member, 404 for an unknown, deleted or foreign message. Sends `alliance-chat` too.
  Messages go with the alliance and with the author's account; a player who leaves no longer
  reads the chat (their messages stay for the members).
- `POST /alliance/chat/:id/report`, body `{ reason?, notes? }` (a member who is not suspended;
  `reason` is a ban reason other than `ip-list`, default `inappropriate-content`; `notes` up to
  500 characters): `{ success: true }`. The report is a ticket about the author in the queue of
  the pixel reports, with no image; its notes hold the message id, the alliance and a copy of the
  text (`chatReportNotes` in services/alliance-social.ts), so the report stays readable after the
  message is deleted. 400 for an own message or bad input, 404 for an unknown, deleted or foreign
  message, 409 `You already reported this message` (once per message and reporter, also after the
  ticket was closed), and the limits of a player report (409 for an open report about the same
  player, 429 past 10 an hour). The staff ticket lists (`GET /moderator/tickets`,
  `/moderator/tickets/browse`, `/moderator/users/tickets`, `/admin/tickets`) add
  `chat: { messageId, allianceId, allianceName, body, notes }` to such a report, read from a
  ticket without an image only; `GET /report-user/mine` lists it like any other report.
- `GET /alliance/activity[?before=<id>]`: `{ entries: [{ id, kind, userId, name, byId?, byName?,
  data, createdAt }], hasMore }`, newest first, 50 per page, 90 days and 500 rows at most.
  `kind`: `join`, `leave`, `removed` and `restored` and `promoted` (with `byId`/`byName`: the
  leader), `claim` (`data: { key, reward }`), `level` (`data: { level }`, no player),
  `template-set` (`data: { name }`), `template-removed`, `request-approved` (with the leader),
  `treasury` (`data: { kind, amount }`: a purchase and its price).
- `GET /alliance/contributions[?sort=week|donated]`: `{ sort, members: [{ userId, name, picture?,
  role, joinedAt, weekPixels, donated }] }`: the top 100 members by pixels since the start of
  the UTC day seven days ago (`UserRegionStats`, as the week ranking) or by droplets given to the
  treasury (the sum of the `donate` ledger rows). Kept 60 s per alliance and sort.
- Invite link (leaders). `GET /alliance/invites` keeps answering `[code]`.
  - `GET /alliance/invite`: `{ code, createdAt, expiresAt, maxUses, uses }`.
  - `PUT /alliance/invite`, body `{ expiresInDays: null | 1 | 7, maxUses: null | 1 | 10 | 50 }`
    (a missing field is null): sets the limits of the current link; the expiry counts from now
    and the uses so far stay. 400 for another value.
  - `POST /alliance/invite/regenerate`, same body: a new code with these limits and 0 uses. The
    old code answers 404 from then on.
  - `POST|GET /alliance/join/:invite` answers 410 `This invite link has expired` or `This invite
    link has no uses left`. A use is counted in the join transaction, under the alliance lock.
- Join requests.
  - `POST /alliances/:id/requests`, body `{ message? }` (200 characters at most): `{ success:
    true }`. 403 for a suspended account, for a player removed from that alliance (`You cannot
    ask to join this alliance`) and when the alliance turned requests off (`This alliance does
    not accept join requests`); 404 unknown alliance; 409 `You are already in an alliance`,
    `Already requested`, or `You have 3 open join requests. Withdraw one first`; 429 past 10
    requests in 10 minutes. The leaders get one notification per requester in 24 hours.
  - `DELETE /alliances/:id/requests`: withdraws the caller's request; 404 without one.
  - `GET /alliance/requests/mine`: `{ requests: [{ allianceId, name, message, createdAt }], max: 3 }`.
  - `GET /alliance/requests` (leader): `{ acceptRequests, requests: [{ userId, name, picture?,
    pixelsPainted, message, createdAt }] }`, oldest first.
  - `POST /alliance/requests/approve`, body `{ userId }` (leader): the join transaction of an
    invite; `{ success: true }`. 404 when the request is gone (withdrawn, answered, or the player
    joined elsewhere: every join and every new alliance removes all open requests of the player),
    409 `This player joined another alliance` or `This player was removed from the alliance.
    Allow them back first`. The player is notified.
  - `POST /alliance/requests/decline`, body `{ userId }` (leader): `{ success: true }`, 404
    without a request. The player is notified and may ask again.
  - `PUT /alliance/requests/settings`, body `{ acceptRequests: boolean }` (leader):
    `{ success: true, acceptRequests }`. Default on. Open requests stay.
- Alliance template on the member's map. The client shows the alliance template to every member
  without a copy in their account templates.
  - `GET /alliance/template/placement`: `{ template: { name, gx, gy, w, h, naturalW, naturalH,
    imageHash, imageMime, setAt } | null, hidden }`. No progress count, so it is cheap.
  - `PUT /alliance/template/hidden`, body `{ hidden: boolean }`: `{ success: true, hidden }`.
    Kept per account (`AllianceMemberPref`) until the player leaves the alliance.
  - Setting or removing the template sends the signal `alliance-template` to the members online.
- `GET /alliances/:id` (public, `Cache-Control: public, max-age=60`, kept 60 s on the server, 120
  requests a minute per address): `{ id, name, description, avatarHash, bannerHash, level,
  members, pixelsPainted, rank, createdAt, hq, acceptRequests, topMembers: [{ id, name,
  pixelsPainted }] }`. `hq` is `{ latitude, longitude }` only when the headquarters is public,
  else null. `rank` is the place by lifetime pixels. `topMembers`: the 10 members with the most
  lifetime pixels. 404 for an unknown id. Nothing else of the alliance or its members is sent.
- Link preview: `/alliance/<id>` (the page of the SPA) previews as the alliance name with its
  member and pixel counts, and a picture of the headquarters when that is public.
- Live signals (`GET /live`): `alliance-chat` and `alliance-template`, to members only.
- Clean-up: the last member out removes messages, activity rows and requests of the alliance;
  deleting an account removes its messages and requests.

## Profiles and social

Services `src/services/profile.ts`, `friends.ts`, `achievements.ts`, `streak.ts`, `wrapped.ts`;
routes `src/routes/users.ts`; tables `Friendship`, `UserSocialSettings`, `ProfileShowcase`,
`UserAchievement`, `UserStreak`, `StreakClaim` (migration `20261215000000_profiles_social`).
Refusals answer `{ error, status }`. Writes count against 30 a minute per account (`429`).
Deleting an account deletes its rows of the six tables.

| Route | Auth | Purpose |
|---|---|---|
| `GET /users/:id` | public (a session adds `friend`) | The profile of a player: `id`, `name` (display name), `picture?`, `equippedFlag`, `level` (the level the app shows), `pixelsPainted` (lifetime), `rank` (all-time player board, `null` without a pixel, kept 5 minutes), `milestone?`, `topPainter?`, `alliance` (`{ id, name }` or `null`), `memberSince` (`"YYYY-MM"`), `streak` (`{ current, best }`), `achievements`, `showcase`, `lastPixel?` (`{ latitude, longitude }`, only while the player shows the last pixel), `acceptsFriendRequests`, `own?` (the caller's own profile), `friend?` (`none`, `outgoing`, `incoming`, `friends`; signed-in callers, not on the own profile). A banned account answers `{ id, name, suspended: true }` and nothing else. An unknown, deleted, disabled or system account, or an id that is not a number, is `404`. Never the e-mail, addresses, the Discord name or id, the role or the unlocked flags. 120 a minute per address. |
| `GET /users/:id/showcase/:slot.png` | public | PNG of one showcase slot (0 to 2), cut from the live canvas at its natural size; unpainted pixels are transparent. Kept 60 seconds (`Cache-Control: public, max-age=60`). `404` for an empty slot or an account without a public profile. |
| `PUT /me/showcase/:slot` | session, not suspended | `{ title, x, y, w, h }`: sets the slot (replaces it) to a rectangle of the canvas in world pixels. Title 1 to 40 characters, no control characters, word filter of the user names; each side 16 to 512; inside the canvas. Answers `{ success, entry }`. |
| `DELETE /me/showcase/:slot` | session | Empties the slot. |
| `GET /friends` | session | `{ friends, incoming, outgoing, limits }`. A friend: `{ id, name, picture?, equippedFlag, online, since, lastPixel? }`, online first, then by name. `online` is true while the friend has the game open and shows it. `lastPixel` only while the friend shows the last pixel. A request: `{ id, name, picture?, equippedFlag, createdAt }`. Banned and deleted accounts are left out. |
| `POST /friends/request` | session, not suspended | `{ userId }`. Answers `{ success, state }`: `outgoing`, or `friends` when that player had asked the caller. `400` yourself or a bad id, `404` unknown, `403` a banned player or one who takes no requests, `409` already friends, already asked, 200 friends, or 50 open requests. The receiver gets one notification (icon `friend`) per sender a day. |
| `POST /friends/accept` | session, not suspended | `{ userId }`: accepts that player's request (`404` without one, `409` when a list is full). The sender gets a notification. |
| `POST /friends/decline` | session | `{ userId }`: removes that player's request. No notification. |
| `POST /friends/remove` | session | `{ userId }`: ends the friendship, or takes back the caller's own request. No notification. |
| `POST /me/social-settings` | session | `{ showOnline?, allowFriendRequests?, showDiscord? }` (booleans, at least one). Answers `{ success, social }`. All are on without a row. `showDiscord` off (migration `20261227000000_show_discord`): `discord` and `discordUserId` of the pixel info and `discord` of the leaderboards stay empty. In the pixel info, staff and the player still see them. |
| `POST /me/streak/claim` | session, not suspended | Pays today's streak reward once: `{ success, reward, droplets, streak }`. `400` before a pixel was painted today (UTC), `409` when today was claimed. |
| `GET /me/wrapped` | session, owner only for now | The caller's year (`?year=`, 2025 to the current year; the current one by default): `pixels`, `activeDays`, `bestDay`, `longestStreak`, `busiestMonth`, `months` (12 numbers), `topRegions`, `topCountries`, `countries`, `rank` (among all players by pixels of that year), `events` (`{ joined, droplets }`, typed events), `alliance` (the current one), `donated`, `streakDroplets`, `friendsMade`. Anyone outside the audience gets `404`. The audience is `WRAPPED_AUDIENCE` in `src/services/wrapped.ts` (`"owner"`; set `"everyone"` to release it). |
| `GET /report-user/mine` | session | The caller's own reports, newest first, 20 a page (`?page=`): `{ reports, page, pageSize, total }`, a report being `{ id, createdAt, reportedUserId, reportedName, reason, status }`. `status` is `review` (open), `action` (timeout or ban, not told apart) or `none` (ignored). Never the moderator, the notes, the picture or the place. |

`GET /me` adds `streak` (`{ current, best, paintedToday, claimedToday, nextReward, rewards, resetsAt }`)
and `social` (`{ showOnline, allowFriendRequests, showDiscord }`). `GET /me` is sent with `no-store`.
`GET /site/config` (public) answers `{ signupEmail, email, paintArea: { x0, y0, x1, y1 } | null }`.

- **Friends.** One `Friendship` row per pair. Both players get the live signal `friends` after a
  change and refetch `GET /friends`.
- **Streak.** A day counts when the player painted at least one pixel on that UTC day (the day
  buckets of `UserRegionStats`; the paint path is not touched, the streak is brought up to date
  when it is read). A missed day shows 0. The reward of streak day n is 50 x min(n, 7) droplets.
- **Achievements.** The catalogue is `ACHIEVEMENTS` in `src/services/achievements.ts`: `pixels`,
  `streak`, `days`, `regions`, `events`, `event-wins`, `donations`, `friends`, `templates`, each
  with 3 to 5 tiers. An entry of a profile is `{ code, tiers, tier, unlockedAt, progress? }`
  (`tier` 0 = locked; `progress` only on the own profile). A reached tier is stored once and
  announced once (icon `achievement`, one notification for all tiers of one evaluation).
  Evaluated when a profile is opened (another player's at most once a minute) and after a friend
  or streak action; never in the paint path. No droplets. The milestone badges are unchanged.
- **Link preview.** A crawler that asks for `/u/:id` gets the player's name, level and pixels.

## Account linking

Service `src/services/link.ts`; routes `src/routes/link.ts`; tables `LinkRequest`, `UserLink`
(migration `20261216000000_link_form`). Refusals answer `{ error, status }`. Deleting an account
deletes its rows of both tables.

An account is **linked** when its email is verified, Discord is linked, or an admin approved its
link form (a `UserLink` row). `isLinkedAccount` in the service is the one rule.

| Setting (`.env`) | Default | Meaning |
|---|---|---|
| `REQUIRE_LINKED_TO_PAINT` | `false` | `true`: `POST /:season/pixel/:tileX/:tileY` answers `403 { error, code: "link_required", status }` for an account that is not linked. Staff (moderators, admins, the owner) are exempt. Checked after the suspension checks, before the human check. At start the server logs a warning when this is on and no way to link exists (no `SMTP_HOST`, no Discord, form off). |
| `REQUIRE_LINKED_FOR_SOCIAL` | `false` | `true`: `403 { error, code: "link_required", status }` for an account that is not linked on `POST /alliance`, `/alliance/treasury/donate`, `/alliance/chat`, `/users/:id/kudos`, `/friends/request`, `/event/polls/:pollId/vote`, `/gallery`, `/me/profile-picture` and `PUT /me/showcase/:slot`. Event droplets of such an account go to `HeldDroplets` (migration `20261226000100_held_droplets`) and are paid by the event sweep within 30 seconds of linking. Staff are exempt. `GET /me` answers `socialRequiresLink` and `heldDroplets`. |
| `EMAIL_ENABLED` | `true` | `false`: `POST /register` neither needs nor stores an email, `/me/email` answers 503, no mail goes out (reset links included, whatever `SMTP_HOST` says) and `linkMethodsOffered().email` is false. Accounts that verified an email before stay linked. |
| `PAINT_AREA` | empty | `x0,y0,x1,y1` in tiles, corners included; `x0` above `x1` goes round the edge of the world. A paint outside answers 400 `Painting is only open inside the marked area.` (admins are exempt). A value that cannot be read limits nothing and is logged. |
| `LINK_FORM_ENABLED` | `false` | `true`: players can send the link form. |
| `LINK_FORM_QUESTIONS` | one question | Up to 5 questions separated by `\|`, 120 characters each. Default: "Who are you and how did you find this server?" |

| Route | Auth | Purpose |
|---|---|---|
| `GET /link/config` | public | `{ paintRequiresLink, methods: { email, discord, form } }`: the rule and the ways to link that this server offers. |
| `GET /me/link-form` | session | `{ enabled, questions, maxAnswerLength, linked, linkMethods: { email, discord, form }, offered: { email, discord, form }, paintRequiresLink, status, request, retryAt }`. `status`: `none`, `pending`, `approved`, `declined`. `request` is the caller's own latest request (`{ id, status, answers: [{ question, answer }], staffNote, createdAt, decidedAt }`; `staffNote` only after a decline) or `null`. `retryAt`: when a new request is possible after a decline (24 hours), else `null`. With the form off: `enabled: false`, no questions. |
| `POST /me/link-form` | session, not suspended | `{ answers: string[] }`, one answer per question: trimmed, 1 to 500 characters, line breaks allowed, other control characters refused (`400`). `404` with the form off, `403` suspended, `409` linked already, a pending request, or a decline less than 24 hours ago (with `retryAt`). 5 an hour per account (`429`). Answers `{ success, ... }` with the fields of the `GET`. Staff get the live signal `link-request`. |
| `GET /admin/link-requests` | admin | `?status=` `pending` (default, oldest first), `approved`, `declined`, `all` (newest first); `?page=`, 20 a page. `{ requests, page, pageSize, total, pending }`; a request: `{ id, userId, name, username, accountCreatedAt, pixelsPainted, banned, formLinked, answers, status, staffNote, decidedBy, decidedByName, createdAt, decidedAt }`. `400` for an unknown status or page. |
| `GET /admin/link-requests/pending-count` | admin | `{ count }`. |
| `POST /admin/link-requests/:id/approve` | admin | Approves a pending request and links the account. `404` unknown, `409` decided already. The player gets a notification and the live signal `link`. Moderation log `link-approve`. |
| `POST /admin/link-requests/:id/decline` | admin | `{ note? }` (200 characters at most, one line; shown to the player). Same answers as approve. Moderation log `link-decline`. |
| `POST /admin/users/unlink-form` | admin | `{ userId }`: removes the form link (`404` without one). The player gets a notification and the live signal `link`. Moderation log `link-remove`. |

`GET /me` adds `linked`, `linkMethods` (`{ email, discord, form }`: how this account is linked),
`linkForm` (`{ enabled, status }`) and `paintRequiresLink`.

- **Privacy.** The answers leave the server only in the admin routes and in the caller's own
  `GET /me/link-form`. The player never learns which admin decided.
- **Cooldown.** A form link recharges like a verified email (`EMAIL_VERIFIED_COOLDOWN_MS`) in the
  paint path, the store and `GET /me`. The time of the "charges are full" DM does not count it.
- **Username and password changes** accept a form link like a verified email or Discord.

## Area rollback

Admins and the owner (a moderator gets 403). Body of both routes:
`{ season?, x0, y0, x1, y1, from, to, userId? }` with world pixel coordinates (the limits of
`POST /moderator/pixels/clear-area`: 1 000 000 pixels, 4 x 4 tiles) and ISO-8601 times.

- `POST /admin/pixels/rollback/preview` -> `{ painted, painters, kept, max }`. Nothing changes.
- `POST /admin/pixels/rollback` -> `{ removed, batchId, kept }`. The pixels painted in the window
  (by `userId` when given) that are still live go to the recycle bin as one batch, cause
  `area-wipe`; `POST /moderator/pixels/restore` with that batch undoes the rollback. One
  moderation log entry, action `area-rollback`, holds the rectangle, the window, the count and
  the batch, with a picture. `400` with the counts when `painted` is above `max` (250 000).
- An admin's rollback keeps the owner's pixels (`kept`); `403` when `userId` is the owner.
- What it cannot do: the `Pixel` table keeps only the newest pixel of each coordinate, so the
  pixel that was there before the window is not stored and does not come back. The coordinate
  becomes empty.

## Restore from template

Moderators, admins and the owner (a player gets 403, banned or timed-out staff too). Code:
`services/template-restore.ts`, `routes/template-restore.ts`. Body of both routes:
`{ templateId, confirmCount? }`; `templateId` is one of the caller's own account templates
(`404 Template not found` for any other).

- `POST /moderator/template-restore/preview` -> `{ total, wrong, missing, toRestore, kept, cap,
  overCap }`. `total`: template pixels that are not see-through; `wrong`: the canvas has another
  colour; `missing`: the canvas is empty; `toRestore = wrong + missing`; `kept`: differing pixels
  of protected staff, which stay; `cap` 250 000 (the area rollback's cap). Nothing changes.
- `POST /moderator/template-restore` -> `{ restored, replaced, kept, batchId }`. Counts again,
  then writes the template's colour on every differing pixel. `400` with the counts over the
  cap. With `confirmCount`, `409` with the preview fields when the new `toRestore` is more than
  10% away from it. `429` while another restore of the same staff member runs, and after 20 runs
  in an hour for a moderator.
- The picture is the source: hidden colours are restored, see-through pixels are left alone. The
  canvas side is the stored tile pictures, like the template tool. `400` for a template placed at
  another size than its picture, across the map edge, or on more than 16 tiles.
- A written pixel has the staff member as painter. No charges, droplets, level, counters, event
  scores or `PaintEvent` rows change for them.
- The replaced pixels go to the recycle bin as one batch, cause `template-restore` (their
  painters' counters go down as in an area wipe). `POST /moderator/pixels/restore` with that
  batch undoes the run: the written pixels that nobody painted over are deleted, then the old
  ones come back. A run that only filled empty spots has no batch (`batchId: null`).
- A moderator's run keeps the pixels of other staff, an admin's the owner's (`kept`).
- One moderation log entry, action `template-restore`: template id and name, rectangle, counts,
  batch and paint time, with a picture of the replaced pixels.

## Custom colours

The palette is live (`utils/colors.ts`, migration `20261210000000_custom_colors`). The 64 built-in
colours keep their ids and RGB (0 transparent, 1 to 31 free by default, 32 to 63 premium at 2000
droplets by default). The owner adds custom colours and sets the name, premium flag and price of
any colour.

| Route | Auth | Body | Purpose |
|---|---|---|---|
| `GET /palette` | public | — | `{ version, colors: [{ id, name, hex, paid, price, enabled, custom }] }`: every colour but 0, by id ascending, without a gap (ids 1 to N). `hex` is `#RRGGBB`, upper case. `price` is in droplets and means something only while `paid`. `version` is a number that differs whenever the palette differs (0 for the untouched built-in palette); compare it with `!==`. `Cache-Control: public, max-age=30`. |
| `POST /owner/palette` | owner | `{ name, hex, paid, price }` | Add a custom colour. It gets the next id (64, 65, … 255). `200 { color }`, the same shape as a list entry. `400` for a bad field (`name` 1 to 32 characters after trimming; `hex` `#RRGGBB`; `paid` a boolean; `price` a whole number 0 to 1,000,000, at least 1 when `paid`; `price` may be left out when not `paid`). `409` when another colour has this hex, or when id 255 is taken. |
| `PATCH /owner/palette/:id` | owner | any of `{ name, hex, paid, price, enabled }` | Change a colour. `200 { color }`. `404` for an unknown id and for 0. `400` for a bad field, an empty body, `hex` or `enabled` on a built-in colour, or a premium colour whose price would be 0. `409` when another colour has the new hex, or when the hex would change while a pixel on the canvas or in the recycle bin has this colour. |

- Ids: a colour id is 255 at most (several grids hold one byte per pixel). An id is never reused and
  no colour is ever deleted, so clients can index by id.
- Disabled (`enabled: false`, custom colours only): no paint, no purchase, not accepted in a new
  event template; painted pixels still render and the colour stays in `GET /palette`. A paint with
  it is refused like a colour that is not owned (`403 attempted to paint with a colour that was not
  purchased.`), also for a player who bought it. Enabling it again gives it back.
- No two colours share a hex, built-in or custom, enabled or not: readers of the canvas map RGB
  back to one id.
- Ownership: a colour that is not `paid` is everyone's. A `paid` colour of 32 to 63 is owned through
  bit `id - 32` of `extraColorsBitmap`, as upstream. Any other `paid` colour (1 to 31 made premium,
  or a custom one) is owned through a `UserColor` row; `GET /me` lists these ids as
  `ownedColors: number[]` (ascending) next to `extraColorsBitmap`. A colour made free and premium
  again is still owned by those who bought it. The team colours of a colour clash need no
  ownership, as before.
- `POST /purchase` with `product: { id: 100, variant }`: `variant` is the colour id and the price is
  that colour's `price`. `400` with `Unknown colour`, `This colour is no longer available`
  (disabled) or `This colour is free and needs no purchase`; `409 Already owned`; `403` without
  the droplets. The answer is `{ success: true }`, as before.
- A paint with an id the palette does not have answers `400`, as ids above 63 did before.
- Account templates: `disabled` takes colour ids 1 to 255 (the column is now `VARCHAR(1024)`).
- The server reads the palette before it listens, after every owner write, and once a minute (for
  a second process on the same database). Template progress, alliance template counts and event
  template pictures kept in memory are dropped when it changes.
- Both owner writes go to the moderation log: actions `palette-add` and `palette-edit`, with the
  colour as it is after the write.
- Tables: `PaletteColor` (one row per custom colour, and one per built-in colour the owner
  changed: `custom` false, `r`, `g`, `b` a copy of the built-in) and `UserColor` (`userId`,
  `colorId`). The rollback moves both to the archive database.

## Changed upstream routes

| Route | Change |
|---|---|
| `GET /admin/tickets`, `/admin/closed-tickets`, `/admin/closed-reports` | Optional `?page=&limit=` (page 1–10,000; limit 1–100, 50 when only `page` is given). With either one the answer has a `pagination: { page, limit, total, totalPages }` field next to `tickets`; a bad value answers `400`. Without both, the answer is the full list, as before. `/admin/closed-tickets` with `start` and `end` still answers the moderator statistics (`items`). |
| `GET /v1/autocomplete?text=` | A query of fewer than 2 or more than 191 characters answers an empty list without a search. 120 requests per minute per address (`429` above it). `Cache-Control: public, max-age=300`. The search itself (substring, exact name first, at most 10 results) is unchanged. |
| `GET /leaderboard/…` (the 6 public boards) | `Cache-Control: public, max-age=30, s-maxage=30`. |
| `GET /files/:season/tiles/:x/:y.png` | A strong `ETag` from the millisecond update time; `If-None-Match` wins over `If-Modified-Since` and answers `304`. `Last-Modified` stays for older clients. |
| `GET /health/db` | New: `{ database: "ok" }`, or `503` when the database does not answer. `/health` is unchanged. |

## Behaviour that applies to every route

- **Rate limiting** is on unless `ENABLE_RATE_LIMIT` is `false`, `0`, `off` or `no` (any letter
  case), and is counted per scope (login, signup, reset-request, reset, paint, autocomplete, email
  link) instead of one counter per address.
- **Client addresses** come from `cf-connecting-ip` / `x-forwarded-for` unless
  `TRUST_PROXY_HEADERS` is exactly `false` (any other value, or no value, trusts them).
- **Security headers** on every response: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, a
  `Content-Security-Policy-Report-Only` policy, and HSTS when `NODE_ENV=production`.
- **Cross-site writes** (`POST`, `PUT`, `PATCH`, `DELETE` with `Sec-Fetch-Site: cross-site` or a
  foreign `Origin`) answer `403`. Requests without these headers pass.
- **Bodies**: JSON and text bodies up to 1 MB. Malformed JSON answers `400` (`413` above the
  limit) as JSON, never a stack trace. `HEAD` runs the `GET` route.
- **Unknown paths**: a page load (`GET` with `Accept: text/html`) gets the SPA; any other request
  gets a JSON `404`. Only `/api` and `/api/…` lose the legacy `/api` prefix.
- `POST /alliance/join/:invite` exists alongside the legacy `GET`; the GET form refuses a
  cross-site navigation (`403`).
