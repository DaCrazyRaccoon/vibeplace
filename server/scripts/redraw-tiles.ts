#!/usr/bin/env tsx
/**
 * Redraws every stored tile PNG from the Pixel table (audit D35, D-12).
 *
 * DRY RUN BY DEFAULT: it prints how many tiles it would redraw. Re-run with
 * --yes to redraw. Each tile is drawn from its pixels and replaces the stored
 * image in one step (the same code as the paint path, with the same row
 * lock), so the running server always serves a complete image. The old
 * script first set every image to NULL and then redrew them one by one.
 *
 * Tiles with the invalid date 0000-00-00 in `updatedAt` (rows written by
 * `INSERT IGNORE`, audit D-12) cannot be read by Prisma (P2020). The script
 * never reads that column; the redraw writes a valid date on those rows.
 *
 *   npx tsx scripts/redraw-tiles.ts          # dry run
 *   npx tsx scripts/redraw-tiles.ts --yes    # redraw
 */
import type { PrismaClient } from "@prisma/client";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export interface TileKey {
	season: number;
	x: number;
	y: number;
}

export interface RedrawResult {
	tiles: number;
	zeroDateTiles: number;
	redrawn: number;
	failed: TileKey[];
}

/** Tile keys in (season, x, y) order. `updatedAt` is not selected: a zero date would throw P2020. */
export function listTiles(db: PrismaClient): Promise<TileKey[]> {
	return db.tile.findMany({
		select: { season: true, x: true, y: true },
		orderBy: [{ season: "asc" }, { x: "asc" }, { y: "asc" }]
	});
}

/** Rows whose `updatedAt` holds the zero date (compared in SQL; Prisma cannot read the value). */
export async function countZeroDateTiles(db: PrismaClient): Promise<number> {
	const rows = await db.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(*) AS n FROM Tile WHERE updatedAt < '1000-01-01'`;
	return Number(rows[0]?.n ?? 0);
}

export async function redrawTiles(db: PrismaClient, options: { apply: boolean; log?: (line: string) => void }): Promise<RedrawResult> {
	const log = options.log ?? console.log;
	const tiles = await listTiles(db);
	const zeroDateTiles = await countZeroDateTiles(db);
	log(`Tiles: ${tiles.length} (${zeroDateTiles} with the invalid date 0000-00-00 in updatedAt).`);
	if (!options.apply) {
		log("Dry run: nothing was redrawn. Re-run with --yes to redraw every tile from its pixels.");
		return { tiles: tiles.length, zeroDateTiles, redrawn: 0, failed: [] };
	}

	const { PixelService } = await import("../src/services/pixel.js");
	const pixelService = new PixelService(db);
	const failed: TileKey[] = [];
	let redrawn = 0;
	for (const tile of tiles) {
		try {
			await pixelService.updatePixelTile(tile.x, tile.y, tile.season);
			redrawn++;
		} catch (error) {
			failed.push(tile);
			log(`Tile ${tile.season}/${tile.x},${tile.y}: redraw failed (${error instanceof Error ? error.message : String(error)}); the stored image is unchanged.`);
		}
		if (redrawn % 100 === 0) log(`Redrawn ${redrawn}/${tiles.length} tiles...`);
	}
	log(`Redrawn ${redrawn}/${tiles.length} tiles; ${failed.length} failed. Tiles with the zero date left: ${await countZeroDateTiles(db)}.`);
	return { tiles: tiles.length, zeroDateTiles, redrawn, failed };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	const { prisma } = await import("../src/config/database.js");
	const result = await redrawTiles(prisma, { apply: hasFlag(argv, "--yes") });
	return result.failed.length === 0 ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main(), async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
