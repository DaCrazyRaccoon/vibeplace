import { describe, expect, it } from "vitest";
import {
  constrainShape,
  ellipseFilled,
  ellipseOutline,
  rectFilled,
  rectOutline,
  shapePixels,
  type ShapePoint,
} from "@/map/shapes";

const at = (gx: number, gy: number): ShapePoint => ({ gx, gy });
const key = (p: ShapePoint) => `${p.gx},${p.gy}`;
const keys = (points: ShapePoint[]) => points.map(key).sort();

/** The points as rows of "X" and "." in a w×h box at the origin. */
function draw(points: ShapePoint[], w: number, h: number): string[] {
  const set = new Set(points.map(key));
  return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (set.has(`${x},${y}`) ? "X" : ".")).join(""));
}

function expectUnique(points: ShapePoint[]) {
  expect(new Set(points.map(key)).size).toBe(points.length);
}

describe("rectFilled", () => {
  it("holds every pixel of the box once, corners in any order", () => {
    const points = rectFilled(at(2, 5), at(4, 6));
    expect(keys(points)).toEqual(["2,5", "2,6", "3,5", "3,6", "4,5", "4,6"]);
    expect(keys(rectFilled(at(4, 6), at(2, 5)))).toEqual(keys(points));
    expect(keys(rectFilled(at(4, 5), at(2, 6)))).toEqual(keys(points));
    expectUnique(points);
  });

  it("one pixel, and one-pixel-wide boxes", () => {
    expect(rectFilled(at(7, 7), at(7, 7))).toEqual([at(7, 7)]);
    expect(rectFilled(at(0, 0), at(0, 3))).toHaveLength(4);
    expect(rectFilled(at(0, 0), at(3, 0))).toHaveLength(4);
  });
});

describe("rectOutline", () => {
  it("is the border, one pixel thick", () => {
    expect(draw(rectOutline(at(0, 0), at(4, 3)), 5, 4)).toEqual(["XXXXX", "X...X", "X...X", "XXXXX"]);
    expect(rectOutline(at(0, 0), at(4, 3))).toHaveLength(14);
  });

  it("has no pixel twice for every small size, and 2w + 2h - 4 pixels when both sides are over 1", () => {
    for (let w = 1; w <= 7; w++) {
      for (let h = 1; h <= 7; h++) {
        const points = rectOutline(at(10, 20), at(10 + w - 1, 20 + h - 1));
        expectUnique(points);
        expect(points, `${w}x${h}`).toHaveLength(w === 1 || h === 1 ? w * h : 2 * w + 2 * h - 4);
      }
    }
  });

  it("a box one pixel wide or high is a line; 2 pixels wide is all of it", () => {
    expect(keys(rectOutline(at(3, 1), at(3, 4)))).toEqual(["3,1", "3,2", "3,3", "3,4"]);
    expect(keys(rectOutline(at(1, 3), at(4, 3)))).toEqual(["1,3", "2,3", "3,3", "4,3"]);
    expect(rectOutline(at(0, 0), at(0, 0))).toEqual([at(0, 0)]);
    expect(keys(rectOutline(at(0, 0), at(1, 2)))).toEqual(keys(rectFilled(at(0, 0), at(1, 2))));
  });

  it("is the same set for corners in any order", () => {
    const expected = keys(rectOutline(at(1, 1), at(6, 4)));
    expect(keys(rectOutline(at(6, 4), at(1, 1)))).toEqual(expected);
    expect(keys(rectOutline(at(6, 1), at(1, 4)))).toEqual(expected);
  });
});

