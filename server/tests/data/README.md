# tests/data — data compatibility, migrations and upgrades (area TB5)

These tests protect the data of the live game across an upgrade. They use
two synthetic data samples and the Prisma migration history. Nothing in this
folder reads or writes the preview database or production.

## What is here

| File | Purpose |
|---|---|
| `fixtures/preview-sample.sql` | Synthetic sample in the CURRENT schema: INSERT statements only, one row per line (hex blobs, UTC times). Do not edit by hand. |
| `fixtures/preview-sample.json` | The sidecar: the expected numbers of that sample (row counts, Pixel CRC sum, per-tile PNG length + CRC32, per-user tuples, sample pixels, leaderboard rows) and the named facts the API tests use (`facts`). |
| `fixtures/build-preview-sample.ts` | Generates both files from a fixed seed. It reads no database. |
| `fixtures/upstream-sample.sql` | Synthetic sample in the UPSTREAM schema (openplaceteam/openplace 8918adc, the 28 upstream migrations). Do not edit by hand. |
| `fixtures/build-upstream-sample.ts` | Generates `upstream-sample.sql` from a fixed seed. |
| `fixtures/synthetic.ts`, `fixtures/constants.ts` | Shared generator code (seeded random numbers, bcrypt with seeded salts, the app's email encryption with seeded IVs, tile PNGs, the app's pixel-to-region formula, the SQL writer) and the shared facts (test password, email key, seeds). |
| `checksums.ts` | The reusable checksum module and CLI (`snapshot`, `diff`, `digest`, `digest-diff`), plus `tableContent` / `diffTableContent` (every column of a table as text, blobs as HEX), `tableDigest` (the same text form, chunked by primary key, for the production Pixel table) and `schemaSignature` (columns, indexes and foreign keys from information_schema). |
| `sidecar.ts` | TypeScript shape of the sidecar JSON. |
| `helpers.ts` | SQL splitter and restore runner, scratch-database guard, Prisma CLI runner. |
| `upgrade.ts` | Builds an upstream database (only the 28 upstream migrations) and runs the real patch deployment on it. |
| `fixture-restore.test.ts` | (a) Restores the preview sample into the test database and checks every sidecar number with SQL. |
| `api-on-fixture.test.ts` | (b) Drives the HTTP API on the restored sample: login, `/me` (including the decrypted email), tile PNGs byte for byte, pixel info, leaderboards. |
| `migrations.test.ts` | (c) `prisma migrate deploy` on an empty scratch database, history against the local files, `prisma migrate diff` drift checks, then the sample restored into the migrations-built database. |
| `checksums.test.ts` | (d) Unit and database tests of the checksum module and the helpers. |
| `upgrade-compat.test.ts` | (e) The upgrade compatibility test (audit T-3): upstream database + upstream sample, then the real patch deployment, the boot checks and the app. |
| `upgrade-edge-cases.test.ts` | (f) The upgrade edge cases D-1, D-5, D-6, D-13 and D-18 (fixed in Batch 3), one scratch database each. |
| `return-to-upstream.test.ts` | (g) The way back (audit D-4, Q9): upstream sample → patch deployment → `scripts/return-to-upstream.ts` → every upstream table byte for byte as before, the upstream schema and history, then the patch deploys again. A second scenario plays on the patch before the return. |
| `tile-updated-at.test.ts` | (h) Audit D-12: a new Tile row gets a real `updatedAt`; a legacy zero-date row heals on the first image request. |

## Run the tests

The harness always uses `TEST_DATABASE_URL` (default
`mysql://root:testpass@127.0.0.1:3308/openplace_test`, the local MariaDB
10.11 test container). `DATABASE_URL` from the shell or `.env` is ignored.

```bash
cd openplace
TEST_DATABASE_URL="mysql://root:testpass@127.0.0.1:3308/openplace_test_mine" npx vitest run tests/data
# add TEST_DB_REUSE=1 to keep the harness database and apply only pending migrations
```

