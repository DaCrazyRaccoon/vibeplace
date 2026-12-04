#!/usr/bin/env tsx
/**
 * Rebuilds `UserRegionStats` from the Pixel table (audit D-11, D35).
 *
 * DRY RUN BY DEFAULT: it prints the counts and what --yes would do, and
 * writes nothing. Re-run with --yes to write.
 *
 * What --yes does, in this order:
 *  1. Sets regionCityId / regionCountryId on every pixel that has none
 *     (computed from the coordinates; Pixel rows are updated).
 *  2. DELETES every UserRegionStats row and rebuilds the table from the
 *     pixels that are on the canvas now, one UTC day at a time. This is
 *     LOSSY: the stats count every paint, the rebuild counts only standing
 *     pixels. Painted-over and erased pixels disappear from the region,
 *     country and alliance boards, and alliance credit moves to each
 *     painter's CURRENT alliance.
 *  3. Rebuilds the global leaderboard views.
 *
 * Take a full backup first (RUNBOOK-DATABASE.md, Step 1). Only a backup
 * restore undoes step 2.
 *
 *   npx tsx scripts/migrate-region-stats.ts          # dry run
 *   npx tsx scripts/migrate-region-stats.ts --yes    # write
 */
import type { PrismaClient } from "@prisma/client";
import { dayBucket } from "../src/utils/day-bucket.js";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export const HELP = `
Usage: npx tsx scripts/migrate-region-stats.ts [--yes]

Rebuilds UserRegionStats from the pixels on the canvas.

Without --yes this is a dry run: it prints the counts and writes nothing.

With --yes:
  1. pixels without a region get one (Pixel rows are updated);
  2. EVERY UserRegionStats row is deleted and rebuilt from the standing
     pixels, per UTC day. Lossy: painted-over and erased pixels are no longer
     counted, and alliance credit moves to each painter's current alliance;
  3. the global leaderboard views are rebuilt.

Take a full database backup first (RUNBOOK-DATABASE.md, Step 1).

Options:
  --yes        write
  --help, -h   show this help
`;

export const LOSS_WARNING = "WARNING: --yes deletes every UserRegionStats row and rebuilds it from the standing pixels. Painted-over and erased pixels are no longer counted. Only a backup restore undoes it.";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface RegionStatsPlan {
	statsRows: number;
	statsPixels: number;
	pixelsTotal: number;
	pixelsWithRegion: number;
	pixelsWithoutRegion: number;
	/** UTC day bucket of the oldest and newest pixel with a region; null when there is none. */
	firstDay: Date | null;
	lastDay: Date | null;
}

export interface MigrateRegionStatsOptions {
	apply: boolean;
	/** Default true. Tests turn it off. */
	rebuildLeaderboards?: boolean;
	log?: (line: string) => void;
}

export interface MigrateRegionStatsResult {
	plan: RegionStatsPlan;
	applied: boolean;
	pixelsUpdated: number;
	statsRows: number;
	statsPixels: number;
}

/** The UTC day buckets from `first` to `last`, both included (dayBucket(), audit D30: readers use UTC days). */
export function utcDays(first: Date, last: Date): Date[] {
	const days: Date[] = [];
	const end = dayBucket(last)
		.getTime();
	for (let t = dayBucket(first)
		.getTime(); t <= end; t += ONE_DAY_MS) {
		days.push(new Date(t));
	}
	return days;
}

async function statsTotals(db: PrismaClient): Promise<{ rows: number; pixels: number }> {
	const rows = await db.userRegionStats.count();
	const sum = await db.userRegionStats.aggregate({ _sum: { pixelsPainted: true } });
	return { rows, pixels: sum._sum.pixelsPainted ?? 0 };
}

