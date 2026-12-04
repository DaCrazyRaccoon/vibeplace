# Deferred migration: `Pixel.id` and `DeletedPixel.id` to BIGINT

Status: **not part of the current release** (Phase 3 Batch 3, audit D-7,
owner answer Q10). Prisma does not read this folder: `prisma migrate deploy`
only applies the folders in `prisma/migrations/`.

## Why it waits

- The signed INT range ends at 2,147,483,647. The production copy of
  2026-09-18 has `MAX(Pixel.id)` 162,179,564 and `AUTO_INCREMENT`
  162,179,651: 7.6 % of the range.
- Growth: 155,989,219 on 2026-09-04 and 162,179,564 on 2026-09-18, so about
  0.44 million ids per day (a repaint also uses an id). At that rate the
  range lasts about 12 more years.
- The change rebuilds the whole `Pixel` table (MariaDB 10.11 and 12.0 use
  `ALGORITHM=COPY` with `LOCK=SHARED` for it: reads continue, every paint
  waits). Measured on 2026-09-26 on a copy of the 2026-09-18 backup
  (MariaDB 10.11.19, 133,185,209 rows, `Pixel` 14.2 GB of data and indexes):
  the migration took 559 s, `rollback.sql` took 508 s, and the used disk
  grew by 32.3 GB at the peak of the copy (about 2.3 times the table). Keep
  at least 35 GB free (plus the backup) for the window.

## When to apply it

Apply it in a planned maintenance window of its own, before
`SELECT AUTO_INCREMENT FROM information_schema.TABLES WHERE TABLE_NAME = 'Pixel'`
passes 1,000,000,000 (about half of the range). Check that number once a
quarter.

## How to apply it

1. Copy this folder into `prisma/migrations/` under a NEW name with the date
   of that release, for example `20270601000000_pixel_bigint` (a name that
   sorts after every applied migration). Copy `migration.sql` byte for byte.
   In `rollback.sql`, change the migration name in the last line.
2. In `prisma/schema.prisma`, set `id BigInt @id @default(autoincrement())`
   on `Pixel` and on `DeletedPixel`, and run `npx prisma generate`.
3. Code that reads these ids gets `bigint` from the Prisma client, and
   `JSON.stringify` refuses a `bigint`. In the Phase 3 code base:
   `scripts/migrate-pixel-regions.ts` (the `cursor` variable),
   `src/services/pixel.ts` (`getRandomTile`, already wraps the value in
   `Number()`), and the tests that compare pixel ids
   (`tests/paint/paint-service.test.ts`, `tests/data/api-on-fixture.test.ts`).
   Search for `pixel.id`, `deletedPixel` and `_max: { id` before the release.
4. Rehearse on a copy of production: time the migration, check the free
   disk (at least 2.3 times the size of `Pixel` data + indexes), and run
   `rollback.sql` once on the copy.
5. Stop the backend for the window (writes wait for the whole copy).

## Rollback

`rollback.sql` turns both ids back into INT. Its pre-check stops before any
change when an id or the next id no longer fits the INT range.