`tests/global-setup.ts` drops and re-creates the harness database and builds
it with `prisma migrate deploy` (never `db push`), once per run. A server-side
lock stops two runs from sharing one harness database; give each parallel run
its own `openplace_test_*` name.

Databases that the tests touch:

- The harness database (`TEST_DATABASE_URL`). Every test file empties it (`resetDb()`) before it restores the sample.
- Scratch databases named `<harness database>_<suffix>` (`scratchNameFor()`): `_migrate` and `_migrate_shadow` (`migrations.test.ts`), `_upgrade` (`upgrade-compat.test.ts`), `_edge_d1`, `_edge_d1stop`, `_edge_d5dup`, `_edge_d5null`, `_edge_d6`, `_edge_d13` (`upgrade-edge-cases.test.ts`), `_rtu`, `_rtu_play` and their archive databases `…_patch_archive` (`return-to-upstream.test.ts`). The tests create, fill and drop them.

Every name must be `openplace_test` or start with `openplace_test_`. The guard
applies to `CREATE DATABASE`, `DROP DATABASE`, `resetDb()` and every URL that
the Prisma CLI receives (environment variables and command-line arguments).

## The synthetic samples

Both samples are invented from start to end (audit X-31, owner answer Q18:
the earlier sample held real player data). They contain:

- players with invented names (`player1`, `staffadmin`, …) and the one test password `FIXTURE_PASSWORD` (`fixtures/constants.ts`), stored as bcrypt (cost 10);
- IP addresses from the documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) and emails at example.com / example.org;
- generated block avatars and real tile PNGs drawn from the sample's own pixels, encoded like the paint path of the app;
- invented towns (Amberford, Lonecrest, Saltmarsh, …) on tiles in the open ocean.

In the preview sample the emails are `enc:v1:` ciphertext under
`FIXTURE_EMAIL_KEY`; `api-on-fixture.test.ts` sets that key before the app
loads, so `/me` must return the exact address. The upstream sample keeps two
plaintext emails, as upstream stored them.

The generators are deterministic: the same seed writes the same bytes. Run
them again after a schema change or when a test needs a new fact:

```bash
cd openplace
npx tsx tests/data/fixtures/build-preview-sample.ts    # preview-sample.sql + preview-sample.json
npx tsx tests/data/fixtures/build-upstream-sample.ts   # upstream-sample.sql
```

`build-preview-sample.ts` computes the sidecar from the generated rows; the
tests compute every number again with SQL. When you add a fact that a test
needs, add it to `facts` in the sidecar instead of a literal in the test.

## The upgrade compatibility test

`upgrade-compat.test.ts` answers the owner's requirement: a pre-upgrade
database must move onto the patched backend, and the game must still read it.

1. A scratch database gets ONLY the 28 upstream migrations: `upgrade.ts` copies those folders byte for byte and `migration_lock.toml` into a temporary folder next to a datasource-only `schema.prisma`, and runs `prisma migrate deploy --schema` there.
2. `upstream-sample.sql` is loaded: sentinel users -1/-2, the shared names `carol`/`carol`/`Carol` and `dave`/`dave`, banned and timed-out players, two plaintext emails, alliances, tiles with PNGs and one tile without an image, pixels with and without a region, `UserRegionStats` with NULL keys and three race-duplicate groups, the daily copy, `LeaderboardView` rows with `regionId` NULL, notifications with 4-byte characters, tickets with an image, a note, IPv4 and IPv6 bans, sessions, a reset token and profile pictures.
3. Every column of all 20 upstream tables is read as text (`tableContent`, blobs as HEX).
4. The real patch deployment runs: `prisma migrate deploy` with every local migration. It must apply exactly the patch migrations, leave a history equal to the local files, and `prisma migrate diff` against `schema.prisma` must be empty.
5. Every upstream table and column must be unchanged, except the documented changes: the dedupe renames `<name>_<id>` (`carol_5`, `carol_6`, `dave_8`), each recorded in `UserNameChange`; `UserRegionStats` NULL keys become 0 and duplicates under NULL-as-0 merge onto the lowest id with the same per-user sums, and `UserRegionStats_pre_patch` keeps the original values of every changed or deleted row; the upstream `LeaderboardView` table is kept as `LeaderboardView_pre_patch` and the new one starts empty; the new columns `emailVerified` (all false, audit D-17) and `suspendedAt` are filled as the migrations say.
6. The boot checks (`src/services/boot-checks.ts`) run on the app's own Prisma client. They must report no plaintext email and no missing sentinel. Changes: the two emails become ciphertext of the lower-case address with their lookup hash (`updatedAt` keeps its value); the exact text `Alice@Example.com` goes to `LegacyEmailOriginal`; each renamed player gets one notification, recorded in `UserNameChange`.
7. `src/app.ts` is imported only after `DATABASE_URL` names the scratch database. The test signs in with the old password, reads `/me`, uses an upstream session row, reads both tile PNGs byte for byte, pixel info (a renamed painter and a banned painter), the player and alliance all-time leaderboards, the view-based boards before and after one warm-up, `GET /alliance`, the notifications and the profile pictures, and compares each with the pre-upgrade rows.