/** Read-only: what a rebuild would start from. */
export async function planRebuild(db: PrismaClient): Promise<RegionStatsPlan> {
	const stats = await statsTotals(db);
	const pixelsTotal = await db.pixel.count();
	const pixelsWithoutRegion = await db.pixel.count({ where: { regionCityId: null, regionCountryId: null } });
	const range = await db.$queryRaw<{ minDate: Date | null; maxDate: Date | null }[]>`
		SELECT MIN(paintedAt) AS minDate, MAX(paintedAt) AS maxDate
		FROM Pixel
		WHERE regionCityId IS NOT NULL OR regionCountryId IS NOT NULL
	`;
	const bounds = range[0];
	return {
		statsRows: stats.rows,
		statsPixels: stats.pixels,
		pixelsTotal,
		pixelsWithRegion: pixelsTotal - pixelsWithoutRegion,
		pixelsWithoutRegion,
		firstDay: bounds?.minDate ? dayBucket(new Date(bounds.minDate)) : null,
		lastDay: bounds?.maxDate ? dayBucket(new Date(bounds.maxDate)) : null
	};
}

/** Step 1: region ids for pixels that have none. Pages in id order; updated rows leave the set. */
export async function fillMissingRegions(db: PrismaClient, log: (line: string) => void): Promise<number> {
	const { RegionService } = await import("../src/services/region.js");
	const regionService = new RegionService(db);
	const batchSize = 1000;
	let updated = 0;
	for (;;) {
		const pixels = await db.pixel.findMany({
			where: { regionCityId: null, regionCountryId: null },
			select: { id: true, tileX: true, tileY: true, x: true, y: true },
			orderBy: { id: "asc" },
			take: batchSize
		});
		if (pixels.length === 0) break;

		const before = updated;
		for (const pixel of pixels) {
			try {
				const region = await regionService.getRegionForCoordinates([pixel.tileX, pixel.tileY], [pixel.x, pixel.y]);
				await db.pixel.update({
					where: { id: pixel.id },
					data: { regionCityId: region.cityId, regionCountryId: region.countryId }
				});
				updated++;
			} catch (error) {
				log(`Pixel ${pixel.id}: no region (${error instanceof Error ? error.message : String(error)})`);
			}
		}
		log(`Pixels given a region so far: ${updated}`);
		if (updated === before) {
			log("No pixel of this batch could be updated; stopping instead of reading the same batch again.");
			break;
		}
	}
	return updated;
}

function isLockError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return message.includes("lock") || message.includes("1206") || message.includes("deadlock");
}

/** Step 2: empty UserRegionStats and rebuild it per UTC day from the standing pixels. */
export async function rebuildStats(db: PrismaClient, plan: RegionStatsPlan, log: (line: string) => void): Promise<void> {
	await db.userRegionStats.deleteMany({});
	log("UserRegionStats emptied. Rebuilding per UTC day...");
	if (!plan.firstDay || !plan.lastDay) {
		log("No pixel has a region: nothing to rebuild.");
		return;
	}
	const days = utcDays(plan.firstDay, plan.lastDay);
	for (const [index, day] of days.entries()) {
		const next = new Date(day.getTime() + ONE_DAY_MS);
		for (let attempt = 1; ; attempt++) {
			try {
				await db.$executeRaw`
					INSERT INTO UserRegionStats (userId, regionCityId, regionCountryId, allianceId, timePeriod, pixelsPainted, lastPaintedAt)
					SELECT
						p.paintedBy,
						IFNULL(p.regionCityId, 0),
						IFNULL(p.regionCountryId, 0),
						IFNULL(u.allianceId, 0),
						${day},
						COUNT(*),
						MAX(p.paintedAt)
					FROM Pixel p
					LEFT JOIN User u ON p.paintedBy = u.id
					WHERE (p.regionCityId IS NOT NULL OR p.regionCountryId IS NOT NULL)
						AND p.paintedAt >= ${day} AND p.paintedAt < ${next}
					GROUP BY p.paintedBy, IFNULL(p.regionCityId, 0), IFNULL(p.regionCountryId, 0), IFNULL(u.allianceId, 0)
					ON DUPLICATE KEY UPDATE
						pixelsPainted = VALUES(pixelsPainted),
						lastPaintedAt = VALUES(lastPaintedAt)
				`;
				break;
			} catch (error) {
				if (attempt < 3 && isLockError(error)) {
					await new Promise(resolve => setTimeout(resolve, 200 + attempt * 300));
					continue;
				}
				throw error;
			}
		}
		if ((index + 1) % 30 === 0 || index === days.length - 1) {
			log(`Rebuilt ${index + 1}/${days.length} days (up to ${day.toISOString()
				.slice(0, 10)})`);
		}
	}
}

