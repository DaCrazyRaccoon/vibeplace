#!/usr/bin/env tsx
/**
 * Recounts `User.pixelsPainted` and `Alliance.pixelsPainted` from the pixels
 * that are on the canvas now (audit D-11).
 *
 * DRY RUN BY DEFAULT: it prints what would change and writes nothing.
 * Re-run with --yes to write.
 *
 * The recount is LOSSY. `pixelsPainted` counts every pixel a player ever
 * painted; the recount counts only the pixels that still stand. A pixel that
 * someone painted over, that staff erased, or that sits in the recycle bin is
 * no longer counted, so most active players get a LOWER count, a lower
 * displayed level and a lower all-time rank. There is no undo except a restore
 * of a backup. Take a full backup first (RUNBOOK-DATABASE.md, Step 1).
 *
 *   npx tsx scripts/update-user-pixels.ts          # dry run
 *   npx tsx scripts/update-user-pixels.ts --yes    # write
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export const HELP = `
Usage: npx tsx scripts/update-user-pixels.ts [--yes]

Recounts User.pixelsPainted (role "user" only) and Alliance.pixelsPainted from
the pixels that are on the canvas now.

Without --yes this is a dry run: it prints the differences and writes nothing.

WARNING: the recount is lossy. Pixels that were painted over, erased or moved
to the recycle bin are no longer counted, so most active players get a lower
count, level and rank. Take a full database backup first
(RUNBOOK-DATABASE.md, Step 1). Only a backup restore undoes it.

Options:
  --yes        write the new counts
  --dry-run    accepted for compatibility (the default; wins over --yes)
  --help, -h   show this help
`;

export const LOSS_WARNING = "WARNING: the recount is lossy. Pixels that were painted over, erased or moved to the recycle bin are no longer counted. Only a backup restore undoes it.";

/** Rows per page. Users are read in id order with a cursor (the old skip/take paging had no order). */
export const BATCH_SIZE = 100;

export interface PixelCountChange {
	id: number;
	name: string;
	current: number;
	actual: number;
}

export interface RecountResult {
	users: PixelCountChange[];
	alliances: PixelCountChange[];
	applied: boolean;
}

export interface RecountOptions {
	apply: boolean;
	log?: (line: string) => void;
}

/** Users (role "user") whose stored count differs from the number of their standing pixels. */
export async function findUserChanges(db: PrismaClient, batchSize = BATCH_SIZE): Promise<PixelCountChange[]> {
	const changes: PixelCountChange[] = [];
	let lastId: number | undefined;
	for (;;) {
		const users = await db.user.findMany({
			where: { role: "user", ...(lastId === undefined ? {} : { id: { gt: lastId } }) },
			select: { id: true, name: true, pixelsPainted: true },
			orderBy: { id: "asc" },
			take: batchSize
		});
		const last = users.at(-1);
		if (!last) break;
		lastId = last.id;

		const counts = await db.$queryRaw<{ paintedBy: number; count: bigint }[]>`
			SELECT paintedBy, COUNT(*) AS count
			FROM Pixel
			WHERE paintedBy IN (${Prisma.join(users.map(u => u.id))})
			GROUP BY paintedBy
		`;
		const byUser = new Map(counts.map(c => [Number(c.paintedBy), Number(c.count)]));
		for (const user of users) {
			const actual = byUser.get(user.id) ?? 0;
			if (actual !== user.pixelsPainted) {
				changes.push({ id: user.id, name: user.name, current: user.pixelsPainted, actual });
			}
		}
		if (users.length < batchSize) break;
	}
	return changes;
}

/** Alliances whose stored count differs from the standing pixels that members painted after they joined. */
export async function findAllianceChanges(db: PrismaClient): Promise<PixelCountChange[]> {
	const alliances = await db.alliance.findMany({
		where: { pixelsPainted: { gt: 0 } },
		select: { id: true, name: true, pixelsPainted: true },
		orderBy: { id: "asc" }
	});
	const changes: PixelCountChange[] = [];
	for (const alliance of alliances) {
		const rows = await db.$queryRaw<{ total: bigint | number | null }[]>`
			SELECT COUNT(*) AS total
			FROM Pixel p
			INNER JOIN User u ON p.paintedBy = u.id
			WHERE u.allianceId = ${alliance.id}
			AND u.allianceJoinedAt IS NOT NULL
			AND p.paintedAt >= u.allianceJoinedAt
		`;
		const actual = Number(rows[0]?.total ?? 0);
		if (actual !== alliance.pixelsPainted) {
			changes.push({ id: alliance.id, name: alliance.name, current: alliance.pixelsPainted, actual });
		}
	}
	return changes;
}

function describeChange(kind: string, change: PixelCountChange): string {
	const difference = change.actual - change.current;
	return `  ${kind} ${change.name} (ID: ${change.id}): ${change.current} -> ${change.actual} (${difference > 0 ? "+" : ""}${difference})`;
}

/**
 * Finds the differences and writes them only when `apply` is true. The
 * leaderboard cache (LeaderboardView) is not touched: the server's warm-up
 * job rewrites every board within a minute. (The old script deleted every
 * cached row and wrote back only two boards.)
 */
export async function recountPixels(db: PrismaClient, options: RecountOptions): Promise<RecountResult> {
	const log = options.log ?? console.log;
	log(options.apply ? "Mode: WRITE (--yes)." : "Mode: dry run. Nothing is written. Re-run with --yes to write.");
	log(LOSS_WARNING);

	const users = await findUserChanges(db);
	log(`Users with a different count: ${users.length}`);
	for (const change of users.slice(0, 10)) log(describeChange("User", change));
	if (users.length > 10) log(`  ... and ${users.length - 10} more users`);
	const lower = users.filter(c => c.actual < c.current);
	if (lower.length > 0) {
		const lost = lower.reduce((sum, c) => sum + c.current - c.actual, 0);
		log(`  ${lower.length} of them get a LOWER count (${lost} pixels removed from their history).`);
	}

	const alliances = await findAllianceChanges(db);
	log(`Alliances with a different count: ${alliances.length}`);
	for (const change of alliances) log(describeChange("Alliance", change));

	if (!options.apply) {
		log("Dry run: no changes were made.");
		return { users, alliances, applied: false };
	}

	for (let i = 0; i < users.length; i += BATCH_SIZE) {
		const batch = users.slice(i, i + BATCH_SIZE);
		await db.$transaction(batch.map(change => db.user.update({
			where: { id: change.id },
			data: { pixelsPainted: change.actual }
		})));
		log(`Updated ${Math.min(i + BATCH_SIZE, users.length)}/${users.length} users...`);
	}
	for (const change of alliances) {
		await db.alliance.update({ where: { id: change.id }, data: { pixelsPainted: change.actual } });
	}
	log(`Updated ${users.length} users and ${alliances.length} alliances. The leaderboards follow within a minute (server warm-up).`);
	return { users, alliances, applied: true };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	if (hasFlag(argv, "--help", "-h")) {
		console.log(HELP);
		return 0;
	}
	const { prisma } = await import("../src/config/database.js");
	try {
		await recountPixels(prisma, { apply: hasFlag(argv, "--yes") && !hasFlag(argv, "--dry-run") });
		return 0;
	} finally {
		await prisma.$disconnect();
	}
}

if (isMainModule(import.meta.url)) {
	runMain(() => main());
}
