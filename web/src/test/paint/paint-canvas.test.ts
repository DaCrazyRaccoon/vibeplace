/**
 * src/map/paint-canvas.ts — the offscreen raster mirror of the paint queue.
 * jsdom has no 2D context, so a recording fake is installed on the canvas
 * prototype; geometry assertions use game/coords as the oracle.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GRID, MAX_DIM, PaintQueueCanvas } from "@/map/paint-canvas";
import type { QueuedPixel } from "@/map/paint-queue";
import { WORLD_PIXELS, globalPixelToLngLat } from "@/game/coords";
import { PALETTE } from "@/game/palette";

interface DrawCall {
  op: "clear" | "fill";
  x: number;
  y: number;
  w: number;
  h: number;
  style?: string;
}

function installFakeContext() {
  const calls: DrawCall[] = [];
  const ctx = {
    fillStyle: "#000000",
    clearRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: "clear", x, y, w, h });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: "fill", x, y, w, h, style: this.fillStyle });
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  return calls;
}

const px = (globalX: number, globalY: number, colorIndex = 7): QueuedPixel => ({
  globalX,
  globalY,
  colorIndex,
  cost: 1,
});

const fills = (calls: DrawCall[]) => calls.filter((c) => c.op === "fill");
const clears = (calls: DrawCall[]) => calls.filter((c) => c.op === "clear");

let calls: DrawCall[];

beforeEach(() => {
  calls = installFakeContext();
});

describe("constructor", () => {
  it("allocates an idle 1×1 canvas (the MapLibre 4 power-of-two workaround is gone, R-70)", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.canvas.width).toBe(1);
    expect(pqc.canvas.height).toBe(1);
    expect(pqc.overflow).toBe(false);
  });

  it("throws when no 2D context is available", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
    expect(() => new PaintQueueCanvas()).toThrow("2d canvas unavailable");
  });
});

describe("coordinates()", () => {
  it("describes the idle allocation as the top-left sliver of the world", () => {
    const pqc = new PaintQueueCanvas();
    const [nw, ne, se, sw] = pqc.coordinates();
    expect(nw[0]).toBe(-180);
    expect(nw[1]).toBeCloseTo(85.05112878, 6);
    expect(ne[0]).toBeCloseTo(globalPixelToLngLat(1, 0).lng, 12);
    expect(se[1]).toBeCloseTo(globalPixelToLngLat(0, 1).lat, 12);
    expect(sw).toEqual([nw[0], se[1]]);
    expect(ne[1]).toBe(nw[1]);
  });

  it("follows the allocated region after a sync", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    // origin (875, 875), 250×250 — see the allocation tests below.
    const [nw, , se] = pqc.coordinates();
    const expectedNw = globalPixelToLngLat(875, 875);
    const expectedSe = globalPixelToLngLat(875 + 250, 875 + 250);
    expect(nw[0]).toBeCloseTo(expectedNw.lng, 12);
    expect(nw[1]).toBeCloseTo(expectedNw.lat, 12);
    expect(se[0]).toBeCloseTo(expectedSe.lng, 12);
    expect(se[1]).toBeCloseTo(expectedSe.lat, 12);
  });
});

/**
 * What MapLibre does with the corners (ImageSource.setCoordinates, 6.11):
 * the tile that holds the source, and each corner rounded to a whole unit
 * (1/8192) of that tile. Returns the largest move of a corner, in game pixels.
 */
