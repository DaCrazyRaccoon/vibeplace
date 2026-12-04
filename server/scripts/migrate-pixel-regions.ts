#!/usr/bin/env tsx
/**
 * Fills regionCityId / regionCountryId on pixels that have none, from their
 * coordinates. Writes Pixel rows (it only fills NULL values).
 *
 *   npx tsx scripts/migrate-pixel-regions.ts
 */
import type { Pixel, PrismaClient } from "@prisma/client";
import type { Region } from "../src/services/region.js";
import { isMainModule, runMain } from "./lib/cli.js";

/** Pixels per page and per transaction. */
export const BATCH_SIZE = 100;

export async function migratePixelRegions(db: PrismaClient, log: (line: string) => void = console.log): Promise<number> {
	const { RegionService } = await import("../src/services/region.js");
	const regionService = new RegionService(db);

	const count = await db.pixel.count({ where: { regionCityId: null } });
	log(`Total pixels to migrate: ${count}`);

	// Pages by id (INT today; BIGINT after the deferred migration in
	// prisma/deferred/, so the type comes from the schema). A pixel whose region
	// cannot be found keeps NULL and is not read again.
	let lastId: Pixel["id"] | undefined;
	let done = 0;
	for (;;) {
		const pixels = await db.pixel.findMany({
			where: { regionCityId: null, ...(lastId === undefined ? {} : { id: { gt: lastId } }) },
			select: { id: true, tileX: true, tileY: true, x: true, y: true },
			orderBy: { id: "asc" },
			take: BATCH_SIZE
		});
		const last = pixels.at(-1);
		if (!last) break;
		lastId = last.id;

		// Regions first, outside the transaction (the lookup can be slow on first use).
		const regions: { id: Pixel["id"]; region: Region }[] = [];
		for (const pixel of pixels) {
			regions.push({ id: pixel.id, region: await regionService.getRegionForCoordinates([pixel.tileX, pixel.tileY], [pixel.x, pixel.y]) });
		}

		await db.$transaction(async (tx) => {
			for (const { id, region } of regions) {
				await tx.pixel.update({
					where: { id },
					data: { regionCityId: region.cityId, regionCountryId: region.countryId }
				});
			}
		});

		done += pixels.length;
		process.stdout.write(`\rUpdated ${done} pixels`);
	}
	log("\nDone");
	return done;
}

if (isMainModule(import.meta.url)) {
	runMain(async () => {
		const { prisma } = await import("../src/config/database.js");
		await migratePixelRegions(prisma);
		return 0;
	}, async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
