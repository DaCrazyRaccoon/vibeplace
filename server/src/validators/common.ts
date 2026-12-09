import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE, MAX_COLOR_ID } from "../utils/colors.js";

export function validateSeason(season: string): boolean {
	return season === "s0";
}

export function validateTileCoordinates(tileX: number, tileY: number): boolean {
	return Number.isInteger(tileX) && Number.isInteger(tileY) &&
		   tileX >= 0 && tileX < TILE_COUNT &&
		   tileY >= 0 && tileY < TILE_COUNT;
}

/** Colour 0 (erase) or an id of the live palette, disabled colours included: whether it may be painted is the paint path's check. */
export function validateColorId(colorId: number): boolean {
	return Number.isInteger(colorId) && colorId >= 0 && colorId <= MAX_COLOR_ID && (colorId === 0 || COLOR_PALETTE[colorId] !== undefined);
}

export function validatePixelCoordinates(x: number, y: number): boolean {
	return Number.isInteger(x) && Number.isInteger(y) &&
		   x >= 0 && x < TILE_SIZE &&
		   y >= 0 && y < TILE_SIZE;
}

export function validatePaginationPage(page: number): boolean {
	return Number.isInteger(page) && page >= 0;
}

/**
 * Positive integer from a query or body value, or null (audit S10: nine
 * copies of `parseInt(x) || 0` followed by a dead NaN check). Keeps the
 * parseInt leniency the routes always had ("12abc" is 12).
 */
export function parsePositiveInt(value: unknown): number | null {
	const parsed = Number.parseInt(String(value ?? ""), 10);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
