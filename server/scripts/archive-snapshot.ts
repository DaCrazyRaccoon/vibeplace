#!/usr/bin/env tsx
/**
 * Takes a snapshot of the canvas for the archive (src/services/archive.ts).
 *
 * DRY RUN BY DEFAULT: it prints the archive folder, the snapshots it holds
 * and how many tiles a snapshot would read. Re-run with --yes to take the
 * snapshot. The game can keep running. The scheduled snapshots of the server
 * (ARCHIVE_INTERVAL_HOURS) do the same; do not run both at the same minute.
 *
 *   npx tsx scripts/archive-snapshot.ts          # dry run
 *   npx tsx scripts/archive-snapshot.ts --yes    # take a snapshot now
 */
import type { PrismaClient } from "@prisma/client";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export async function archiveSnapshot(db: PrismaClient, options: { apply: boolean; log?: (line: string) => void }): Promise<number> {
	const log = options.log ?? console.log;
	const { archiveDir, archiveKeepDays, listSnapshots, takeSnapshot } = await import("../src/services/archive.js");
	const snapshots = await listSnapshots();
	const tiles = await db.tile.count({ where: { season: 0 } });
	log(`Archive folder: ${archiveDir()}`);
	log(`Snapshots: ${snapshots.length}${snapshots.length > 0 ? ` (newest ${snapshots.at(-1)!.id})` : ""}. Kept: ${archiveKeepDays() > 0 ? `${archiveKeepDays()} days` : "for ever"}.`);
	log(`Tiles to read: ${tiles}, plus the overview tiles above them.`);
	if (!options.apply) {
		log("Dry run: no snapshot was taken. Re-run with --yes to take one.");
		return 0;
	}
	const result = await takeSnapshot(db, { log });
	log(`Snapshot ${result.id}: ${result.entries} tiles, ${result.newBlobs} new images, ${result.newBytes} bytes added.`);
	return 0;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	const { prisma } = await import("../src/config/database.js");
	return await archiveSnapshot(prisma, { apply: hasFlag(argv, "--yes") });
}

if (isMainModule(import.meta.url)) {
	runMain(() => main(), async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