function cornerRounding(pqc: PaintQueueCanvas): number {
  const merc = pqc.coordinates().map(([lng, lat]) => ({
    x: (lng + 180) / 360,
    y: (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360,
  }));
  const xs = merc.map((m) => m.x);
  const ys = merc.map((m) => m.y);
  const dMax = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const zoom = Math.max(0, Math.floor(-Math.log(dMax) / Math.LN2));
  const unitsPerPixel = (2 ** zoom * 8192) / WORLD_PIXELS;
  let worst = 0;
  for (const m of merc) {
    for (const value of [m.x, m.y]) {
      const units = value * 2 ** zoom * 8192;
      worst = Math.max(worst, Math.abs(Math.round(units) - units) / unitsPerPixel);
    }
  }
  return worst;
}

describe("grid alignment (queued pixels sat slightly off the tile pixels)", () => {
  // Downtown Toronto, where the report was reproduced, and other places.
  const places: [number, number][] = [
    [572_397, 747_427],
    [1_000, 1_000],
    [1_234_567, 987_654],
    [WORLD_PIXELS - 3, WORLD_PIXELS - 3],
  ];

  it("the old allocation (bbox ± 256 px, any origin) moved the corners", () => {
    // Recorded with the previous code in the browser at [572397, 747427]:
    // 513 px canvas 0.05 px, 1112 px canvas 0.11 px, 2012 px canvas 0.17 px.
    // The same sum for a 513 px canvas at origin 572141:
    const units = (572_141 / WORLD_PIXELS) * 2 ** 11 * 8192;
    expect(Math.abs(Math.round(units) - units)).toBeGreaterThan(0.05);
  });

  it.each([1, 40, 130, 600, 1500, 1990])("a queue %i px wide has corners MapLibre does not move", (span) => {
    for (const [gx, gy] of places) {
      const pqc = new PaintQueueCanvas();
      const farX = Math.min(WORLD_PIXELS - 1, gx + span - 1);
      const farY = Math.min(WORLD_PIXELS - 1, gy + span - 1);
      pqc.sync([px(gx, gy), px(farX, farY)]);
      if (pqc.overflow) continue; // drawn as polygons instead
      expect(pqc.canvas.width % GRID).toBe(0);
      expect(pqc.canvas.height % GRID).toBe(0);
      // Under a millionth of a game pixel: float noise only.
      expect(cornerRounding(pqc)).toBeLessThan(1e-6);
    }
  });
});

describe("sync — allocation", () => {
  it("an empty queue on a fresh canvas is 'none'", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([])).toBe("none");
    expect(calls).toEqual([]);
  });

  it("first pixel allocates the grid cells around the bbox with a 64 px margin and draws it", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(1000, 1000)])).toBe("geometry");
    // 936..1065 on the 125 px grid: 875..1125.
    expect(pqc.canvas.width).toBe(250);
    expect(pqc.canvas.height).toBe(250);
    expect(fills(calls)).toEqual([{ op: "fill", x: 125, y: 125, w: 1, h: 1, style: PALETTE[7].hex }]);
    // clearRect precedes each fill so recolours don't alpha-blend.
    expect(calls[0]).toEqual({ op: "clear", x: 125, y: 125, w: 1, h: 1 });
  });

  it("the margin adds a grid cell only on the sides where a grid line is near", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1062, 1062)]); // 998..1127 → 875..1250
    expect(pqc.canvas.width).toBe(375);
    const centred = new PaintQueueCanvas();
    centred.sync([px(1187, 1187)]); // 1123..1252 → 1000..1375
    expect(centred.canvas.width).toBe(375);
    const inside = new PaintQueueCanvas();
    inside.sync([px(1190, 1190)]); // 1126..1255 → 1125..1375
    expect(inside.canvas.width).toBe(250);
  });

  it("clamps the origin to the world's top-left corner", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0)]);
    expect(pqc.canvas.width).toBe(125);
    expect(pqc.canvas.height).toBe(125);
    expect(fills(calls)[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("clamps the extent to the world's bottom-right corner", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(WORLD_PIXELS - 1, WORLD_PIXELS - 1)]);
    expect(pqc.canvas.width).toBe(125);
    expect(pqc.canvas.height).toBe(125);
    expect(fills(calls)[0]).toMatchObject({ x: 124, y: 124 });
  });

  it("the width and the height follow their own axis", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(255, 100), px(600, 100)]); // x 191..665 → 125..750; y 36..165 → 0..250
    expect(pqc.canvas.width).toBe(625);
    expect(pqc.canvas.height).toBe(250);
  });

  it("the cap is 2000 px per dimension: the grid multiple under the P-29 cap of 2048 (16 MB per frame)", () => {
    expect(MAX_DIM).toBe(2000);
    expect(MAX_DIM % GRID).toBe(0);
  });

  it("caps the allocation at MAX_DIM in each dimension", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(0, 0), px(1990, 0)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(MAX_DIM);
    expect(pqc.canvas.height).toBe(125);
    expect(pqc.overflow).toBe(false);
  });

  it("a bbox that fills MAX_DIM grid cells is allocated without margin so the far pixel fits (B-51)", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(125, 0), px(125 + MAX_DIM - 1, 0)])).toBe("geometry");
    expect(pqc.overflow).toBe(false);
    expect(pqc.canvas.width).toBe(MAX_DIM);
    // Origin x = 125: the canvas covers x = 125..2,124, both pixels inside.
    expect(fills(calls).map((c) => c.x)).toEqual([0, MAX_DIM - 1]);
    const [nw] = pqc.coordinates();
    expect(nw[0]).toBeCloseTo(globalPixelToLngLat(125, 0).lng, 12);
  });

  it("B-51: a later stroke inside a clamped allocation draws incrementally (no reallocation)", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(10_000, 500), px(10_000 + 1999, 500)]);
    calls.length = 0;
    expect(pqc.sync([px(10_000, 500), px(10_000 + 1999, 500), px(11_000, 501)])).toBe("content");
    expect(fills(calls)).toHaveLength(1);
  });

  it("B-51: every drawn pixel lies inside the canvas for a queue bbox near the cap, at any offset to the grid", () => {
    for (const minX of [10_000, 10_001, 10_060, 10_124]) {
      for (const width of [MAX_DIM - 255, MAX_DIM - 148, MAX_DIM - 48, MAX_DIM - 1, MAX_DIM]) {
        calls.length = 0;
        const pqc = new PaintQueueCanvas();
        pqc.sync([px(minX, 500), px(minX + width - 1, 500)]);
        expect(pqc.canvas.width).toBeLessThanOrEqual(MAX_DIM);
        if (pqc.overflow) continue; // the GeoJSON fallback draws it instead
        expect(fills(calls)).toHaveLength(2);
        for (const fill of fills(calls)) {
          expect(fill.x, `bbox ${width} px at ${minX}: fill x`).toBeGreaterThanOrEqual(0);
          expect(fill.x, `bbox ${width} px at ${minX}: fill x`).toBeLessThan(pqc.canvas.width);
          expect(fill.y).toBeGreaterThanOrEqual(0);
          expect(fill.y).toBeLessThan(pqc.canvas.height);
        }
      }
    }
  });

  it("B-51: a MAX_DIM × MAX_DIM queue bbox never allocates a canvas wider than MAX_DIM", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0), px(MAX_DIM - 1, MAX_DIM - 1)]);
    expect(pqc.overflow).toBe(false);
    expect(pqc.canvas.width).toBe(MAX_DIM);
    expect(pqc.canvas.height).toBe(MAX_DIM);
  });

  it("a bbox under MAX_DIM that needs more grid cells than MAX_DIM is drawn as polygons", () => {
    const pqc = new PaintQueueCanvas();
    // 10,060..12,049 is 1,990 px, but on the grid it is 10,000..12,125.
    pqc.sync([px(10_060, 500), px(12_049, 500)]);
    expect(pqc.overflow).toBe(true);
    expect(fills(calls)).toEqual([]);
  });
});

