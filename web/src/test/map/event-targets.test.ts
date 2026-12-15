/**
 * Easy paint over the template of a running event (map/event-targets.ts):
 * the wand turns it on with no template of the player's own, a stroke takes
 * only the pixels the event wants in the selected colour, and nothing is
 * taken before the tile was compared with the canvas.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { quantizeTemplate, readCanvasRegion } = vi.hoisted(() => ({ quantizeTemplate: vi.fn(), readCanvasRegion: vi.fn() }));

vi.mock("@/templates/raster", () => ({ quantizeTemplate, readCanvasRegion }));

import { easyPaintPixels, setEasyPaint } from "@/components/map/easy-paint";
import { PALETTE } from "@/game/palette";
import { useEventGhost } from "@/map/event-ghost";
import { eventTargetAt, resetEventTargetsForTests, useEventTargets } from "@/map/event-targets";
import { initTemplates } from "@/templates/store";
import { memoryStorage } from "@/templates/storage";

const RED = 7;
const TEAL = 15;
const TILE = { eventId: 4, tileX: 3, tileY: 2, url: "/event/4/template/0/3/2" };
/** World pixels of the tile's first row. */
const at = (x: number) => ({ gx: 3000 + x, gy: 2000 });

/** The event wants RED, RED, TEAL at the start of its tile; the canvas already has the first RED. */
function serve() {
  const grid = new Int16Array(1_000_000).fill(-1);
  grid.set([RED, RED, TEAL]);
  const canvas = new Uint8ClampedArray(4_000_000);
  canvas.set([...PALETTE[RED]!.rgba.slice(0, 3), 255]);
  quantizeTemplate.mockResolvedValue(grid);
  readCanvasRegion.mockResolvedValue(canvas);
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(async () => {
  quantizeTemplate.mockReset();
  readCanvasRegion.mockReset();
  resetEventTargetsForTests();
  useEventGhost.setState({ hidden: [] });
  await initTemplates(memoryStorage([], true));
});

afterEach(() => {
  resetEventTargetsForTests();
});

describe("Easy paint on an event template", () => {
  it("has nothing to turn on without a shown event template", () => {
    expect(setEasyPaint(true)).toBe(false);
    expect(easyPaintPixels([at(0)], RED)).toBeNull();
  });

  it("turns on for a shown event template and takes only the missing pixels of the selected colour", async () => {
    serve();
    useEventTargets.getState().setTiles([TILE]);
    expect(setEasyPaint(true)).toBe(true);
    await settle();
    expect(quantizeTemplate).toHaveBeenCalledWith({ image: TILE.url, w: 1000, h: 1000 });
    expect(readCanvasRegion).toHaveBeenCalledWith(3000, 2000, 1000, 1000);

    const stroke = [at(0), at(1), at(2), at(3)];
    // The first RED is already on the canvas; the TEAL pixel and the empty one are left alone.
    expect(easyPaintPixels(stroke, RED)).toEqual([{ globalX: 3001, globalY: 2000, colorIndex: RED }]);
    expect(easyPaintPixels(stroke, TEAL)).toEqual([{ globalX: 3002, globalY: 2000, colorIndex: TEAL }]);
  });

  it("takes nothing before the tile was compared with the canvas", async () => {
    serve();
    useEventTargets.getState().setTiles([TILE]);
    useEventTargets.getState().setEasy(true);
    expect(easyPaintPixels([at(1)], RED)).toEqual([]);
    await settle();
    expect(easyPaintPixels([at(1)], RED)).toHaveLength(1);
  });

  it("ignores an event whose template is switched off", async () => {
    serve();
    useEventTargets.getState().setTiles([TILE]);
    setEasyPaint(true);
    await settle();
    useEventGhost.getState().setShown(4, false);
    expect(eventTargetAt(3001, 2000).target).toBe(-1);
    // Easy paint has no shown template left: the stroke paints as usual.
    expect(easyPaintPixels([at(1)], RED)).toBeNull();
  });

  it("turns off with the wand", async () => {
    serve();
    useEventTargets.getState().setTiles([TILE]);
    setEasyPaint(true);
    await settle();
    expect(setEasyPaint(false)).toBe(true);
    expect(easyPaintPixels([at(1)], RED)).toBeNull();
  });
});
