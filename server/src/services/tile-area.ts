import sharp, { type OverlayOptions } from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";

/**
 * A rectangle of the canvas (world pixels) stitched from its tiles: a PNG of
 * w x h, empty pixels transparent. `tileAt` reads one tile image, null or
 * undefined for none; past tile 2047 the world starts again at tile 0.
 */
export async function composeTiles(
	area: { x: number; y: number; w: number; h: number },
	tileAt: (tileX: number, tileY: number) => Promise<Buffer | null | undefined>
): Promise<Buffer> {
	const pieces: Promise<OverlayOptions | null>[] = [];
	const lastX = Math.floor((area.x + area.w - 1) / TILE_SIZE);
	const lastY = Math.min(TILE_COUNT - 1, Math.floor((area.y + area.h - 1) / TILE_SIZE));
	const piece = async (tx: number, ty: number): Promise<OverlayOptions | null> => {
		const tile = await tileAt(tx % TILE_COUNT, ty);
		if (!tile) return null;
		const left = Math.max(area.x, tx * TILE_SIZE);
		const top = Math.max(area.y, ty * TILE_SIZE);
		const width = Math.min(area.x + area.w, (tx + 1) * TILE_SIZE) - left;
		const height = Math.min(area.y + area.h, (ty + 1) * TILE_SIZE) - top;
		const { data, info } = await sharp(tile)
			.ensureAlpha()
			.extract({ left: left - tx * TILE_SIZE, top: top - ty * TILE_SIZE, width, height })
			.raw()
			.toBuffer({ resolveWithObject: true });
		return { input: data, raw: { width: info.width, height: info.height, channels: info.channels }, left: left - area.x, top: top - area.y };
	};
	for (let ty = Math.floor(area.y / TILE_SIZE); ty <= lastY; ty++) {
		for (let tx = Math.floor(area.x / TILE_SIZE); tx <= lastX; tx++) pieces.push(piece(tx, ty));
	}
	const layers = (await Promise.all(pieces)).filter(layer => layer !== null);
	return sharp({ create: { width: area.w, height: area.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
		.composite(layers)
		.png({ compressionLevel: 9 })
		.toBuffer();
}