describe("ellipseFilled", () => {
  it("draws the usual small circles (odd and even sizes)", () => {
    expect(draw(ellipseFilled(at(0, 0), at(4, 4)), 5, 5)).toEqual([".XXX.", "XXXXX", "XXXXX", "XXXXX", ".XXX."]);
    expect(draw(ellipseFilled(at(0, 0), at(3, 3)), 4, 4)).toEqual([".XX.", "XXXX", "XXXX", ".XX."]);
    expect(draw(ellipseFilled(at(0, 0), at(6, 6)), 7, 7)).toEqual([
      "..XXX..",
      ".XXXXX.",
      "XXXXXXX",
      "XXXXXXX",
      "XXXXXXX",
      ".XXXXX.",
      "..XXX..",
    ]);
    expect(draw(ellipseFilled(at(0, 0), at(7, 7)), 8, 8)).toEqual([
      "..XXXX..",
      ".XXXXXX.",
      "XXXXXXXX",
      "XXXXXXXX",
      "XXXXXXXX",
      "XXXXXXXX",
      ".XXXXXX.",
      "..XXXX..",
    ]);
  });

  it("an ellipse wider than high", () => {
    expect(draw(ellipseFilled(at(0, 0), at(8, 4)), 9, 5)).toEqual([
      "..XXXXX..",
      "XXXXXXXXX",
      "XXXXXXXXX",
      "XXXXXXXXX",
      "..XXXXX..",
    ]);
  });

  it("one pixel, and boxes one or two pixels wide are full", () => {
    expect(ellipseFilled(at(5, 5), at(5, 5))).toEqual([at(5, 5)]);
    expect(keys(ellipseFilled(at(0, 0), at(0, 5)))).toEqual(keys(rectFilled(at(0, 0), at(0, 5))));
    expect(keys(ellipseFilled(at(0, 0), at(5, 0)))).toEqual(keys(rectFilled(at(0, 0), at(5, 0))));
    expect(keys(ellipseFilled(at(0, 0), at(1, 1)))).toEqual(keys(rectFilled(at(0, 0), at(1, 1))));
  });

  it("a thin ellipse still spans its box: the tips get the middle pixels", () => {
    // 2 wide, 10 high: no pixel centre is inside the tips.
    const tall = ellipseFilled(at(0, 0), at(1, 9));
    expect(draw(tall, 2, 10)).toEqual(Array.from({ length: 10 }, () => "XX"));
    // 3 wide, 12 high: the tips are one pixel, in the middle.
    const thin = draw(ellipseFilled(at(0, 0), at(2, 11)), 3, 12);
    expect(thin[0]).toBe(".X.");
    expect(thin[11]).toBe(".X.");
    expect(thin[5]).toBe("XXX");
    // 12 wide, 3 high: the same, turned.
    const flat = draw(ellipseFilled(at(0, 0), at(11, 2)), 12, 3);
    expect(flat[1]).toBe("XXXXXXXXXXXX");
    expect(flat[0]![0]).toBe(".");
    expect(flat[0]![5]).toBe("X");
  });
});

describe("ellipse outline and filled, every size up to 24×24", () => {
  it("stay in the box, touch its four sides, are symmetric, have no pixel twice, and the outline is the edge of the filled shape", () => {
    for (let w = 1; w <= 24; w++) {
      for (let h = 1; h <= 24; h++) {
        const name = `${w}x${h}`;
        const filled = ellipseFilled(at(0, 0), at(w - 1, h - 1));
        const outline = ellipseOutline(at(0, 0), at(w - 1, h - 1));
        expectUnique(filled);
        expectUnique(outline);
        const inside = new Set(filled.map(key));
        for (const points of [filled, outline]) {
          const set = new Set(points.map(key));
          expect(points.every((p) => p.gx >= 0 && p.gx < w && p.gy >= 0 && p.gy < h), name).toBe(true);
          expect(Math.min(...points.map((p) => p.gx)), name).toBe(0);
          expect(Math.max(...points.map((p) => p.gx)), name).toBe(w - 1);
          expect(Math.min(...points.map((p) => p.gy)), name).toBe(0);
          expect(Math.max(...points.map((p) => p.gy)), name).toBe(h - 1);
          expect(points.every((p) => set.has(`${w - 1 - p.gx},${p.gy}`) && set.has(`${p.gx},${h - 1 - p.gy}`)), name).toBe(true);
        }
        // Every row and column of the filled shape is one unbroken run.
        for (let y = 0; y < h; y++) {
          const xs = filled.filter((p) => p.gy === y).map((p) => p.gx);
          expect(xs.length, name).toBeGreaterThan(0);
          expect(Math.max(...xs) - Math.min(...xs) + 1, name).toBe(xs.length);
        }
        const edge = filled.filter(
          (p) =>
            !inside.has(`${p.gx - 1},${p.gy}`) ||
            !inside.has(`${p.gx + 1},${p.gy}`) ||
            !inside.has(`${p.gx},${p.gy - 1}`) ||
            !inside.has(`${p.gx},${p.gy + 1}`),
        );
        expect(keys(outline), name).toEqual(keys(edge));
      }
    }
  });
});

