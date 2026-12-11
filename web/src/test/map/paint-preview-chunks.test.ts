/** src/map/paint-preview-chunks.ts: the paint queue as chunk textures for the preview layer. */
import { describe, expect, it } from "vitest";
import { WORLD_PIXELS } from "@/game/coords";
import { CHUNK, CHUNK_CHANNELS, PaintPreviewChunks, alignShift, chunkMatrix } from "@/map/paint-preview-chunks";
import type { QueuedPixel } from "@/map/paint-queue";

const px = (globalX: number, globalY: number, colorIndex = 7): QueuedPixel => ({ globalX, globalY, colorIndex, cost: 1 }) as QueuedPixel;
const texture = (name: string) => ({ name }) as unknown as WebGLTexture;
/** [colour, queued flag] of one pixel in its chunk. */
function read(chunks: PaintPreviewChunks, globalX: number, globalY: number): [number, number] | null {
  for (const chunk of chunks.chunks.values()) {
    const x = globalX - chunk.originX;
    const y = globalY - chunk.originY;
    if (x < 0 || y < 0 || x >= CHUNK || y >= CHUNK) continue;
    const at = (y * CHUNK + x) * CHUNK_CHANNELS;
    return [chunk.data[at]!, chunk.data[at + 1]!];
  }
  return null;
}

describe("PaintPreviewChunks.sync", () => {
  it("writes the colour and the queued flag of each pixel into its chunk", () => {
    const chunks = new PaintPreviewChunks();
    expect(chunks.sync([px(1000, 2000, 7), px(1001, 2000, 0)])).toBe(true);
    expect(chunks.chunks.size).toBe(1);
    const [chunk] = chunks.chunks.values();
    expect(chunk).toMatchObject({ originX: 768, originY: 1792, count: 2, dirty: true });
    expect(read(chunks, 1000, 2000)).toEqual([7, 255]);
    // An eraser mark (colour 0) is still a queued pixel.
    expect(read(chunks, 1001, 2000)).toEqual([0, 255]);
    expect(read(chunks, 1002, 2000)).toEqual([0, 0]);
  });

  it("does no work for the same queue array, and reports no change for an equal queue", () => {
    const chunks = new PaintPreviewChunks();
    const queue = [px(5, 5)];
    chunks.sync(queue);
    const [chunk] = chunks.chunks.values();
    chunk!.dirty = false;
    expect(chunks.sync(queue)).toBe(false);
    expect(chunks.sync([px(5, 5)])).toBe(false);
    expect(chunk!.dirty).toBe(false);
  });

  it("recolours and removes single pixels, marking only their chunk dirty", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(10, 10, 3), px(300, 10, 3)]);
    expect(chunks.chunks.size).toBe(2);
    for (const chunk of chunks.chunks.values()) chunk.dirty = false;
    expect(chunks.sync([px(10, 10, 9), px(300, 10, 3)])).toBe(true);
    expect(read(chunks, 10, 10)).toEqual([9, 255]);
    expect([...chunks.chunks.values()].map((chunk) => chunk.dirty)).toEqual([true, false]);
  });

  it("drops a chunk when its last pixel leaves, and hands its texture over once", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(10, 10), px(300, 10)]);
    const [first, second] = [...chunks.chunks.values()];
    first!.texture = texture("a");
    second!.texture = texture("b");
    chunks.sync([px(300, 10)]);
    expect(chunks.chunks.size).toBe(1);
    expect(chunks.takeDropped()).toEqual([first!.texture]);
    expect(chunks.takeDropped()).toEqual([]);
    chunks.sync([]);
    expect(chunks.chunks.size).toBe(0);
    expect(chunks.takeDropped()).toEqual([second!.texture]);
  });

  it("a shape that moves leaves no pixel behind (a line or shape drag replaces its preview)", () => {
    const chunks = new PaintPreviewChunks();
    const rect = (x0: number, y0: number) => {
      const out: QueuedPixel[] = [];
      for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) out.push(px(x0 + x, y0 + y));
      return out;
    };
    chunks.sync(rect(1000, 1000));
    chunks.sync(rect(1130, 1090));
    let queued = 0;
    for (const chunk of chunks.chunks.values()) {
      let count = 0;
      for (let at = 1; at < chunk.data.length; at += CHUNK_CHANNELS) if (chunk.data[at] === 255) count++;
      expect(count).toBe(chunk.count);
      queued += count;
    }
    expect(queued).toBe(40_000);
    expect(read(chunks, 1000, 1000)).toBeNull();
    expect(read(chunks, 1100, 1050)).toEqual([0, 0]);
    expect(read(chunks, 1329, 1289)).toEqual([7, 255]);
  });

  it("has no size limit: pixels far apart are separate chunks, and off-world pixels are ignored", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(0, 0), px(WORLD_PIXELS - 1, WORLD_PIXELS - 1), px(-1, 5), px(WORLD_PIXELS, 5)]);
    expect(chunks.chunks.size).toBe(2);
    expect(read(chunks, WORLD_PIXELS - 1, WORLD_PIXELS - 1)).toEqual([7, 255]);
  });

  it("forgetTextures makes every chunk upload again", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(10, 10)]);
    const [chunk] = chunks.chunks.values();
    chunk!.texture = texture("a");
    chunk!.dirty = false;
    chunks.forgetTextures();
    expect(chunk).toMatchObject({ texture: null, dirty: true });
  });
});

