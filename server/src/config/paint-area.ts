import { TILE_COUNT } from "./pixel.js";

/** The tiles players may paint on, corners included. `x0` above `x1` goes round the edge of the world. */
export interface PaintArea {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

let warned: string | null = null;

/**
 * PAINT_AREA="x0,y0,x1,y1" in tiles: players paint only there, admins
 * everywhere. Unset or empty = the whole world. A value that cannot be read
 * is logged once and limits nothing. Read on every call, so a test can switch it.
 */
export function paintArea(): PaintArea | null {
	const raw = process.env["PAINT_AREA"]?.trim() ?? "";
	if (raw === "") return null;
	const parts = raw.split(",")
		.map(part => part.trim());
	const [x0, y0, x1, y1] = parts.map(Number) as [number, number, number, number];
	if (parts.length === 4 && parts.every(part => /^\d{1,4}$/.test(part)) && [x0, y0, x1, y1].every(tile => tile < TILE_COUNT) && y0 <= y1) {
		return { x0, y0, x1, y1 };
	}
	if (warned !== raw) {
		warned = raw;
		console.warn(`[config] PAINT_AREA=${JSON.stringify(raw)} is not "x0,y0,x1,y1" in tiles from 0 to ${TILE_COUNT - 1}; painting is not limited`);
	}
	return null;
}

export function tileInPaintArea(area: PaintArea, tileX: number, tileY: number): boolean {
	if (tileY < area.y0 || tileY > area.y1) return false;
	return area.x0 <= area.x1 ? tileX >= area.x0 && tileX <= area.x1 : tileX >= area.x0 || tileX <= area.x1;
}
