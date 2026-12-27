/** lib/site-config.ts and map/PaintAreaLayer.tsx: the area a server leaves open for painting. */
import { describe, expect, it } from "vitest";
import { edgeLng } from "@/game/coords";
import { pixelsInArea, tileInArea } from "@/lib/site-config";
import { paintAreaShapes } from "@/map/PaintAreaLayer";

const at = (globalX: number, globalY: number) => ({ globalX, globalY });
const kinds = (area: Parameters<typeof paintAreaShapes>[0]) => paintAreaShapes(area).features.map((f) => f.properties!.kind as string);

describe("the paint area", () => {
  it("keeps the pixels of its tiles, corners included", () => {
    const area = { x0: 10, y0: 20, x1: 11, y1: 20 };
    const inside = [at(10_000, 20_000), at(11_999, 20_999)];
    expect(pixelsInArea(area, [...inside, at(12_000, 20_000), at(10_000, 19_999), at(9_999, 20_500)])).toEqual(inside);
  });

  it("goes round the edge of the world", () => {
    const area = { x0: 2047, y0: 0, x1: 0, y1: 3 };
    expect([2046, 2047, 0, 1].map((x) => tileInArea(area, x, 2))).toEqual([false, true, true, false]);
  });

  it("dims the four sides of the area, or three when it goes round the edge", () => {
    expect(kinds({ x0: 10, y0: 20, x1: 11, y1: 20 })).toEqual(["closed", "closed", "closed", "closed", "border"]);
    expect(kinds({ x0: 2047, y0: 5, x1: 0, y1: 9 })).toEqual(["closed", "closed", "closed", "border", "border"]);
    expect(kinds({ x0: 0, y0: 0, x1: 2047, y1: 2047 })).toEqual(["border"]);
    const west = paintAreaShapes({ x0: 10, y0: 20, x1: 11, y1: 20 }).features[2]!.geometry as GeoJSON.Polygon;
    expect(west.coordinates[0]![1]![0]).toBeCloseTo(edgeLng(10_000));
  });
});
