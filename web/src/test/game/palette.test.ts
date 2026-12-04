import { describe, expect, it } from "vitest";
import {
  FREE_INDICES,
  PAID_INDICES,
  PAID_PALETTE_INDEX,
  PALETTE,
  TRANSPARENT_COLOR,
  TRANSPARENT_INDEX,
  getClosestColor,
  getColor,
  isColorUnlocked,
} from "@/game/palette";

describe("PALETTE table", () => {
  it("has exactly 64 colors", () => {
    expect(PALETTE).toHaveLength(64);
  });

  it("stores every color at the array position equal to its index", () => {
    PALETTE.forEach((c, i) => expect(c.index).toBe(i));
  });

  it("marks 0..31 as default and 32..63 as paid", () => {
    for (const c of PALETTE) {
      expect(c.access).toBe(c.index < PAID_PALETTE_INDEX ? "default" : "paid");
    }
  });

  it("has unique names", () => {
    expect(new Set(PALETTE.map((c) => c.name)).size).toBe(64);
  });

  it("uses upper-case 6-digit hex strings", () => {
    for (const c of PALETTE) expect(c.hex).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("keeps hex and rgb channels in sync", () => {
    for (const c of PALETTE) {
      const [r, g, b] = c.rgba;
      const hex =
        "#" + [r, g, b].map((v) => v.toString(16).toUpperCase().padStart(2, "0")).join("");
      expect(c.hex).toBe(hex);
    }
  });

  it("uses a 0|1 float alpha: 0 only for Transparent", () => {
    for (const c of PALETTE) {
      expect(c.rgba[3]).toBe(c.index === TRANSPARENT_INDEX ? 0 : 1);
    }
  });

  it("keeps all rgb channels inside 0..255 integers", () => {
    for (const c of PALETTE) {
      for (const v of c.rgba.slice(0, 3)) {
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(255);
      }
    }
  });

  it("has unique opaque rgb triples (Transparent shares Black's rgb)", () => {
    const opaque = PALETTE.filter((c) => c.index !== TRANSPARENT_INDEX);
    expect(new Set(opaque.map((c) => c.rgba.slice(0, 3).join(","))).size).toBe(63);
    expect(PALETTE[0].hex).toBe(PALETTE[1].hex);
  });

  it("pins a few canonical entries", () => {
    expect(PALETTE[0]).toEqual({
      index: 0,
      name: "Transparent",
      hex: "#000000",
      rgba: [0, 0, 0, 0],
      access: "default",
    });
    expect(PALETTE[1]).toMatchObject({ name: "Black", hex: "#000000" });
    expect(PALETTE[5]).toMatchObject({ name: "White", hex: "#FFFFFF" });
    expect(PALETTE[7]).toMatchObject({ name: "Red", hex: "#ED1C24" });
    expect(PALETTE[31]).toMatchObject({ name: "Beige", hex: "#F8B277", access: "default" });
    expect(PALETTE[32]).toMatchObject({ name: "Medium Gray", hex: "#AAAAAA", access: "paid" });
    expect(PALETTE[63]).toMatchObject({ name: "Light Stone", hex: "#CDC59E", access: "paid" });
  });
});

describe("index constants and derived lists", () => {
  it("exposes the split points", () => {
    expect(TRANSPARENT_INDEX).toBe(0);
    expect(PAID_PALETTE_INDEX).toBe(32);
  });

  it("FREE_INDICES is 1..31 (Transparent excluded)", () => {
    expect(FREE_INDICES).toHaveLength(31);
    expect(FREE_INDICES).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(FREE_INDICES).not.toContain(0);
  });

  it("PAID_INDICES is 32..63", () => {
    expect(PAID_INDICES).toHaveLength(32);
    expect(PAID_INDICES).toEqual(Array.from({ length: 32 }, (_, i) => i + 32));
  });

  it("TRANSPARENT_COLOR is the palette entry 0", () => {
    expect(TRANSPARENT_COLOR).toBe(PALETTE[0]);
    expect(TRANSPARENT_COLOR.index).toBe(TRANSPARENT_INDEX);
  });
});

describe("getColor", () => {
  it("returns the palette entry for a valid index", () => {
    expect(getColor(0)).toBe(PALETTE[0]);
    expect(getColor(1)?.name).toBe("Black");
    expect(getColor(32)?.name).toBe("Medium Gray");
    expect(getColor(63)?.name).toBe("Light Stone");
  });

  it("returns undefined outside 0..63", () => {
    expect(getColor(64)).toBeUndefined();
    expect(getColor(-1)).toBeUndefined();
    expect(getColor(1000)).toBeUndefined();
  });

  it("returns undefined for a fractional index (plain array lookup)", () => {
    expect(getColor(1.5)).toBeUndefined();
  });

  it("returns undefined for NaN", () => {
    expect(getColor(NaN)).toBeUndefined();
  });
});

describe("isColorUnlocked", () => {
  it("treats every free color (incl. the eraser) as unlocked regardless of bitmap", () => {
    expect(isColorUnlocked(0, 0)).toBe(true);
    expect(isColorUnlocked(1, 0)).toBe(true);
    expect(isColorUnlocked(31, 0)).toBe(true);
    for (const i of FREE_INDICES) expect(isColorUnlocked(i, 0)).toBe(true);
  });

  it("treats negative indices as unlocked (they are < 32)", () => {
    expect(isColorUnlocked(-1, 0)).toBe(true);
  });

  it("locks every paid color when the bitmap is 0", () => {
    for (const i of PAID_INDICES) expect(isColorUnlocked(i, 0)).toBe(false);
  });

  it("unlocks paid color 32 with bit 0", () => {
    expect(isColorUnlocked(32, 1)).toBe(true);
    expect(isColorUnlocked(33, 1)).toBe(false);
  });

  it("unlocks paid color 33 with bit 1 only", () => {
    expect(isColorUnlocked(33, 0b10)).toBe(true);
    expect(isColorUnlocked(32, 0b10)).toBe(false);
  });

  it("maps color N to bit (N - 32) for every paid color", () => {
    for (const i of PAID_INDICES) {
      const bit = i - PAID_PALETTE_INDEX;
      const mask = bit === 31 ? -2147483648 : 1 << bit;
      expect(isColorUnlocked(i, mask)).toBe(true);
      for (const other of PAID_INDICES) {
        if (other !== i) expect(isColorUnlocked(other, mask)).toBe(false);
      }
    }
  });

  it("unlocks color 63 through bit 31, whether given signed or unsigned", () => {
    expect(isColorUnlocked(63, 1 << 31)).toBe(true);
    expect(isColorUnlocked(63, 2147483648)).toBe(true);
    expect(isColorUnlocked(63, 0x7fffffff)).toBe(false);
  });

  it("unlocks everything with an all-ones bitmap", () => {
    for (const i of PAID_INDICES) {
      expect(isColorUnlocked(i, -1)).toBe(true);
      expect(isColorUnlocked(i, 0xffffffff)).toBe(true);
    }
  });

  it("combines multiple bits", () => {
    const bitmap = (1 << 0) | (1 << 5) | (1 << 30);
    expect(isColorUnlocked(32, bitmap)).toBe(true);
    expect(isColorUnlocked(37, bitmap)).toBe(true);
    expect(isColorUnlocked(62, bitmap)).toBe(true);
    expect(isColorUnlocked(33, bitmap)).toBe(false);
    expect(isColorUnlocked(63, bitmap)).toBe(false);
  });

  it("quirk: index 64 aliases bit 0 because the shift count wraps mod 32", () => {
    expect(isColorUnlocked(64, 1)).toBe(true);
    expect(isColorUnlocked(64, 0)).toBe(false);
  });
});

describe("getClosestColor", () => {
  const opaque = (r: number, g: number, b: number) => ({ r, g, b, a: 255 });

  it("returns Transparent for alpha <= 128 (0-255 scale)", () => {
    expect(getClosestColor({ r: 255, g: 0, b: 0, a: 0 })).toBe(TRANSPARENT_COLOR);
    expect(getClosestColor({ r: 255, g: 0, b: 0, a: 128 })).toBe(TRANSPARENT_COLOR);
    expect(getClosestColor({ r: 255, g: 0, b: 0, a: -1 })).toBe(TRANSPARENT_COLOR);
  });

  it("treats alpha 129 and above as opaque", () => {
    expect(getClosestColor({ r: 237, g: 28, b: 36, a: 129 }).name).toBe("Red");
    expect(getClosestColor({ r: 237, g: 28, b: 36, a: 300 }).name).toBe("Red");
  });

  it("never returns Transparent for an opaque color, even pure black", () => {
    const c = getClosestColor(opaque(0, 0, 0));
    expect(c.index).toBe(1);
    expect(c.name).toBe("Black");
  });

  it("returns the exact free color on an exact rgb match", () => {
    for (const c of PALETTE) {
      if (c.index === TRANSPARENT_INDEX || c.access === "paid") continue;
      const [r, g, b] = c.rgba;
      expect(getClosestColor(opaque(r, g, b))).toBe(c);
    }
  });

  it("returns the exact paid color on an exact match only when paid colors are enabled", () => {
    for (const c of PALETTE) {
      if (c.access !== "paid") continue;
      const [r, g, b] = c.rgba;
      expect(getClosestColor(opaque(r, g, b), true)).toBe(c);
      expect(getClosestColor(opaque(r, g, b), false).access).toBe("default");
    }
  });

  it("defaults usePaidColors to false", () => {
    // Medium Gray (170,170,170) is paid; the nearest free color is Light Gray (210).
    const c = getClosestColor(opaque(170, 170, 170));
    expect(c.name).toBe("Light Gray");
    expect(c.index).toBe(4);
  });

  it("picks Medium Gray for (170,170,170) with paid colors", () => {
    expect(getClosestColor(opaque(170, 170, 170), true).name).toBe("Medium Gray");
  });

  it("uses Euclidean rgb distance (nearest by squared channel difference)", () => {
    // (250, 250, 250): White is 5^2*3 = 75 away; Light Gray is 40^2*3 = 4800.
    expect(getClosestColor(opaque(250, 250, 250)).name).toBe("White");
    // (100, 100, 100): Gray (120) is 1200 away; Dark Gray (60) is 4800.
    expect(getClosestColor(opaque(100, 100, 100)).name).toBe("Gray");
  });

  it("breaks exact ties in favour of the lower palette index", () => {
    // (30,30,30) is exactly 30 per channel from both Black (1) and Dark Gray (2)
    // and no other free color is closer.
    expect(getClosestColor(opaque(30, 30, 30)).index).toBe(1);
    // With paid colors, Dark Slate (51,57,65) is closer than either.
    expect(getClosestColor(opaque(30, 30, 30), true).name).toBe("Dark Slate");
  });

  it("prefers a closer non-gray over a same-hue gray (pure distance, no hue logic)", () => {
    // (90,90,90): Dark Brown (104,70,52) is 2040 away, Dark Gray (60) is 2700.
    expect(getClosestColor(opaque(90, 90, 90)).name).toBe("Dark Brown");
  });

  it("snaps near-primaries to the expected named colors", () => {
    expect(getClosestColor(opaque(255, 255, 255)).name).toBe("White");
    expect(getClosestColor(opaque(240, 30, 40)).name).toBe("Red");
    expect(getClosestColor(opaque(20, 230, 120)).name).toBe("Green");
    expect(getClosestColor(opaque(64, 147, 228)).name).toBe("Blue");
  });

  it("ignores alpha once it is above the threshold (distance is rgb only)", () => {
    const a = getClosestColor({ r: 40, g: 80, b: 158, a: 129 });
    const b = getClosestColor({ r: 40, g: 80, b: 158, a: 255 });
    expect(a).toBe(b);
    expect(a.name).toBe("Dark Blue");
  });
});