describe("sync — incremental updates", () => {
  it("adding a pixel inside the region is 'content' and draws only the new pixel", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000), px(1001, 1002, 19)])).toBe("content");
    expect(fills(calls)).toEqual([{ op: "fill", x: 126, y: 127, w: 1, h: 1, style: PALETTE[19].hex }]);
  });

  it("recolouring a pixel is 'content' with one redraw", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000, 7)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000, 5)])).toBe("content");
    expect(fills(calls)).toEqual([{ op: "fill", x: 125, y: 125, w: 1, h: 1, style: PALETTE[5].hex }]);
  });

  it("P-52c: the same queue array again (a zoom frame) is 'none' without reading the queue", () => {
    const pqc = new PaintQueueCanvas();
    const queue = [px(1000, 1000), px(1001, 1001)];
    pqc.sync(queue);
    calls.length = 0;
    const iterate = vi.fn(Array.prototype[Symbol.iterator]);
    Object.defineProperty(queue, Symbol.iterator, { value: iterate });
    expect(pqc.sync(queue)).toBe("none");
    expect(iterate).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    // A new array with a change is still drawn.
    expect(pqc.sync([...queue, px(1002, 1002)])).toBe("content");
  });

  it("an unchanged queue is 'none' and draws nothing", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000), px(1001, 1001)]);
    calls.length = 0;
    expect(pqc.sync([px(1001, 1001), px(1000, 1000)])).toBe("none");
    expect(calls).toEqual([]);
  });

  it("removing a pixel is 'content' and clears just that pixel", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000), px(1001, 1001)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000)])).toBe("content");
    expect(calls).toEqual([{ op: "clear", x: 126, y: 126, w: 1, h: 1 }]);
  });

  it("a stroke escaping the region reallocates and redraws everything ('geometry')", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000), px(2500, 1000)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(1750); // 875..2625
    expect(fills(calls)).toHaveLength(2);
  });

  it("draws eraser pixels with the translucent danger fill", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000, 0)]);
    expect(fills(calls)[0].style).toBe("rgba(194, 39, 48, 0.55)");
  });

  it("falls back to black for an unknown palette index", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000, 99)]);
    expect(fills(calls)[0].style).toBe("#000000");
  });
});

