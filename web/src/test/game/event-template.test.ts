/** game/event-template.ts: cutting an image into tile grids. */
import { describe, expect, it } from "vitest";
import { GRID_BYTES, orderTiles, sliceImage, usesPaidColors, type TemplateImage } from "@/game/event-template";
import { PAID_PALETTE_INDEX, PALETTE } from "@/game/palette";

function image(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): TemplateImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(pixel(x, y), (y * width + x) * 4);
  return { width, height, rgba };
}

const free = PALETTE.find((color) => color.index > 0 && color.index < PAID_PALETTE_INDEX)!;
const paid = PALETTE.find((color) => color.index >= PAID_PALETTE_INDEX)!;
const rgbOf = (color: typeof free): [number, number, number, number] => [color.rgba[0], color.rgba[1], color.rgba[2], 255];

describe("sliceImage", () => {
  it("cuts an image along tile borders, row by row", () => {
    const tiles = sliceImage(image(4, 4, () => rgbOf(free)), 2998, 5998, false);
    expect(tiles.map((tile) => [tile.tileX, tile.tileY, tile.total])).toEqual([
      [2, 5, 4],
      [3, 5, 4],
      [2, 6, 4],
      [3, 6, 4],
    ]);
    expect(tiles[0].grid).toHaveLength(GRID_BYTES);
    expect(tiles[0].grid[998 * 1000 + 998]).toBe(free.index);
    expect(tiles[3].grid[1 * 1000 + 1]).toBe(free.index);
    expect(tiles[3].grid[2 * 1000 + 2]).toBe(0);
  });

  it("leaves see-through pixels and empty tiles out", () => {
    const tiles = sliceImage(image(2, 1, (x) => (x === 0 ? [0, 0, 0, 100] : rgbOf(free))), 999, 0, false);
    expect(tiles.map((tile) => [tile.tileX, tile.total])).toEqual([[1, 1]]);
    expect(sliceImage(image(2, 2, () => [0, 0, 0, 0]), 0, 0, false)).toEqual([]);
  });

  it("uses premium colours only when asked", () => {
    const picture = image(1, 1, () => rgbOf(paid));
    const without = sliceImage(picture, 0, 0, false);
    expect(without[0].grid[0]).toBeLessThan(PAID_PALETTE_INDEX);
    expect(usesPaidColors(without)).toBe(false);
    const withPaid = sliceImage(picture, 0, 0, true);
    expect(withPaid[0].grid[0]).toBe(paid.index);
    expect(usesPaidColors(withPaid)).toBe(true);
  });
});

describe("orderTiles", () => {
  const tiles = [
    { tileX: 1, tileY: 1 },
    { tileX: 0, tileY: 1 },
    { tileX: 1, tileY: 0 },
    { tileX: 0, tileY: 0 },
  ];
  it("orders row by row or column by column", () => {
    expect(orderTiles(tiles, "rows").map((t) => `${t.tileX},${t.tileY}`)).toEqual(["0,0", "1,0", "0,1", "1,1"]);
    expect(orderTiles(tiles, "columns").map((t) => `${t.tileX},${t.tileY}`)).toEqual(["0,0", "0,1", "1,0", "1,1"]);
  });
});

describe("gridThumbnail", () => {
  it("shrinks a grid, keeps a lone pixel visible and leaves the rest clear", async () => {
    const { gridThumbnail } = await import("@/game/event-template");
    const grid = new Uint8Array(GRID_BYTES);
    // One target pixel, away from the middle of its 100x100 block.
    grid[105 * 1000 + 903] = free.index;
    const rgba = gridThumbnail(grid, 10);
    expect(rgba).toHaveLength(10 * 10 * 4);
    const offset = (1 * 10 + 9) * 4;
    expect([...rgba.slice(offset, offset + 4)]).toEqual([free.rgba[0], free.rgba[1], free.rgba[2], 255]);
    expect(rgba.filter((_, index) => index % 4 === 3 && index !== offset + 3).every((alpha) => alpha === 0)).toBe(true);
  });
});