describe("ellipseOutline", () => {
  it("draws the usual small circles", () => {
    expect(draw(ellipseOutline(at(0, 0), at(4, 4)), 5, 5)).toEqual([".XXX.", "X...X", "X...X", "X...X", ".XXX."]);
    expect(draw(ellipseOutline(at(0, 0), at(6, 6)), 7, 7)).toEqual([
      "..XXX..",
      ".X...X.",
      "X.....X",
      "X.....X",
      "X.....X",
      ".X...X.",
      "..XXX..",
    ]);
    expect(draw(ellipseOutline(at(0, 0), at(7, 7)), 8, 8)).toEqual([
      "..XXXX..",
      ".X....X.",
      "X......X",
      "X......X",
      "X......X",
      "X......X",
      ".X....X.",
      "..XXXX..",
    ]);
  });

  it("moves with the box and ignores the corner order", () => {
    const base = ellipseOutline(at(0, 0), at(8, 5));
    const moved = ellipseOutline(at(108, 205), at(100, 200));
    expect(keys(moved)).toEqual(keys(base.map((p) => at(p.gx + 100, p.gy + 200))));
  });

  it("a big circle is a closed thin line: far fewer pixels than the disc", () => {
    const outline = ellipseOutline(at(0, 0), at(199, 199));
    const filled = ellipseFilled(at(0, 0), at(199, 199));
    expect(outline.length).toBeGreaterThan(500);
    expect(outline.length).toBeLessThan(800);
    expect(Math.abs(filled.length - Math.PI * 100 * 100)).toBeLessThan(300);
    // Every outline pixel has two outline neighbours (8-connected ring).
    const set = new Set(outline.map(key));
    for (const p of outline) {
      let neighbours = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && set.has(`${p.gx + dx},${p.gy + dy}`)) neighbours++;
      }
      expect(neighbours).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("shapePixels", () => {
  it("picks the set by kind and fill", () => {
    const a = at(0, 0);
    const b = at(5, 4);
    expect(shapePixels("rect", a, b, false)).toEqual(rectOutline(a, b));
    expect(shapePixels("rect", a, b, true)).toEqual(rectFilled(a, b));
    expect(shapePixels("ellipse", a, b, false)).toEqual(ellipseOutline(a, b));
    expect(shapePixels("ellipse", a, b, true)).toEqual(ellipseFilled(a, b));
  });
});

describe("constrainShape", () => {
  const free = { square: false, maxSide: 500 };

  it("leaves a drag inside the limits alone", () => {
    expect(constrainShape(10, -4, free)).toEqual({ dx: 10, dy: -4, capped: false });
    expect(constrainShape(0, 0, free)).toEqual({ dx: 0, dy: 0, capped: false });
    expect(constrainShape(499, 499, free)).toEqual({ dx: 499, dy: 499, capped: false });
  });

  it("square: both sides take the longer one, in the direction of the drag", () => {
    expect(constrainShape(10, 3, { ...free, square: true })).toEqual({ dx: 10, dy: 10, capped: false });
    expect(constrainShape(-3, 10, { ...free, square: true })).toEqual({ dx: -10, dy: 10, capped: false });
    expect(constrainShape(-7, -2, { ...free, square: true })).toEqual({ dx: -7, dy: -7, capped: false });
    expect(constrainShape(6, 0, { ...free, square: true })).toEqual({ dx: 6, dy: 6, capped: false });
  });

  it("caps each side at maxSide pixels", () => {
    expect(constrainShape(900, 20, free)).toEqual({ dx: 499, dy: 20, capped: true });
    expect(constrainShape(-900, -900, free)).toEqual({ dx: -499, dy: -499, capped: true });
    expect(constrainShape(900, 3, { ...free, square: true })).toEqual({ dx: 499, dy: 499, capped: true });
  });

  it("a filled shape is also capped by its area, both sides alike", () => {
    const capped = constrainShape(399, 399, { ...free, maxArea: 40_000 });
    expect(capped).toEqual({ dx: 199, dy: 199, capped: true });
    const wide = constrainShape(499, 199, { ...free, maxArea: 40_000 });
    expect(wide.capped).toBe(true);
    expect((wide.dx + 1) * (wide.dy + 1)).toBeLessThanOrEqual(40_000);
    expect((wide.dx + 1) / (wide.dy + 1)).toBeCloseTo(2.5, 1);
    expect(constrainShape(199, 199, { ...free, maxArea: 40_000 })).toEqual({ dx: 199, dy: 199, capped: false });
  });
});
