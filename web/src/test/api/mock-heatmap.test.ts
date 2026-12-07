/**
 * The mock adapter's activity heatmap has the shape of the server's
 * (backend src/services/heatmap.ts, GET /heatmap) and differs per window.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { lngLatToTilePixel } from "@/game/coords";

let api: OpenplaceApi;

beforeEach(async () => {
  resetMockDB();
  api = createMockClient();
  await api.logout();
});

describe("mock getActivityHeatmap", () => {
  it("answers signed out with cells strongest first, a matching max and total", async () => {
    const heatmap = await api.getActivityHeatmap("24h");
    expect(heatmap.window).toBe("24h");
    expect(heatmap.cellSize).toBe(100);
    expect(heatmap.cells.length).toBeGreaterThan(10);
    const values = heatmap.cells.map((cell) => cell[2]);
    expect(values).toEqual([...values].sort((a, b) => b - a));
    expect(heatmap.max).toBe(values[0]);
    expect(heatmap.total).toBe(values.reduce((sum, value) => sum + value, 0));
    expect(new Set(heatmap.cells.map(([x, y]) => `${x},${y}`)).size).toBe(heatmap.cells.length);
    expect(heatmap.cells.every(([x, y, pixels]) => Number.isInteger(x) && Number.isInteger(y) && pixels > 0)).toBe(true);
  });

  it("puts the strongest spot on the seeded art in Berlin", async () => {
    const { cells } = await api.getActivityHeatmap("7d");
    const berlin = lngLatToTilePixel(13.405, 52.52);
    const [x, y] = cells[0]!;
    expect(Math.abs(x - Math.floor((berlin.tileX * 1000 + berlin.x) / 100))).toBeLessThanOrEqual(1);
    expect(Math.abs(y - Math.floor((berlin.tileY * 1000 + berlin.y) / 100))).toBeLessThanOrEqual(1);
  });

  it("shows more painting the longer the window", async () => {
    const [hour, day, week] = await Promise.all([api.getActivityHeatmap("1h"), api.getActivityHeatmap("24h"), api.getActivityHeatmap("7d")]);
    expect(hour.total).toBeLessThan(day.total);
    expect(day.total).toBeLessThan(week.total);
    expect(hour.cells.length).toBeLessThan(week.cells.length);
    expect(hour.total).toBeGreaterThan(0);
  });
});