/** Dry run by default; see the file header for what `apply` does. */
export async function migrateRegionStats(db: PrismaClient, options: MigrateRegionStatsOptions): Promise<MigrateRegionStatsResult> {
	const log = options.log ?? console.log;
	log(options.apply ? "Mode: WRITE (--yes)." : "Mode: dry run. Nothing is written. Re-run with --yes to write.");

	const plan = await planRebuild(db);
	log(`UserRegionStats now: ${plan.statsRows} rows, ${plan.statsPixels} pixels counted.`);
	log(`Pixels: ${plan.pixelsTotal} in total, ${plan.pixelsWithRegion} with a region, ${plan.pixelsWithoutRegion} without.`);
	log(plan.firstDay && plan.lastDay
		? `Days to rebuild (UTC): ${plan.firstDay.toISOString()
			.slice(0, 10)} to ${plan.lastDay.toISOString()
			.slice(0, 10)}.`
		: "Days to rebuild: none.");
	log(LOSS_WARNING);

	if (!options.apply) {
		log(`With --yes: ${plan.pixelsWithoutRegion} pixels get a region, all ${plan.statsRows} stats rows are deleted and rebuilt (about ${plan.pixelsTotal} pixels counted instead of ${plan.statsPixels}), and the leaderboard views are rebuilt.`);
		log("Dry run: no changes were made.");
		return { plan, applied: false, pixelsUpdated: 0, statsRows: plan.statsRows, statsPixels: plan.statsPixels };
	}

	log("Step 1: pixels without a region...");
	const pixelsUpdated = await fillMissingRegions(db, log);
	const rebuildPlan = pixelsUpdated > 0 ? await planRebuild(db) : plan;

	log("Step 2: rebuild UserRegionStats...");
	await rebuildStats(db, rebuildPlan, log);
	const after = await statsTotals(db);
	const withAlliance = await db.userRegionStats.count({ where: { allianceId: { not: 0 } } });
	log(`UserRegionStats after: ${after.rows} rows (${withAlliance} with an alliance, ${after.rows - withAlliance} without), ${after.pixels} pixels counted.`);
	log(after.pixels === rebuildPlan.pixelsWithRegion
		? "Check: the stats count every pixel that has a region."
		: `Check: the stats count ${after.pixels} pixels, but ${rebuildPlan.pixelsWithRegion} pixels have a region. Look at pixels whose painter row is missing.`);

	if (options.rebuildLeaderboards ?? true) {
		log("Step 3: rebuild the global leaderboard views...");
		const { leaderboardService } = await import("../src/services/leaderboard.js");
		await leaderboardService.initializeAllLeaderboards();
	}
	log("Done.");
	return { plan, applied: true, pixelsUpdated, statsRows: after.rows, statsPixels: after.pixels };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	if (hasFlag(argv, "--help", "-h")) {
		console.log(HELP);
		return 0;
	}
	const { prisma } = await import("../src/config/database.js");
	try {
		await prisma.userRegionStats.count();
	} catch {
		console.error("The UserRegionStats table is missing. Apply the migrations first: npx prisma migrate deploy");
		return 1;
	}
	await migrateRegionStats(prisma, { apply: hasFlag(argv, "--yes") });
	return 0;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main(), async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