`upgrade-edge-cases.test.ts` builds one more upstream database per edge
case. Batch 1 locked D-1, D-5 and D-6 in as `it.fails`; Batch 3 fixed them:

| Case | Result |
|---|---|
| D-1 / D-18: shared names (case, trailing space, accent, 190 characters, a `deleted` account with the most pixels) | The deploy succeeds; `<name>_<id>` fits 191 characters; a `deleted` account never keeps the name; one notification per renamed player |
| D-1: `bob`, `Bob`, `bob_2` with ids 1, 2, 3 (`Bob_2` is taken) | The dedupe migration stops with error 1644 BEFORE it changes a row |
| D-5: duplicate `LeaderboardView (type, mode, entityId)` or `entityId` NULL | The deploy succeeds; the rows stay in `LeaderboardView_pre_patch` |
| D-6: `Alice@example.com` and ` alice@example.com` | The boot checks finish; the second row stays as it is and is logged |
| D-13: negative `pixelsPainted` | Set to 0; the old value stays in `User_pixelsPainted_pre_patch` |

## The way back to upstream

`scripts/return-to-upstream.ts` (dry run by default, `--yes` to change the
database) decrypts the emails, runs every applied patch migration's
`rollback.sql` newest first, brings `UserRegionStatsDaily` level for the
rows played on the patch (`scripts/return-to-upstream.sql`) and verifies the
result with `prisma migrate diff` against the upstream `schema.prisma`
(`git show 8918adc:prisma/schema.prisma`). No rollback drops a table: patch
tables, and the values of dropped patch columns, move to the archive
database `<database>_patch_archive`. `return-to-upstream.test.ts` checks it
byte for byte on the upstream sample.

## Use the checksum helper around a migration

The module is the one checksum tool of the runbook (`RUNBOOK-DATABASE.md` in
the frontend repository, Steps 1.6 and 4.1). `scripts/db-checksums.sh` in the
frontend repository only forwards to it (audit D-16); its old plain-SQL
output is not comparable with this JSON.

Command line:

```bash
cd openplace
# before the migration
DATABASE_URL="mysql://user:pass@host/openplace" npx tsx tests/data/checksums.ts snapshot > before.json
# … backup, migrate (prisma migrate deploy), restart …
DATABASE_URL="mysql://user:pass@host/openplace" npx tsx tests/data/checksums.ts snapshot > after.json
npx tsx tests/data/checksums.ts diff before.json after.json
```

`diff` prints one line per difference and exits 1; it prints `No differences.` and exits 0 when the data is identical. Lines of the form `migration <name>: newly applied` and `migration history table: absent -> present` are expected after a deploy; every other line needs an explanation before the migration is accepted.

On a large production table the full Pixel checksum reads every row. Restrict it with the same predicate before and after, for example:

```bash
npx tsx tests/data/checksums.ts snapshot --pixels-where "id > 155000000" > before.json
```

