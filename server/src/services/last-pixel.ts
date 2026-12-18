import { Prisma, PrismaClient } from "@prisma/client";
import { RegionService } from "./region.js";
import { isHiddenPixel, loadBlindAreas } from "./blind-canvas.js";

export interface LastPixel {
	tileX: number;
	tileY: number;
	x: number;
	y: number;
	latitude: number;
	longitude: number;
}

/** The newest pixel of each account that has one, on the canvas or else in the recycle bin: one backward index read per account. */
export async function lastPixelsOf(prisma: PrismaClient, userIds: number[]): Promise<Map<number, LastPixel>> {
	const found = new Map<number, LastPixel>();
	const ids = [...new Set(userIds.filter(id => Number.isInteger(id) && id > 0))];
	if (ids.length === 0) return found;
	const rows = await prisma.$queryRaw<{ paintedBy: unknown; tileX: number; tileY: number; x: number; y: number }[]>(Prisma.join(
		ids.map(id => Prisma.sql`(SELECT paintedBy, tileX, tileY, x, y FROM Pixel WHERE paintedBy = ${id} ORDER BY paintedAt DESC, id DESC LIMIT 1)`),
		" UNION ALL "
	));
	// An account whose pixels were all removed (a ban moves them to the recycle
	// bin) still shows where it painted: a pixel of its newest removal.
	const live = new Set(rows.map(row => Number(row.paintedBy)));
	const binned = ids.filter(id => !live.has(id));
	if (binned.length > 0) {
		rows.push(...await prisma.$queryRaw<typeof rows>(Prisma.join(
			binned.map(id => Prisma.sql`(SELECT paintedBy, tileX, tileY, x, y FROM DeletedPixel WHERE paintedBy = ${id} ORDER BY deletedAt DESC, id DESC LIMIT 1)`),
			" UNION ALL "
		)));
	}
	// A pixel inside a running blind canvas is not pointed at (services/blind-canvas.ts).
	const blind = await loadBlindAreas(prisma);
	for (const row of rows) {
		if (isHiddenPixel(blind, row.tileX, row.tileY, row.x, row.y)) continue;
		found.set(Number(row.paintedBy), {
			tileX: row.tileX,
			tileY: row.tileY,
			x: row.x,
			y: row.y,
			...RegionService.pixelsToCoordinates([row.tileX, row.tileY], [row.x, row.y])
		});
	}
	return found;
}
