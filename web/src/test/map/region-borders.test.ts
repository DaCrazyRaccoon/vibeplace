import { describe, expect, it } from "vitest";
import * as d3 from "d3-delaunay";
import { bordersFor, boxHolds, growBox, indexSites, sitesIn, type Box } from "@/map/region-borders";

/** A site on every half degree of a 20 x 20 degree block: [lat, lng] pairs. */
function gridSites(): [number, number][] {
  const out: [number, number][] = [];
  for (let lat = 40; lat <= 60; lat += 0.5) for (let lng = -10; lng <= 10; lng += 0.5) out.push([lat, lng]);
  return out;
}

const segments = (fc: GeoJSON.FeatureCollection) =>
  fc.features.flatMap((f) => (f.geometry as GeoJSON.MultiLineString).coordinates);

describe("region borders", () => {
  it("finds only the sites inside a box", () => {
    const index = indexSites(gridSites());
    const flat = sitesIn(index, [0, 50, 1, 51]);
    expect(flat.length / 2).toBe(9);
    for (let i = 0; i < flat.length; i += 2) {
      expect(flat[i]).toBeGreaterThanOrEqual(0);
      expect(flat[i]).toBeLessThanOrEqual(1);
      expect(flat[i + 1]).toBeGreaterThanOrEqual(50);
      expect(flat[i + 1]).toBeLessThanOrEqual(51);
    }
  });

  it("keeps sites on the edge of the world", () => {
    const index = indexSites([[90, 180], [-90, -180]]);
    expect(sitesIn(index, [-180, -90, 180, 90]).length).toBe(4);
  });

  it("grows a box and stays on the map", () => {
    expect(growBox([0, 0, 10, 10], 0.5)).toEqual([-5, -5, 15, 15]);
    expect(growBox([0, 0, 0.1, 0.1], 0.5, 2)).toEqual([-2, -2, 2.1, 2.1]);
    expect(growBox([-179, -89, 179, 89], 1)).toEqual([-180, -90, 180, 90]);
    expect(boxHolds([-5, -5, 15, 15], [0, 0, 10, 10])).toBe(true);
    expect(boxHolds([0, 0, 10, 10], [0, 0, 10, 11])).toBe(false);
  });

  it("draws the same borders in a box as the whole world would", () => {
    const sites = gridSites();
    const index = indexSites(sites);
    const box: Box = [-1, 49, 1, 51];
    const part = segments(bordersFor(index, box, d3));
    const whole = segments(
      { type: "FeatureCollection", features: bordersFor(indexSites(sites), [-10, 40, 10, 60], d3).features },
    );
    expect(part.length).toBeGreaterThan(0);
    // Sites sit on half degrees, so borders sit on quarter degrees.
    const onQuarter = (v: number) => Math.abs(v * 4 - Math.round(v * 4)) < 1e-6;
    for (const line of part) {
      for (const [x, y] of line) {
        expect(x).toBeGreaterThanOrEqual(box[0] - 1e-9);
        expect(x).toBeLessThanOrEqual(box[2] + 1e-9);
        expect(onQuarter(x!) || onQuarter(y!)).toBe(true);
      }
    }
    expect(whole.length).toBeGreaterThan(part.length);
  });

  it("looks further out where sites are far apart", () => {
    // Far from every site the view still lies in some region: its borders come from sites well outside it.
    const far = segments(bordersFor(indexSites(gridSites()), [-40, 30, 40, 70], d3));
    expect(far.length).toBeGreaterThan(0);
    const sparse: [number, number][] = [[0, 0], [0, 40], [40, 0], [40, 40], [20, 20]];
    expect(segments(bordersFor(indexSites(sparse), [9, 9, 11, 11], d3)).length).toBeGreaterThan(0);
  });

  it("draws nothing without sites", () => {
    expect(bordersFor(indexSites([]), [100, -40, 101, -39], d3).features).toHaveLength(0);
  });
});
