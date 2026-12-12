/** The facts of the wrapped slides: what they work out, and when they hide. */
import { describe, expect, it } from "vitest";
import {
  averageDay,
  bestDayTimes,
  dayShare,
  daysIn,
  daysTier,
  favouriteWeekday,
  heatLevel,
  monthGrid,
  monthShare,
  monthTier,
  percentOf,
  pixelsTier,
  rankTier,
  regionTier,
  squareSide,
  standing,
  weekGrid,
} from "@/lib/wrapped-facts";
import { densestWindow, pictureArea, PICTURE_READ } from "@/lib/wrapped-picture";

describe("wrapped facts", () => {
  it("knows leap years", () => {
    expect([2024, 2025, 2026, 2100, 2000].map(daysIn)).toEqual([366, 365, 365, 365, 366]);
  });

  it("gives a share as 1 to 99 percent, and nothing for none or all", () => {
    expect(percentOf(3500, 7000)).toBe(50);
    expect(percentOf(1090, 7000)).toBe(16);
    expect(percentOf(6999, 7000)).toBe(99);
    expect(percentOf(7000, 7000)).toBeNull();
    expect(percentOf(8000, 7000)).toBeNull();
    expect(percentOf(0, 7000)).toBeNull();
    expect(percentOf(1, 7000)).toBeNull();
    expect(percentOf(5, 0)).toBeNull();
  });

  it("finds the square the pixels fill, from two a side", () => {
    expect(squareSide(100_000)).toBe(316);
    expect(squareSide(7000)).toBe(83);
    expect(squareSide(4)).toBe(2);
    expect([0, 1, 3, -5].map(squareSide)).toEqual([null, null, null, null]);
  });

  it("averages over painted days, with two days or more", () => {
    expect(averageDay(7000, 58)).toBe(121);
    expect(averageDay(3, 2)).toBe(2);
    expect(averageDay(7000, 1)).toBeNull();
    expect(averageDay(0, 5)).toBeNull();
  });

  it("says the painted days as a share of the year", () => {
    expect(dayShare(122, 2026)).toEqual({ kind: "oneIn", n: 3 });
    expect(dayShare(58, 2026)).toEqual({ kind: "oneIn", n: 6 });
    expect(dayShare(182, 2026)).toEqual({ kind: "oneIn", n: 2 });
    expect(dayShare(282, 2026)).toEqual({ kind: "percent", percent: 77 });
    expect(dayShare(364, 2026)).toEqual({ kind: "percent", percent: 99 });
    // Hidden: one day, the whole year, and a share too small to be kind.
    expect(dayShare(1, 2026)).toBeNull();
    expect(dayShare(365, 2026)).toBeNull();
    expect(dayShare(366, 2024)).toBeNull();
    expect(dayShare(365, 2024)).toEqual({ kind: "percent", percent: 99 });
    expect(dayShare(5, 2026)).toBeNull();
  });

  it("compares the best day with the average day", () => {
    expect(bestDayTimes(410, 7000, 58)).toBe(3);
    expect(bestDayTimes(500, 36_900, 365)).toBe(5);
    // Hidden: under three days, no best day, or a best day near the average.
    expect(bestDayTimes(410, 600, 2)).toBeNull();
    expect(bestDayTimes(null, 7000, 58)).toBeNull();
    expect(bestDayTimes(130, 7000, 58)).toBeNull();
  });

  it("gives the busiest month's share when the year has more than one month", () => {
    const months = [270, 180, 360, 540, 810, 1090, 720, 450, 630, 1000, 540, 410];
    expect(monthShare(1090, months)).toBe(16);
    expect(monthShare(7000, [0, 0, 0, 0, 0, 7000, 0, 0, 0, 0, 0, 0])).toBeNull();
    expect(monthShare(0, months)).toBeNull();
  });

  it("finds the favourite weekday, or none without a clear one", () => {
    // 2026-06-06 is a Saturday.
    const week = (pixels: number[]) => pixels.map((count, i) => ({ date: `2026-06-${String(6 + i).padStart(2, "0")}`, pixels: count }));
    expect(favouriteWeekday(week([90, 10, 10, 10, 10, 10, 10, 50]))).toBe(6);
    expect(favouriteWeekday(week([10, 10, 80, 10, 10, 10, 10]))).toBe(1);
    // Hidden: under a week of days, and a tie at the top.
    expect(favouriteWeekday(week([90, 10, 10]))).toBeNull();
    expect(favouriteWeekday(week([50, 50, 10, 10, 10, 10, 10]))).toBeNull();
    expect(favouriteWeekday([])).toBeNull();
  });

  it("places a rank among the players", () => {
    expect(standing(6, 240)).toEqual({ kind: "top", percent: 3 });
    expect(standing(120, 240)).toEqual({ kind: "top", percent: 50 });
    expect(standing(2, 48_302_117)).toEqual({ kind: "top", percent: 1 });
    // The lower half and small rankings count who is behind.
    expect(standing(200, 240)).toEqual({ kind: "ahead", players: 40 });
    expect(standing(6, 10)).toEqual({ kind: "ahead", players: 4 });
    // Hidden: first place, last place of a small ranking, no total, a total under the rank.
    expect(standing(1, 240)).toBeNull();
    expect(standing(10, 10)).toBeNull();
    expect(standing(6, null)).toBeNull();
    expect(standing(null, 240)).toBeNull();
    expect(standing(7, 5)).toBeNull();
  });

  it("levels a day against the best one", () => {
    expect([0, 1, 12, 45, 100].map((pixels) => heatLevel(pixels, 100))).toEqual([0, 1, 2, 3, 4]);
    expect(heatLevel(5, 0)).toBe(0);
  });

  it("lays the year out by month and by week", () => {
    const days = [
      { date: "2026-01-01", pixels: 10 },
      { date: "2026-02-28", pixels: 100 },
      { date: "2026-12-31", pixels: 1 },
      { date: "2025-12-31", pixels: 999 },
    ];
    const months = monthGrid(days, 2026);
    expect(months).toHaveLength(12);
    expect(months.every((row) => row.length === 31)).toBe(true);
    expect(months[0]![0]).toBe(1);
    expect(months[1]![27]).toBe(4);
    // February has no 29th in 2026; another year's day is not counted.
    expect(months[1]!.slice(28)).toEqual([-1, -1, -1]);
    expect(months[11]![30]).toBe(1);
    expect(months.flat().filter((level) => level >= 0)).toHaveLength(365);

    // 2026 starts on a Thursday.
    const weeks = weekGrid(days, 2026);
    expect(weeks).toHaveLength(53);
    expect(weeks[0]).toEqual([-1, -1, -1, -1, 1, 0, 0]);
    expect(weeks.flat().filter((level) => level >= 0)).toHaveLength(365);
    expect(weeks.flat().filter((level) => level > 0)).toHaveLength(3);
    expect(weekGrid([], 2024).flat().filter((level) => level >= 0)).toHaveLength(366);
  });

  it("picks the wording tier by size", () => {
    expect([1, 99, 100, 9999, 10_000, 999_999, 1_000_000].map(pixelsTier)).toEqual(["small", "small", "medium", "medium", "large", "large", "huge"]);
    expect([1, 20, 100, 300, 365].map((days) => daysTier(days, 2026))).toEqual(["few", "some", "many", "most", "all"]);
    expect(daysTier(365, 2024)).toBe("most");
    expect(monthTier([0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe("single");
    expect(monthTier([1, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe("peak");
    expect(monthTier([1, 5, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0])).toBe("steady");
    expect([0, 1, 2, 4, 5].map(regionTier)).toEqual(["home", "home", "few", "few", "many"]);
    expect(rankTier(1, 10)).toBe("first");
    expect(rankTier(6, 240)).toBe("top");
    expect(rankTier(6, null)).toBe("top");
    expect(rankTier(6, 10)).toBe("rest");
    expect(rankTier(20, 240)).toBe("high");
    expect(rankTier(200, 240)).toBe("rest");
    expect(rankTier(11, null)).toBe("rest");
  });
});

describe("wrapped picture of the top region", () => {
  function painted(rects: [number, number, number, number][]): Uint8ClampedArray {
    const rgba = new Uint8ClampedArray(PICTURE_READ * PICTURE_READ * 4);
    for (const [x0, y0, w, h] of rects) {
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) rgba[(y * PICTURE_READ + x) * 4 + 3] = 255;
    }
    return rgba;
  }

  it("finds the most painted patch and centres it", () => {
    // A small drawing: the smallest window, with the drawing in its middle.
    const small = densestWindow(painted([[230, 230, 20, 20]]), PICTURE_READ)!;
    expect(small).toMatchObject({ width: 60, height: 30, x: 210, y: 225 });
    // A large painted field: the widest window.
    const large = densestWindow(painted([[100, 200, 300, 200]]), PICTURE_READ)!;
    expect(large).toMatchObject({ width: 240, height: 120, share: 1 });
    // At the border the window stays inside the read.
    expect(densestWindow(painted([[0, 0, 20, 20]]), PICTURE_READ)).toMatchObject({ x: 0, y: 0 });
  });

  it("gives up on an empty or nearly empty place", () => {
    expect(densestWindow(painted([]), PICTURE_READ)).toBeNull();
    expect(densestWindow(painted([[240, 240, 3, 3]]), PICTURE_READ)).toBeNull();
    expect(densestWindow(new Uint8ClampedArray(8), PICTURE_READ)).toBeNull();
  });

  it("reads a square around the city centre, or nothing without coordinates", () => {
    expect(pictureArea(0, 0)).toEqual({ x0: 1_024_000 - PICTURE_READ / 2, y0: 1_024_000 - PICTURE_READ / 2 });
    expect(pictureArea(null, 13.4)).toBeNull();
    expect(pictureArea(52.5, undefined)).toBeNull();
    expect(pictureArea(Number.NaN, 13.4)).toBeNull();
  });
});
