/**
 * Event templates: turns an image into the per-tile colour grids that a
 * mosaic, tour or tile build event follows.
 *
 * A grid is one game tile: 1000x1000 bytes, row by row, each a palette colour
 * id or 0 for "no target here". The image is placed with its top-left pixel
 * at a world pixel and cut along tile borders. Every image pixel becomes its
 * nearest palette colour; pixels that are mostly transparent are no target.
 */
import { TILE_COUNT, TILE_SIZE } from "@/game/coords";
import { PALETTE, TRANSPARENT_INDEX, isPaidColor, paletteDerived } from "@/game/palette";

export const GRID_BYTES = TILE_SIZE * TILE_SIZE;
/** Longest image edge accepted: 10 tiles. */
export const MAX_TEMPLATE_EDGE = 10_000;

export interface TemplateTile {
  tileX: number;
  tileY: number;
  grid: Uint8Array;
  /** Target pixels in this tile. */
  total: number;
}

export interface TemplateImage {
  width: number;
  height: number;
  /** RGBA, row by row. */
  rgba: Uint8ClampedArray;
}

/** Nearest palette colour of an opaque pixel, remembered per RGB value. */
function colorMatcher(usePaid: boolean): (r: number, g: number, b: number) => number {
  const candidates = PALETTE.filter(
    (color) => color.index !== TRANSPARENT_INDEX && color.enabled !== false && (usePaid || color.access !== "paid"),
  ).map((color) => ({ index: color.index, r: color.rgba[0], g: color.rgba[1], b: color.rgba[2] }));
  const known = new Map<number, number>();
  return (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    const cached = known.get(key);
    if (cached !== undefined) return cached;
    let best = candidates[0].index;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      const distance = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = c.index;
      }
    }
    known.set(key, best);
    return best;
  };
}

/**
 * Cuts an image placed at world pixel (originX, originY) into tile grids.
 * Tiles without any target pixel are left out. Returned row by row
 * (top to bottom, left to right).
 */
export function sliceImage(image: TemplateImage, originX: number, originY: number, usePaid: boolean): TemplateTile[] {
  const match = colorMatcher(usePaid);
  const world = TILE_COUNT * TILE_SIZE;
  const tiles = new Map<string, TemplateTile>();
  for (let y = 0; y < image.height; y++) {
    const gy = originY + y;
    if (gy < 0 || gy >= world) continue;
    const tileY = Math.floor(gy / TILE_SIZE);
    for (let x = 0; x < image.width; x++) {
      const offset = (y * image.width + x) * 4;
      if (image.rgba[offset + 3] <= 128) continue;
      // X goes round the world: a picture across its edge continues at tile 0.
      const gx = (((originX + x) % world) + world) % world;
      const tileX = Math.floor(gx / TILE_SIZE);
      const key = `${tileX},${tileY}`;
      let tile = tiles.get(key);
      if (!tile) {
        tile = { tileX, tileY, grid: new Uint8Array(GRID_BYTES), total: 0 };
        tiles.set(key, tile);
      }
      tile.grid[(gy % TILE_SIZE) * TILE_SIZE + (gx % TILE_SIZE)] = match(
        image.rgba[offset],
        image.rgba[offset + 1],
        image.rgba[offset + 2],
      );
      tile.total++;
    }
  }
  return [...tiles.values()].sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX);
}

/** Tiles in building order: row by row, or column by column. */
export function orderTiles<T extends { tileX: number; tileY: number }>(tiles: T[], order: "rows" | "columns"): T[] {
  return [...tiles].sort((a, b) =>
    order === "rows" ? a.tileY - b.tileY || a.tileX - b.tileX : a.tileX - b.tileX || a.tileY - b.tileY,
  );
}

/** True when the grid uses a colour players have to buy. */
export function usesPaidColors(tiles: TemplateTile[]): boolean {
  return tiles.some((tile) => tile.grid.some((colorId) => isPaidColor(colorId)));
}

/** Reads an image file into RGBA pixels. Rejects when it is no image or too large. */
export async function readImageFile(file: Blob): Promise<TemplateImage> {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width > MAX_TEMPLATE_EDGE || bitmap.height > MAX_TEMPLATE_EDGE) throw new Error("too-large");
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("no-canvas");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: data.width, height: data.height, rgba: data.data };
  } finally {
    bitmap.close();
  }
}

/** Deflates a grid (zlib format) for the upload. */
export async function deflateGrid(grid: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(grid as BufferSource);
      controller.close();
    },
  });
  const reader = source.pipeThrough(new CompressionStream("deflate")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  const packed = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    packed.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return packed;
}

const paletteRgb = paletteDerived(() => new Map(PALETTE.map((color) => [color.index, color.rgba])));

/**
 * A small picture of a grid: `size` x `size` RGBA pixels. Each one takes the
 * colour at the middle of its block, or the first target found in the block,
 * so thin lines stay visible. Pixels without a target are transparent.
 */
export function gridThumbnail(grid: Uint8Array, size: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const block = TILE_SIZE / size;
  for (let ty = 0; ty < size; ty++) {
    const y0 = Math.floor(ty * block);
    const y1 = Math.max(y0 + 1, Math.floor((ty + 1) * block));
    for (let tx = 0; tx < size; tx++) {
      const x0 = Math.floor(tx * block);
      const x1 = Math.max(x0 + 1, Math.floor((tx + 1) * block));
      let colorId = grid[((y0 + y1) >> 1) * TILE_SIZE + ((x0 + x1) >> 1)];
      for (let y = y0; colorId === 0 && y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (grid[y * TILE_SIZE + x] !== 0) {
            colorId = grid[y * TILE_SIZE + x];
            break;
          }
        }
      }
      const color = colorId === 0 ? undefined : paletteRgb().get(colorId);
      if (!color) continue;
      const offset = (ty * size + tx) * 4;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}