describe("sync — emptying and overflow", () => {
  it("emptying a drawn queue resets to 1×1 ('geometry'); emptying again is 'none'", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    expect(pqc.sync([])).toBe("geometry");
    expect(pqc.canvas.width).toBe(1);
    expect(pqc.canvas.height).toBe(1);
    expect(pqc.sync([])).toBe("none");
  });

  it("after a reset the next pixel reallocates (mirror is empty)", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    pqc.sync([]);
    expect(pqc.sync([px(1000, 1000)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(250);
  });

  it("a bbox wider than MAX_DIM enters overflow: 'geometry' once, then 'none' while it persists", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(0, 0), px(MAX_DIM, 0)])).toBe("geometry");
    expect(pqc.overflow).toBe(true);
    expect(pqc.canvas.width).toBe(1);
    expect(pqc.canvas.height).toBe(1);
    expect(fills(calls)).toEqual([]);
    expect(pqc.sync([px(0, 0), px(MAX_DIM, 0), px(5, 5)])).toBe("none");
    expect(pqc.overflow).toBe(true);
  });

  it("a tall bbox overflows too", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(0, 0), px(0, MAX_DIM)])).toBe("geometry");
    expect(pqc.overflow).toBe(true);
  });

  it("overflow from a drawn state clears the canvas", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000), px(1000 + 5000, 1000)])).toBe("geometry");
    expect(pqc.overflow).toBe(true);
    expect(pqc.canvas.width).toBe(1);
    expect(calls).toEqual([]);
  });

  it("leaving overflow with an empty queue is 'geometry' and clears the flag", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0), px(MAX_DIM, 0)]);
    expect(pqc.sync([])).toBe("geometry");
    expect(pqc.overflow).toBe(false);
  });

  it("shrinking back under the limit reallocates and redraws", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0), px(MAX_DIM, 0)]);
    calls.length = 0;
    expect(pqc.sync([px(0, 0), px(10, 0)])).toBe("geometry");
    expect(pqc.overflow).toBe(false);
    expect(fills(calls)).toHaveLength(2);
    expect(clears(calls)).toHaveLength(2);
  });
});
