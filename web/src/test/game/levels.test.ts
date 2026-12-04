import { describe, expect, it } from "vitest";
import {
  LEVEL_BASE_PIXELS,
  LEVEL_EXPONENT,
  LEVEL_UP_DROPLETS,
  LEVEL_UP_MAX_CHARGES,
  levelForPixels,
  levelProgress,
  pixelsForLevel,
} from "@/game/levels";

describe("level constants (api-contract §14)", () => {
  it("mirrors the server formula constants", () => {
    expect(LEVEL_BASE_PIXELS).toBe(30);
    expect(LEVEL_EXPONENT).toBe(0.65);
  });

  it("documents the level-up rewards", () => {
    expect(LEVEL_UP_DROPLETS).toBe(500);
    expect(LEVEL_UP_MAX_CHARGES).toBe(2);
  });
});

describe("levelForPixels", () => {
  it("starts at level 1 with no pixels", () => {
    expect(levelForPixels(0)).toBe(1);
  });

  it("reaches exactly level 2 at 30 pixels", () => {
    expect(levelForPixels(30)).toBe(2);
  });

  it("matches the documented formula (pixels / 30) ** 0.65 + 1", () => {
    expect(levelForPixels(1)).toBeCloseTo(1.1096153019, 10);
    expect(levelForPixels(15)).toBeCloseTo(1.6372803137, 10);
    expect(levelForPixels(29)).toBeCloseTo(1.9782050106, 10);
    expect(levelForPixels(31)).toBeCloseTo(2.0215421373, 10);
    expect(levelForPixels(60)).toBeCloseTo(2.5691681958, 10);
    expect(levelForPixels(100)).toBeCloseTo(3.1871128108, 10);
    expect(levelForPixels(300)).toBeCloseTo(5.4668359215, 10);
    expect(levelForPixels(1000)).toBeCloseTo(10.7694740677, 10);
    expect(levelForPixels(3000)).toBeCloseTo(20.9526231497, 10);
    expect(levelForPixels(10000)).toBeCloseTo(44.6386377, 7);
    expect(levelForPixels(100000)).toBeCloseTo(195.9266344441, 8);
    expect(levelForPixels(1_000_000)).toBeCloseTo(871.705292794, 7);
  });

  it("is a float, not an integer level", () => {
    expect(Number.isInteger(levelForPixels(1))).toBe(false);
  });

  it("is strictly increasing", () => {
    let prev = levelForPixels(0);
    for (const p of [1, 2, 10, 29, 30, 31, 100, 1000, 1e5, 1e7]) {
      const next = levelForPixels(p);
      expect(next).toBeGreaterThan(prev);
      prev = next;
    }
  });

  it("accepts fractional pixel counts", () => {
    expect(levelForPixels(0.5)).toBeCloseTo(1.069855674, 9);
  });

  it("returns Infinity for Infinity", () => {
    expect(levelForPixels(Infinity)).toBe(Infinity);
  });

  it("returns level 1 for a negative pixel count (Batch 4)", () => {
    expect(levelForPixels(-5)).toBe(1);
    expect(levelForPixels(-1)).toBe(1);
  });

  it("propagates NaN", () => {
    expect(levelForPixels(NaN)).toBeNaN();
  });
});

describe("pixelsForLevel", () => {
  it("needs 0 pixels for level 1 and anything below", () => {
    expect(pixelsForLevel(1)).toBe(0);
    expect(pixelsForLevel(0)).toBe(0);
    expect(pixelsForLevel(0.5)).toBe(0);
    expect(pixelsForLevel(-5)).toBe(0);
    expect(pixelsForLevel(-Infinity)).toBe(0);
  });

  it("needs exactly 30 pixels for level 2", () => {
    expect(pixelsForLevel(2)).toBe(30);
  });

  it("matches the documented thresholds for integer levels", () => {
    expect(pixelsForLevel(3)).toBeCloseTo(87.1453713669, 9);
    expect(pixelsForLevel(4)).toBeCloseTo(162.612510331, 9);
    expect(pixelsForLevel(5)).toBeCloseTo(253.1438583556, 9);
    expect(pixelsForLevel(10)).toBeCloseTo(881.4276172053, 9);
    expect(pixelsForLevel(20)).toBeCloseTo(2782.4956045076, 8);
    expect(pixelsForLevel(50)).toBeCloseTo(11951.5137730889, 8);
    expect(pixelsForLevel(100)).toBeCloseTo(35263.8110984089, 8);
  });

  it("accepts fractional levels", () => {
    expect(pixelsForLevel(1.5)).toBeCloseTo(10.327570884, 9);
  });

  it("is the inverse of levelForPixels", () => {
    for (const p of [1, 30, 88, 100, 1000, 12345, 1e6]) {
      expect(pixelsForLevel(levelForPixels(p))).toBeCloseTo(p, 6);
    }
    for (const l of [1.25, 2, 3, 7.5, 50]) {
      expect(levelForPixels(pixelsForLevel(l))).toBeCloseTo(l, 9);
    }
  });

  it("propagates NaN", () => {
    // NaN <= 1 is false, so the formula runs and yields NaN.
    expect(pixelsForLevel(NaN)).toBeNaN();
  });

  it("returns Infinity for Infinity", () => {
    expect(pixelsForLevel(Infinity)).toBe(Infinity);
  });
});