describe("PaintPreviewChunks.visible", () => {
  it("returns the chunks that touch the view only", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(1000, 2000), px(5000, 2000), px(1000, 9000)]);
    const seen = chunks.visible({ minX: 900, maxX: 1100, minY: 1900, maxY: 2100 });
    expect(seen.map(({ x, y }) => [x, y])).toEqual([[768, 1792]]);
  });

  it("draws a chunk once for each copy of the world in view (date line)", () => {
    const chunks = new PaintPreviewChunks();
    chunks.sync([px(WORLD_PIXELS - 3, 500), px(2, 500)]);
    // A view from 100 px west of the date line to 100 px east of it.
    const seen = chunks.visible({ minX: WORLD_PIXELS - 100, maxX: WORLD_PIXELS + 100, minY: 400, maxY: 600 });
    expect(seen.map(({ x }) => x).sort((a, b) => a - b)).toEqual([WORLD_PIXELS - CHUNK, WORLD_PIXELS]);
    // The same view named from the other side.
    const west = chunks.visible({ minX: -100, maxX: 100, minY: 400, maxY: 600 });
    expect(west.map(({ x }) => x).sort((a, b) => a - b)).toEqual([-CHUNK, 0]);
  });
});

describe("chunkMatrix", () => {
  it("takes chunk pixels to the same place as the world matrix, exactly at high zoom", () => {
    // A 64-bit "mercator 0..1 → clip" matrix of a zoom-20 view near Paris.
    const scale = 2 ** 21;
    const cx = 0.5065;
    const cy = 0.3439;
    const main = [scale, 0, 0, 0, 0, -scale, 0, 0, 0, 0, 1, 0, -cx * scale, cy * scale, 0, 1];
    const x = Math.floor((cx * WORLD_PIXELS) / CHUNK) * CHUNK;
    const y = Math.floor((cy * WORLD_PIXELS) / CHUNK) * CHUNK;
    const matrix = chunkMatrix(main, x, y);
    for (const [lx, ly] of [[0, 0], [CHUNK, CHUNK], [17, 201]] as const) {
      const wantX = ((x + lx) / WORLD_PIXELS - cx) * scale;
      const wantY = -((y + ly) / WORLD_PIXELS - cy) * scale;
      // Within a thousandth of a clip unit: under one screen pixel.
      expect(matrix[0]! * lx + matrix[4]! * ly + matrix[12]!).toBeCloseTo(wantX, 3);
      expect(matrix[1]! * lx + matrix[5]! * ly + matrix[13]!).toBeCloseTo(wantY, 3);
    }
    expect(matrix[15]).toBe(1);
  });

  it("applies the shift as a fraction of the world", () => {
    const main = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const matrix = chunkMatrix(main, 0, 0, 0.25, -0.5);
    expect([matrix[12], matrix[13]]).toEqual([0.5, -1]);
  });
});

describe("alignShift", () => {
  it("is never more than half a CSS pixel, in world fractions", () => {
    for (const zoom of [11, 14.37, 17, 21.5]) {
      const worldSize = 512 * 2 ** zoom;
      for (const [width, height] of [[1280, 800], [391, 845]] as const) {
        const [dx, dy] = alignShift({ lng: 2.3496, lat: 48.85208 }, zoom, width, height);
        expect(Math.abs(dx * worldSize)).toBeLessThanOrEqual(0.5 + 1e-6);
        expect(Math.abs(dy * worldSize)).toBeLessThanOrEqual(0.5 + 1e-6);
      }
    }
  });

  it("is zero when the centre is on a whole pixel of an even-sized view", () => {
    const [dx, dy] = alignShift({ lng: 0, lat: 0 }, 12, 1280, 800);
    expect(dx).toBeCloseTo(0, 12);
    expect(dy).toBeCloseTo(0, 12);
  });
});
