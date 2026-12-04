# Template overlay and share links

The map has a built-in template tool: a player loads an image, places it on the map and sees
which pixels are left to paint, colour by colour.

## What works out of the box

- Loading an image from the player's device and placing it.
- The per-colour "left to place" counts and the progress view.
- Saving templates in the player's browser.
- **Share code:** a locked template becomes a link and a 10-character code. Another player
  opens the link, or pastes the code under **Import code**, and gets the same template at the
  same place. Event templates use the same codes.

## Where the codes are stored

The stack runs a small share service (the `share` container, source in `share/`). It answers
under your site's own address:

| Path | Purpose |
|---|---|
| `/v1/challenge` | The short check a browser passes before it may store a template |
| `/v1/share` | Store a template, answer with its code |
| `/v1/share/<code>` | Read a template |

- A code holds the image, its place on the map and its name. No account data.
- Anyone who has a code can read that template. Codes are random and cannot be listed.
- The same template from the same browser gets the same code again.
- Files live in the `shares` volume. [Backups](backups.md) include them as `shares.tar`.
- Limits per visitor address: 10 new codes and 120 reads a minute, 100 MB of new codes a day.
- All codes together may use 2 GB. When that is full, new codes are refused and old ones keep
  working.

## The human check

With Turnstile keys in `.env` ([bot protection](anti-bot.md)) a player passes the human check
before a code is made. Without keys there is no check, only the limits above. Add the keys
before the site is public: without the check, anyone who can open the site can store data.

## Using another share service

To keep codes somewhere else (a service shared by several sites, for example), set its https
address in `.env` and build again:

```
SHARE_SERVICE_ORIGIN=https://share.example.com
```

```sh
./vibeplace.sh rebuild
```

The other service must answer the same paths and allow your site's address as origin
(its `SHARE_ALLOWED_ORIGINS` setting). Empty means: this stack.

## Running the share service tests

```sh
node --test share/test.mjs
```