describe("levelProgress", () => {
  it("describes a brand-new player at 0 pixels", () => {
    expect(levelProgress(0)).toEqual({
      level: 1,
      currentLevel: 1,
      pixelsPainted: 0,
      levelStartPixels: 0,
      nextLevelPixels: 30,
      pixelsIntoLevel: 0,
      pixelsForThisLevel: 30,
      progress: 0,
      pixelsToNextLevel: 30,
    });
  });

  it("tracks progress inside level 1", () => {
    const p = levelProgress(15);
    expect(p.currentLevel).toBe(1);
    expect(p.levelStartPixels).toBe(0);
    expect(p.nextLevelPixels).toBe(30);
    expect(p.pixelsIntoLevel).toBe(15);
    expect(p.pixelsForThisLevel).toBe(30);
    expect(p.progress).toBe(0.5);
    expect(p.pixelsToNextLevel).toBe(15);
    expect(p.level).toBeCloseTo(1.6372803137, 10);
  });

  it("is one pixel short of level 2 at 29 pixels", () => {
    const p = levelProgress(29);
    expect(p.currentLevel).toBe(1);
    expect(p.pixelsToNextLevel).toBe(1);
    expect(p.progress).toBeCloseTo(29 / 30, 12);
  });

  it("rolls over to level 2 at exactly 30 pixels", () => {
    const p = levelProgress(30);
    expect(p.level).toBe(2);
    expect(p.currentLevel).toBe(2);
    expect(p.levelStartPixels).toBe(30);
    expect(p.nextLevelPixels).toBe(88);
    expect(p.pixelsIntoLevel).toBe(0);
    expect(p.pixelsForThisLevel).toBe(58);
    expect(p.progress).toBe(0);
    expect(p.pixelsToNextLevel).toBe(58);
  });

  it("rounds fractional thresholds UP to whole pixels (ceil)", () => {
    // Level 3 needs 87.145... pixels, so the whole-pixel threshold is 88.
    expect(levelProgress(87).currentLevel).toBe(2);
    expect(levelProgress(87).pixelsToNextLevel).toBe(1);
    expect(levelProgress(88).currentLevel).toBe(3);
    expect(levelProgress(88).levelStartPixels).toBe(88);
    expect(levelProgress(88).nextLevelPixels).toBe(163);
    expect(levelProgress(88).pixelsForThisLevel).toBe(75);
  });

  it("keeps the ceil'd thresholds consistent with floor(level) for every integer level", () => {
    for (let level = 2; level <= 60; level++) {
      const threshold = Math.ceil(pixelsForLevel(level));
      expect(levelProgress(threshold).currentLevel).toBe(level);
      expect(levelProgress(threshold).levelStartPixels).toBe(threshold);
      expect(levelProgress(threshold - 1).currentLevel).toBe(level - 1);
      expect(levelProgress(threshold - 1).pixelsToNextLevel).toBe(1);
    }
  });

  it("reports a mid-level player at 100 pixels", () => {
    expect(levelProgress(100)).toEqual({
      level: levelForPixels(100),
      currentLevel: 3,
      pixelsPainted: 100,
      levelStartPixels: 88,
      nextLevelPixels: 163,
      pixelsIntoLevel: 12,
      pixelsForThisLevel: 75,
      progress: 0.16,
      pixelsToNextLevel: 63,
    });
  });

  it("reports a level-10 player at 1000 pixels", () => {
    const p = levelProgress(1000);
    expect(p.currentLevel).toBe(10);
    expect(p.levelStartPixels).toBe(882);
    expect(p.nextLevelPixels).toBe(1037);
    expect(p.pixelsIntoLevel).toBe(118);
    expect(p.pixelsForThisLevel).toBe(155);
    expect(p.progress).toBeCloseTo(118 / 155, 12);
    expect(p.pixelsToNextLevel).toBe(37);
  });

  it("echoes pixelsPainted back unchanged", () => {
    expect(levelProgress(42).pixelsPainted).toBe(42);
    expect(levelProgress(0.5).pixelsPainted).toBe(0.5);
  });

  it("handles fractional pixel counts", () => {
    const p = levelProgress(0.5);
    expect(p.currentLevel).toBe(1);
    expect(p.pixelsIntoLevel).toBe(0.5);
    expect(p.pixelsToNextLevel).toBe(29.5);
    expect(p.progress).toBeCloseTo(0.5 / 30, 12);
  });

  it("keeps progress within [0, 1] and never negative pixel counters", () => {
    for (const px of [0, 1, 29, 30, 31, 87, 88, 500, 9999, 123456]) {
      const p = levelProgress(px);
      expect(p.progress).toBeGreaterThanOrEqual(0);
      expect(p.progress).toBeLessThanOrEqual(1);
      expect(p.pixelsIntoLevel).toBeGreaterThanOrEqual(0);
      expect(p.pixelsToNextLevel).toBeGreaterThanOrEqual(0);
      expect(p.pixelsForThisLevel).toBeGreaterThanOrEqual(1);
      expect(p.pixelsIntoLevel + p.pixelsToNextLevel).toBe(p.pixelsForThisLevel);
    }
  });

  it("clamps a negative pixel count to level 1 (Batch 4)", () => {
    const p = levelProgress(-5);
    expect(p.pixelsPainted).toBe(0);
    expect(p.level).toBe(1);
    expect(p.currentLevel).toBe(1);
    expect(p.levelStartPixels).toBe(0);
    expect(p.progress).toBe(0);
    expect(Number.isNaN(p.pixelsToNextLevel)).toBe(false);
  });
});
