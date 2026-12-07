/** src/map/queue-contour.ts: the boundary of a crowded paint queue. */
import { describe, expect, it } from "vitest";
import { queueContour } from "@/map/queue-contour";
import { edgeLat, edgeLng } from "@/game/coords";
import type { QueuedPixel } from "@/map/paint-queue";

const px = (globalX: number, globalY: number, colorIndex = 7): QueuedPixel => ({ globalX, globalY, colorIndex, cost: 1 });
const lines = (queue: QueuedPixel[], feature = 0) =>
  (queueContour(queue).features[feature].geometry as GeoJSON.MultiLineString).coordinates;
const at = (x: number, y: number) => [edgeLng(x), edgeLat(y)];

describe("queueContour", () => {
  it("is empty for an empty queue", () => {
    expect(queueContour([]).features).toEqual([]);
  });

  it("one pixel: its four sides, clockwise from the north-west corner", () => {
    expect(lines([px(100, 200)])).toEqual([
      [at(100, 200), at(101, 200)],
      [at(101, 201), at(100, 201)],
      [at(101, 200), at(101, 201)],
      [at(100, 201), at(100, 200)],
    ]);
  });

  it("a 5 x 5 block is four long sides, not 25 squares", () => {
    const block: QueuedPixel[] = [];
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) block.push(px(500 + x, 700 + y));
    const sides = lines(block);
    expect(sides).toHaveLength(4);
    expect(sides).toContainEqual([at(500, 700), at(505, 700)]);
    expect(sides).toContainEqual([at(505, 700), at(505, 705)]);
  });

  it("the order of the pixels does not change the result; a hole gets its own edges", () => {
    const ring: QueuedPixel[] = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) if (x !== 1 || y !== 1) ring.push(px(10 + x, 20 + y));
    const sides = lines(ring);
    // 4 outer sides and the 4 sides of the hole.
    expect(sides).toHaveLength(8);
    expect(lines([...ring].reverse())).toHaveLength(8);
  });

  it("two blocks that do not touch stay two outlines", () => {
    expect(lines([px(0, 0), px(5, 0)])).toHaveLength(8);
  });

  it("eraser marks get their own contour, with the eraser flag", () => {
    const result = queueContour([px(1, 1), px(2, 1), px(3, 1, 0)]);
    expect(result.features.map((f) => f.properties)).toEqual([{ eraser: false }, { eraser: true }]);
    // The painted pair and the eraser mark are next to each other: the edge between them is drawn for both.
    expect(lines([px(1, 1), px(2, 1), px(3, 1, 0)], 0)).toHaveLength(4);
    expect(lines([px(1, 1), px(2, 1), px(3, 1, 0)], 1)).toHaveLength(4);
  });

  it("20,000 pixels of 5 x 5 stamps take a few milliseconds", () => {
    const queue: QueuedPixel[] = [];
    for (let i = 0; i < 800; i++) {
      for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) queue.push(px((i % 40) * 7 + x, Math.floor(i / 40) * 7 + y));
    }
    const start = performance.now();
    const sides = lines(queue);
    expect(performance.now() - start).toBeLessThan(250);
    expect(sides).toHaveLength(800 * 4);
  });
});
