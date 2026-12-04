# Playwright end-to-end suite

The suite drives a **running local preview stack**: the patched backend on
`http://localhost:3010` serves the built SPA, and MariaDB runs in the Docker
container `openplace-preview-db`. The suite signs in, paints pixels and reads
staff data. Never point it at a live server.

## 1. Start the stack

Run `start-preview.cmd` from the repository root (or start the database
container and `npx tsx src` in the backend clone by hand). On the preview
stack, keep `ENABLE_RATE_LIMIT=false` in the backend `.env`: the suite signs in
many times, and the login limiter allows 5 attempts in 5 minutes per IP.

## 2. Seed the accounts (once per stack, safe to repeat)

```sh
cd app
node e2e/seed-preview.mjs
```

The seed script uses plain Node (18 or later) and `docker exec … mariadb`. It:

- registers `player1`, `staffadmin` and `modtester` when they are missing
  (password `preview1234`, address `<name>@e2e.invalid`), and checks that
  each one signs in;
- sets the roles `user`, `admin` and `moderator`;
- writes the synthetic player profile from `baseline/player1-me.json`
  (display name, picture, flags, suspension fields) and adds its favourite
  locations when they are missing;
- paints the pixel from `baseline/known-pixel.json` as the player when
  somebody else painted it last.

It never deletes a row and never changes a password. It overwrites the
display name and the picture of the player account. It refuses any host other
than localhost, 127.0.0.1 and [::1].

## 3. Run the suite

```sh
cd app
npx playwright test --reporter=line
npx tsc -p tsconfig.e2e.json --noEmit   # type check of e2e/ and the config
```

`e2e/global-setup.ts` stops the run with a clear message when `GET /` does not
answer 200 or when an account cannot sign in.

## Environment

| Variable | Default | Use |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:3010` | Target stack. Only localhost, 127.0.0.1 and [::1]. |
| `E2E_ALLOW_REMOTE` | unset | `1` allows another host for the suite (not for the seed). Never production. |
| `E2E_PLAYER` / `E2E_ADMIN` / `E2E_MODERATOR` | `player1` / `staffadmin` / `modtester` | Account names. |
| `E2E_PASSWORD` | `preview1234` | Password of all three accounts. |
| `E2E_PLAYER_PASSWORD` / `E2E_ADMIN_PASSWORD` / `E2E_MODERATOR_PASSWORD` | `E2E_PASSWORD` | Password of one account. |
| `E2E_DB_CONTAINER` / `E2E_DB_NAME` / `E2E_DB_USER` / `E2E_DB_PASSWORD` | `openplace-preview-db` / `openplace` / `root` / `testpass` | Seed script only. |
| `E2E_BACKEND_PRODUCTION` | unset | `1` when the backend runs with `NODE_ENV=production`: the production static-caching test runs and the preview-stack lock-in test is skipped. |
| `CI` | unset | Set: no retry, `test.only` fails the run, traces kept on failure. |

`e2e/helpers.ts` is the one place where the suite reads these variables.

## Baseline files

`baseline/player1-me.json` and `baseline/known-pixel.json` are committed,
**synthetic** fixtures. They hold no real player data. The seed script writes
the same values into the stack, and `baseline.spec.ts` compares the live
answers against them. A missing file fails the test. The suite never records
a baseline from a live stack.

## Tile-refresh benchmark (audit P-6)

`bench-tile-refresh.spec.ts` is skipped unless `E2E_BENCH=1`. It opens the map
signed out (it cannot paint), counts pixel-tile requests and bytes for 60 s
idle and 20 s of scripted panning, and writes JSON to `E2E_BENCH_OUT`
(default `test-results/bench/tile-refresh.json`).

```sh
E2E_BENCH=1 npx playwright test bench-tile-refresh --reporter=line
```

Optional: `E2E_BENCH_VIEW=lat,lng,zoom` (default `48.8494,2.3516,8`),
`E2E_BENCH_IDLE_MS`, `E2E_BENCH_PAN_MS`. Playwright empties `test-results/`
at the start of each run: copy the file to keep it.

`bench-commit-refresh.spec.ts` (also `E2E_BENCH=1`) signs in as player1,
repaints the centre pixel of the Paris deep link (the pixel and colour rule of
`paint.spec.ts`) at zoom 12 and counts the pixel-tile requests in the 3 s
after the commit (default output `test-results/bench/commit-refresh.json`).

```sh
E2E_BENCH=1 npx playwright test bench-commit-refresh --reporter=line
```
