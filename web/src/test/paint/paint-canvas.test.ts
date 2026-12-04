/**
 * src/map/paint-canvas.ts — the offscreen raster mirror of the paint queue.
 * jsdom has no 2D context, so a recording fake is installed on the canvas
 * prototype; geometry assertions use game/coords as the oracle.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DIM, PaintQueueCanvas } from "@/map/paint-canvas";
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
    // origin (744, 744), 513×513 — see the allocation tests below.
    const [nw, , se] = pqc.coordinates();
    const expectedNw = globalPixelToLngLat(744, 744);
    const expectedSe = globalPixelToLngLat(744 + 513, 744 + 513);
    expect(nw[0]).toBeCloseTo(expectedNw.lng, 12);
    expect(nw[1]).toBeCloseTo(expectedNw.lat, 12);
    expect(se[0]).toBeCloseTo(expectedSe.lng, 12);
    expect(se[1]).toBeCloseTo(expectedSe.lat, 12);
  });
});

describe("sync — allocation", () => {
  it("an empty queue on a fresh canvas is 'none'", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([])).toBe("none");
    expect(calls).toEqual([]);
  });

  it("first pixel allocates around the bbox with a 256 px margin and draws it", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(1000, 1000)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(513);
    expect(pqc.canvas.height).toBe(513);
    expect(fills(calls)).toEqual([{ op: "fill", x: 256, y: 256, w: 1, h: 1, style: PALETTE[7].hex }]);
    // clearRect precedes each fill so recolours don't alpha-blend.
    expect(calls[0]).toEqual({ op: "clear", x: 256, y: 256, w: 1, h: 1 });
  });

  it("clamps the origin to the world's top-left corner", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0)]);
    expect(pqc.canvas.width).toBe(257);
    expect(pqc.canvas.height).toBe(257);
    expect(fills(calls)[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("clamps the extent to the world's bottom-right corner", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(WORLD_PIXELS - 1, WORLD_PIXELS - 1)]);
    expect(pqc.canvas.width).toBe(257);
    expect(pqc.canvas.height).toBe(257);
    expect(fills(calls)[0]).toMatchObject({ x: 256, y: 256 });
  });

  it("keeps a square power-of-two allocation as is (no width + 1, R-70)", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(255, 255)]); // 0..511 → 512×512
    expect(pqc.canvas.width).toBe(512);
    expect(pqc.canvas.height).toBe(512);
  });

  it("keeps a non-square power-of-two allocation as is", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(255, 100)]); // width 512, height 357
    expect(pqc.canvas.width).toBe(512);
    expect(pqc.canvas.height).toBe(357);
  });

  it("P-29: the cap is 2048 px per dimension (16 MB per frame, was 4096 / 64 MB)", () => {
    expect(MAX_DIM).toBe(2048);
  });

  it("caps the allocation at MAX_DIM in each dimension", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(0, 0), px(2000, 0)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(MAX_DIM);
    expect(pqc.canvas.height).toBe(257);
    expect(pqc.overflow).toBe(false);
  });

  it("a bbox of exactly MAX_DIM px is allocated with its origin moved so the far pixel fits (B-51)", () => {
    const pqc = new PaintQueueCanvas();
    expect(pqc.sync([px(100, 0), px(100 + MAX_DIM - 1, 0)])).toBe("geometry");
    expect(pqc.overflow).toBe(false);
    expect(pqc.canvas.width).toBe(MAX_DIM);
    // Origin x = 100: the canvas covers x = 100..2,147, both pixels inside.
    expect(fills(calls).map((c) => c.x)).toEqual([0, MAX_DIM - 1]);
    const [nw] = pqc.coordinates();
    expect(nw[0]).toBeCloseTo(globalPixelToLngLat(100, 0).lng, 12);
  });

  it("B-51: a later stroke inside a clamped allocation draws incrementally (no reallocation)", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(10_000, 500), px(10_000 + 1999, 500)]);
    calls.length = 0;
    expect(pqc.sync([px(10_000, 500), px(10_000 + 1999, 500), px(11_000, 501)])).toBe("content");
    expect(fills(calls)).toHaveLength(1);
  });

  it("B-51 (fixed in Batch 7): every drawn pixel lies inside the canvas for a queue bbox MAX_DIM − 255 … MAX_DIM px wide", () => {
    const minX = 10_000;
    for (const width of [MAX_DIM - 255, MAX_DIM - 148, MAX_DIM - 48, MAX_DIM - 1, MAX_DIM]) {
      calls.length = 0;
      const pqc = new PaintQueueCanvas();
      pqc.sync([px(minX, 500), px(minX + width - 1, 500)]);
      expect(pqc.canvas.width).toBeLessThanOrEqual(MAX_DIM);
      if (pqc.overflow) continue; // the GeoJSON fallback draws it instead
      for (const fill of fills(calls)) {
        expect(fill.x, `bbox ${width} px: fill x`).toBeGreaterThanOrEqual(0);
        expect(fill.x, `bbox ${width} px: fill x`).toBeLessThan(pqc.canvas.width);
        expect(fill.y).toBeGreaterThanOrEqual(0);
        expect(fill.y).toBeLessThan(pqc.canvas.height);
      }
    }
  });

  it("B-51 (fixed in Batch 7): a MAX_DIM × MAX_DIM queue bbox never allocates a canvas wider than MAX_DIM", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(0, 0), px(MAX_DIM - 1, MAX_DIM - 1)]);
    expect(pqc.canvas.width).toBeLessThanOrEqual(MAX_DIM);
    expect(pqc.canvas.height).toBeLessThanOrEqual(MAX_DIM);
  });

  it("a MAX_DIM − 256 px bbox far from the world edge fits: every fill is inside the canvas", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(10_000, 500), px(10_000 + MAX_DIM - 257, 500)]);
    expect(pqc.overflow).toBe(false);
    for (const fill of fills(calls)) {
      expect(fill.x).toBeGreaterThanOrEqual(0);
      expect(fill.x).toBeLessThan(pqc.canvas.width);
    }
  });
});

describe("sync — incremental updates", () => {
  it("adding a pixel inside the region is 'content' and draws only the new pixel", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000), px(1001, 1002, 19)])).toBe("content");
    expect(fills(calls)).toEqual([{ op: "fill", x: 257, y: 258, w: 1, h: 1, style: PALETTE[19].hex }]);
  });

  it("recolouring a pixel is 'content' with one redraw", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000, 7)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000, 5)])).toBe("content");
    expect(fills(calls)).toEqual([{ op: "fill", x: 256, y: 256, w: 1, h: 1, style: PALETTE[5].hex }]);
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
    expect(calls).toEqual([{ op: "clear", x: 257, y: 257, w: 1, h: 1 }]);
  });

  it("a stroke escaping the region reallocates and redraws everything ('geometry')", () => {
    const pqc = new PaintQueueCanvas();
    pqc.sync([px(1000, 1000)]);
    calls.length = 0;
    expect(pqc.sync([px(1000, 1000), px(2500, 1000)])).toBe("geometry");
    expect(pqc.canvas.width).toBe(2013); // 744..2756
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
    expect(pqc.canvas.width).toBe(513);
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
