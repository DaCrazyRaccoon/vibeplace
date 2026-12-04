import { MAX_PIXELS_PER_REQUEST } from "../config/pixel.js";
import { validateColorId, validatePixelCoordinates, validateSeason, validateTileCoordinates } from "./common.js";

export interface PaintPixelsValidationInput {
	season: string;
	tileX: number;
	tileY: number;
	colors: number[];
	coords: number[];
}

export function validatePaintPixels(input: PaintPixelsValidationInput): string | null {
	const { season, tileX, tileY, colors, coords } = input;

	if (!validateSeason(season)) {
		return "Bad Request";
	}

	if (!validateTileCoordinates(tileX, tileY)) {
		return "Bad Request";
	}

	if (!colors || !coords || !Array.isArray(colors) || !Array.isArray(coords)) {
		return "Bad Request";
	}

	if (colors.length * 2 !== coords.length || colors.length > MAX_PIXELS_PER_REQUEST) {
		return "Bad Request";
	}

	// Every colour id and coordinate is checked here (audit D23/BUG-2,
	// BUG-34d): out-of-range ids used to wrap onto real colours and
	// fractional coordinates landed on rounded rows with no PNG write.
	for (const [i, colorId] of colors.entries()) {
		if (!validateColorId(colorId) || !validatePixelCoordinates(coords[i * 2]!, coords[i * 2 + 1]!)) {
			return "Bad Request";
		}
	}

	return null;
}

export interface PixelInfoValidationInput {
	season: string;
	tileX: number;
	tileY: number;
	x: number;
	y: number;
}

export function validatePixelInfo(input: PixelInfoValidationInput): string | null {
	const { season, tileX, tileY, x, y } = input;

	if (!validateSeason(season)) {
		return "Bad Request";
	}

	if (!validateTileCoordinates(tileX, tileY)) {
		return "Bad Request";
	}

	if (!validatePixelCoordinates(x, y)) {
		return "Bad Request";
	}

	return null;
}
