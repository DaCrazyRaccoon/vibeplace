# Migrations

The operator procedure (backup, pre-checks, deploy, checks, recovery, rollback) is
`RUNBOOK-DATABASE.md` in the frontend repository. This file holds the rules for this folder.

- **Engine: MariaDB 10.11 or newer.** The history uses MariaDB-only syntax: `DROP INDEX IF EXISTS
  … ON …` in the upstream `20251102041731_drop_indexes_pixel` and in `20260905000002`, and
  `EXECUTE IMMEDIATE … SIGNAL` pre-checks in `20260905000000` and in most `rollback.sql` files.
  MySQL 8 rejects it. `migration_lock.toml` says `mysql` because Prisma has no separate MariaDB
  provider.
- **Apply with `prisma migrate deploy` only** (`npm run db:deploy`), with the migration database
  user, while the app is stopped, after a verified full backup. Never run `prisma db push`,
  `prisma migrate dev`, `prisma migrate reset` or `--accept-data-loss` on a database that has data:
  they change the schema outside the history or drop data. The app does not migrate at start.
- **Folders.** `2025…` and `20260302…` are the 28 upstream migrations (openplaceteam/openplace
  `8918adc`). The 26 later folders (`20260719…`, `20260905…`, `20260926…`) belong to the patch,
  and each has a `rollback.sql` next to its `migration.sql`. Run rollbacks newest first, and only
  through the runbook (Step 6), because a rollback file does not bring back data that the patched
  app wrote. `scripts/return-to-upstream.ts` runs them all in that order.
- **Deferred.** `prisma/deferred/20260905000006_batch6_pixel_bigint` (Pixel id to BIGINT) is not
  in this folder, so `migrate deploy` does not apply it. Its own README says when to move it here.
- **Character set.** Run every manual SQL file with `mariadb --default-character-set=utf8mb4`
  (or start the session with `SET NAMES utf8mb4;`). The MariaDB 10.11 client defaults to utf8mb3
  and damages 4-byte characters (emoji) in names and texts.
- **Line endings.** `.gitattributes` keeps every file here LF. Prisma stores a SHA-256 checksum of
  each `migration.sql`; a CRLF copy on Windows records other checksums than the Linux server.

## Baseline a database that has no migration history

A database built with `prisma db push` (the upstream README recommends it) has no
`_prisma_migrations` table. `migrate deploy` must then learn that the upstream migrations are
already in the schema. Mark EXACTLY the 28 upstream folders as applied, and only after a check
that the database matches the upstream schema. Never mark a patch folder as applied: its SQL
would never run, and the next deploy fails (1146, then P3009).

```bash
# Run from the new release directory. DATABASE_URL = the migration user on the target database.
# 1. The database must match the UPSTREAM schema exactly. Take the schema file of upstream 8918adc,
#    for example from the old release directory or with git:
git show 8918adc:prisma/schema.prisma > /tmp/upstream-schema.prisma
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel /tmp/upstream-schema.prisma --exit-code
#    Exit code 0 = no difference: continue. Exit code 2 = the schema differs: STOP, do not baseline.
# 2. Exactly 28 upstream folders:
ls prisma/migrations | grep -E '^(2025|20260302)' | wc -l      # must print 28
for m in $(ls prisma/migrations | grep -E '^(2025|20260302)'); do npx prisma migrate resolve --applied "$m"; done
# 3. Only the patch migrations are pending now:
npx prisma migrate status
```

Then continue with the runbook (full backup first, then `npx prisma migrate deploy`).