`digest` covers every column of every row of every table (or `--tables A,B`),
read in primary-key chunks of 50,000 rows, so it also works on the full
production Pixel table (about 5 minutes for 133 million rows on the local
MariaDB 10.11). `--columns-from <earlier digest>` reads only the columns of
that earlier digest (the upstream columns, after a migration added some):

```bash
DATABASE_URL="mysql://…" npx tsx tests/data/checksums.ts digest > before.json
# … migrate, return to upstream …
DATABASE_URL="mysql://…" npx tsx tests/data/checksums.ts digest --columns-from before.json > after.json
npx tsx tests/data/checksums.ts digest-diff before.json after.json   # "No differences." and exit 0 when identical
```

From code (tests, scripts):

```ts
import { snapshot, diffSnapshots, tableContent, diffTableContent, localMigrations,
         appliedMigrations, compareMigrationHistory } from "./checksums.js";

const before = await snapshot(prisma, { pixelsWhere: "tileX = 600 AND tileY = 1100" });
// migrate …
const after = await snapshot(prisma, { pixelsWhere: "tileX = 600 AND tileY = 1100" });
console.log(diffSnapshots(before, after));           // [] when nothing changed

// Every column of one table (reads every row: samples and rehearsal copies only)
const users = await tableContent(prisma, "User");
console.log(diffTableContent(users, await tableContent(prisma, "User", users.columns)));

const report = compareMigrationHistory(localMigrations("prisma/migrations"), await appliedMigrations(prisma));
console.log(report.ok, report.missing, report.checksumMismatch);
```

What each number means:

| Value | Definition |
|---|---|
| `tables[T]` | `SELECT COUNT(*) FROM T` |
| `pixels.crcSum` | `SUM(CRC32(CONCAT_WS('|', id, tileX, tileY, x, y, colorId, paintedBy)))` over the selected Pixel rows, as a decimal string (it exceeds 2^53 on big tables) |
| `pixels.minId`, `pixels.maxId` | id range of the selected rows |
| `tiles[i].length`, `tiles[i].crc32` | `LENGTH(imageData)`, `CRC32(imageData)` per tile |
| `users[i]` | `(id, name, droplets, pixelsPainted, level, role)` per user |
| `migrations` | the rows of `_prisma_migrations`, or `null` when the table does not exist (a `prisma db push` database) |
| `tableContent(T).rows` | every row in primary key order, each column as `CAST(col AS CHAR)` or `HEX(col)`, NULL kept as `null` |

`compareMigrationHistory` checks that every local `prisma/migrations/*/migration.sql` is recorded with the same SHA-256 checksum that Prisma stores, and that no recorded migration is missing locally, unfinished or rolled back.

## Migration integrity test

`migrations.test.ts` rehearses the deployment on an empty database:

1. Create the `_migrate` scratch database (and a shadow database).
2. `prisma migrate status`: every migration is pending, exit code 1.
3. `prisma migrate deploy`: all applied; `_prisma_migrations` has one finished row per local folder, with checksums equal to the local files.
4. `prisma migrate diff --from-url <db> --to-schema-datamodel prisma/schema.prisma --exit-code`: no difference; the same against the harness database.
5. `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <shadow> --exit-code`: no difference.
6. A negative control: a datamodel with one extra model makes the same diff exit 2 with a `CREATE TABLE`.
7. The preview sample restores into the migrations-built database with every sidecar number intact, identical to the same restore into the harness database (both are built by `migrate deploy`, so the migration histories are equal too).

The tests count the migrations from the folder list (audit T-28); only the
28 upstream migrations of 8918adc are a fixed number. Facts the tests record:

- Prisma stores the SHA-256 of the raw bytes of each `migration.sql`. The test `a history recorded from LF files …` shows which files of the current checkout have CRLF endings and would record other checksums than the Linux server.
- Migration `20251102041731_drop_indexes_pixel` uses MariaDB-only `DROP INDEX IF EXISTS … ON` while `migration_lock.toml` says `mysql` (audit 4d / B5-31).
- Migration `20260719000004_account_security` drops the `User_email_key` unique index; uniqueness moves to `emailHash`, which the boot sweep fills (audit 4d / B5-30).
