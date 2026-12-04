/**
 * Property tests for bugs that were fixed once: each rule below is the
 * general form of one reported case, checked against random inputs.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  MAX_LATITUDE,
  TILE_COUNT,
  TILE_SIZE,
  WORLD_PIXELS,
  edgeLat,
  edgeLng,
  globalPixelToTilePixel,
  lngLatToPixelIndex,
  lngLatToTilePixel,
  tilePixelToGlobalPixel,
  tilePixelToLngLat,
} from "@/game/coords";
import { MAX_FLAG_ID, MIN_FLAG_ID, decodeFlagsBitmap, encodeFlagsBitmap, isFlagOwned } from "@/game/flags";
import { levelForPixels, levelProgress, pixelsForLevel } from "@/game/levels";
import { PAID_PALETTE_INDEX, TRANSPARENT_INDEX, getClosestColor } from "@/game/palette";
import { en, translate, type TranslationKey } from "@/i18n";
import { formatRelativeTime } from "@/lib/format-time";
import { parsePositiveId, parseWholeNumber } from "@/lib/parse";
import { PIXEL_TILES } from "@/map/constants";
import { pixelSourceTileIds } from "@/map/tile-refresh";

const tile = fc.integer({ min: 0, max: TILE_COUNT - 1 });
const inTile = fc.integer({ min: 0, max: TILE_SIZE - 1 });

describe("pixel placement (misaligned placement, outline alignment)", () => {
  it("the centre of any pixel resolves back to that same pixel", () => {
    fc.assert(
      fc.property(tile, tile, inTile, inTile, (tileX, tileY, x, y) => {
        const { lng, lat } = tilePixelToLngLat(tileX, tileY, x, y);
        expect(lngLatToTilePixel(lng, lat)).toEqual({ tileX, tileY, x, y });
      }),
    );
  });

  it("the same pixel is hit on every repeated copy of the world", () => {
    fc.assert(
      fc.property(tile, tile, inTile, inTile, fc.integer({ min: -3, max: 3 }), (tileX, tileY, x, y, turns) => {
        const { lng, lat } = tilePixelToLngLat(tileX, tileY, x, y);
        expect(lngLatToTilePixel(lng + 360 * turns, lat)).toEqual({ tileX, tileY, x, y });
      }),
    );
  });

  it("any map position, however far out, lands on a real pixel", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: -1e3, max: 1e3, noNaN: true }),
        (lng, lat) => {
          const { globalX, globalY } = lngLatToPixelIndex(lng, lat);
          expect(Number.isInteger(globalX)).toBe(true);
          expect(Number.isInteger(globalY)).toBe(true);
          expect(globalX).toBeGreaterThanOrEqual(0);
          expect(globalX).toBeLessThan(WORLD_PIXELS);
          expect(globalY).toBeGreaterThanOrEqual(0);
          expect(globalY).toBeLessThan(WORLD_PIXELS);
        },
      ),
    );
  });

  it("a pixel's centre lies inside the outline drawn for it", () => {
    fc.assert(
      fc.property(tile, tile, inTile, inTile, (tileX, tileY, x, y) => {
        const { globalX, globalY } = tilePixelToGlobalPixel(tileX, tileY, x, y);
        const { lng, lat } = tilePixelToLngLat(tileX, tileY, x, y);
        expect(lng).toBeGreaterThan(edgeLng(globalX));
        expect(lng).toBeLessThan(edgeLng(globalX + 1));
        expect(lat).toBeLessThan(edgeLat(globalY));
        expect(lat).toBeGreaterThan(edgeLat(globalY + 1));
        expect(Math.abs(lat)).toBeLessThanOrEqual(MAX_LATITUDE);
      }),
    );
  });

  it("splitting a pixel into tile and offset and joining it again changes nothing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: WORLD_PIXELS - 1 }),
        fc.integer({ min: 0, max: WORLD_PIXELS - 1 }),
        (globalX, globalY) => {
          const p = globalPixelToTilePixel(globalX, globalY);
          expect(tilePixelToGlobalPixel(p.tileX, p.tileY, p.x, p.y)).toEqual({ globalX, globalY });
        },
      ),
    );
  });
});

describe("pixel tile pieces (uneven pixel sizes on phones)", () => {
  it("the pieces of any tile cover it exactly once at every zoom", () => {
    fc.assert(
      fc.property(tile, tile, (tileX, tileY) => {
        const ids = pixelSourceTileIds([{ tileX, tileY }]);
        expect(new Set(ids.map((id) => `${id.z}/${id.x}/${id.y}`)).size).toBe(ids.length);
        for (let z = PIXEL_TILES.minzoom; z <= PIXEL_TILES.maxzoom; z++) {
          const atZoom = ids.filter((id) => id.z === z);
          const scale = 2 ** (z - PIXEL_TILES.nativeZoom);
          expect(atZoom).toHaveLength(Math.max(1, scale * scale));
          for (const id of atZoom) {
            // Every piece (or the one ancestor) belongs to this tile.
            expect(scale >= 1 ? Math.floor(id.x / scale) : Math.floor(tileX * scale)).toBe(scale >= 1 ? tileX : id.x);
            expect(scale >= 1 ? Math.floor(id.y / scale) : Math.floor(tileY * scale)).toBe(scale >= 1 ? tileY : id.y);
          }
          // A piece is a whole number of game pixels wide.
          if (scale >= 1) expect(Number.isInteger(PIXEL_TILES.tileSize / scale)).toBe(true);
        }
      }),
    );
  });

  it("several painted tiles never list a piece twice", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ tileX: tile, tileY: tile }), { maxLength: 6 }), (tiles) => {
        const ids = pixelSourceTileIds(tiles);
        expect(new Set(ids.map((id) => `${id.z}/${id.x}/${id.y}`)).size).toBe(ids.length);
      }),
    );
  });
});

describe("strict number input (\"12abc\" was read as 12)", () => {
  it("accepts every positive whole number exactly, with spaces around it", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (value) => {
        expect(parsePositiveId(` ${value} `)).toBe(value);
        expect(parseWholeNumber(`-${value}`)).toBe(-value);
        expect(parseWholeNumber(`+${value}`)).toBe(value);
      }),
    );
  });

  it("never turns arbitrary text into a number it does not spell", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const id = parsePositiveId(text);
        if (id !== null) {
          expect(/^\d+$/.test(text.trim())).toBe(true);
          expect(BigInt(text.trim())).toBe(BigInt(id));
          expect(id).toBeGreaterThan(0);
        }
        const whole = parseWholeNumber(text);
        if (whole !== null) expect(BigInt(text.trim())).toBe(BigInt(whole));
      }),
    );
  });

  it("rejects a number with anything attached to it", () => {
    fc.assert(
      fc.property(fc.nat(), fc.stringMatching(/^[a-z.,e ]*[a-z.,][a-z.,e ]*$/), (value, junk) => {
        expect(parsePositiveId(`${value}${junk}`)).toBeNull();
        expect(parseWholeNumber(`${value}${junk}`)).toBeNull();
      }),
    );
  });
});

describe("levels (a negative count gave level NaN)", () => {
  it("any pixel count gives a sane progress breakdown", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1_000_000, max: 2_000_000_000 }), (pixels) => {
        const p = levelProgress(pixels);
        for (const value of Object.values(p)) expect(Number.isFinite(value)).toBe(true);
        expect(p.currentLevel).toBeGreaterThanOrEqual(1);
        expect(p.progress).toBeGreaterThanOrEqual(0);
        expect(p.progress).toBeLessThanOrEqual(1);
        expect(p.pixelsToNextLevel).toBeGreaterThanOrEqual(0);
        expect(p.nextLevelPixels).toBeGreaterThan(p.levelStartPixels);
      }),
    );
  });

  it("the bar is inside the level it names: start ≤ painted < next", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_000_000_000 }), (pixels) => {
        const p = levelProgress(pixels);
        expect(p.levelStartPixels).toBeLessThanOrEqual(pixels);
        expect(p.nextLevelPixels).toBeGreaterThan(pixels);
      }),
    );
  });

  it("every level starts on exactly the pixel that reaches it", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20_000 }), (level) => {
        const first = Math.ceil(pixelsForLevel(level));
        expect(levelProgress(first).currentLevel).toBe(level);
        expect(levelProgress(first - 1).currentLevel).toBe(level - 1);
      }),
    );
  });

  it("painting more never lowers the level, and the two formulas undo each other", () => {
    fc.assert(
      fc.property(fc.nat(2_000_000_000), fc.nat(1_000_000), (pixels, more) => {
        expect(levelForPixels(pixels + more)).toBeGreaterThanOrEqual(levelForPixels(pixels));
        expect(pixelsForLevel(levelForPixels(pixels))).toBeCloseTo(pixels, -1);
      }),
    );
  });
});

describe("owned flags", () => {
  const flagId = fc.integer({ min: MIN_FLAG_ID, max: MAX_FLAG_ID });

  it("any set of flags survives being stored and read back", () => {
    fc.assert(
      fc.property(fc.uniqueArray(flagId), (ids) => {
        expect(decodeFlagsBitmap(encodeFlagsBitmap(ids))).toEqual([...ids].sort((a, b) => a - b));
      }),
    );
  });

  it("the fast single-flag check agrees with the full list for any stored value", () => {
    const stored = fc.oneof(
      fc.uniqueArray(flagId).map(encodeFlagsBitmap),
      fc.base64String({ maxLength: 60 }),
      fc.string({ maxLength: 20 }),
    );
    fc.assert(
      fc.property(stored, fc.integer({ min: -5, max: MAX_FLAG_ID + 5 }), (bitmap, id) => {
        expect(isFlagOwned(bitmap, id)).toBe(decodeFlagsBitmap(bitmap).includes(id));
      }),
    );
  });
});

describe("image import colours", () => {
  const channel = fc.integer({ min: 0, max: 255 });

  it("any colour maps to a paintable palette colour, free ones only unless paid is on", () => {
    fc.assert(
      fc.property(channel, channel, channel, channel, fc.boolean(), (r, g, b, a, paid) => {
        const color = getClosestColor({ r, g, b, a }, paid);
        if (a <= 128) {
          expect(color.index).toBe(TRANSPARENT_INDEX);
          return;
        }
        expect(color.index).not.toBe(TRANSPARENT_INDEX);
        if (!paid) expect(color.index).toBeLessThan(PAID_PALETTE_INDEX);
      }),
    );
  });
});

describe("counted text (\"1 members\")", () => {
  const dict = en as Record<string, string>;
  const counted = Object.keys(dict).filter((key) => !key.endsWith(".one") && dict[key].includes("{count}"));
  const withSingular = Object.keys(dict)
    .filter((key) => key.endsWith(".one"))
    .map((key) => key.slice(0, -".one".length));

  it("every singular text belongs to a counted text", () => {
    for (const key of withSingular) expect(dict[key], key).toBeTypeOf("string");
  });

  it("any count is written into the text, and only count 1 gets the singular form", () => {
    fc.assert(
      fc.property(fc.constantFrom(...counted), fc.oneof(fc.constantFrom(0, 1, 2), fc.nat(5_000_000)), (key, count) => {
        const text = translate(key as TranslationKey, { count });
        expect(text).not.toContain("{count}");
        expect(text).toContain(String(count));
        const one = dict[`${key}.one`];
        if (one !== undefined) expect(text === one.replaceAll("{count}", "1")).toBe(count === 1);
      }),
    );
  });
});

describe("relative times", () => {
  it("any moment reads as a past, a future or now, never as a broken number", () => {
    const now = Date.UTC(2026, 11, 4);
    fc.assert(
      fc.property(fc.integer({ min: -4e12, max: 4e12 }), (offset) => {
        const text = formatRelativeTime(new Date(now + offset), now);
        expect(text).not.toMatch(/NaN|Infinity|undefined/);
        if (Math.abs(offset) < 30_000) expect(text).toBe("now");
        else expect(text).toMatch(offset < 0 ? /^\d[\d,]* \w+ ago$/ : /^in \d[\d,]* \w+$/);
        expect(text).not.toMatch(/\b0 /);
      }),
    );
  });
});
