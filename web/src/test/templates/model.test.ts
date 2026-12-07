/** templates/model.ts: the template record, its repairs and its geometry helpers. */
import { describe, expect, it } from "vitest";
import { WORLD_PIXELS } from "@/game/coords";
import {
  TEMPLATE_LIMITS,
  accountBlocker,
  clampPosition,
  cleanName,
  dataUrlBytes,
  fitSize,
  normalizeTemplate,
  paletteIndices,
  parsePosition,
  positionText,
  resizeFromCorner,
} from "@/templates/model";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("normalizeTemplate", () => {
  it("refuses what cannot be a template", () => {
    expect(normalizeTemplate(null)).toBeNull();
    expect(normalizeTemplate("text")).toBeNull();
    expect(normalizeTemplate({})).toBeNull();
    // No image, or something that is not an image data URL.
    expect(normalizeTemplate({ w: 4, h: 4 })).toBeNull();
    expect(normalizeTemplate({ image: "https://example.org/a.png", w: 4, h: 4 })).toBeNull();
    expect(normalizeTemplate({ image: "data:text/html;base64,AAAA", w: 4, h: 4 })).toBeNull();
    // An image with no size at all.
    expect(normalizeTemplate({ image: PNG })).toBeNull();
    expect(normalizeTemplate({ image: PNG, w: 0, h: -3 })).toBeNull();
  });

  it("fills the defaults of a bare record", () => {
    const t = normalizeTemplate({ image: PNG, naturalW: 20, naturalH: 10 })!;
    expect(t).toMatchObject({
      remoteId: null,
      owner: null,
      name: "Template",
      image: PNG,
      naturalW: 20,
      naturalH: 10,
      gx: 0,
      gy: 0,
      w: 20,
      h: 10,
      opacity: 0.7,
      visible: true,
      locked: false,
      aspectLock: true,
      easyPaint: false,
      disabled: [],
      sortOrder: 0,
      remoteUpdatedAt: null,
      remoteImageHash: null,
      dirty: false,
      imageDirty: false,
    });
    expect(t.id).toBeTruthy();
    expect(Number.isFinite(t.updatedAt)).toBe(true);
  });

  it("takes the placed size as the natural size when that is missing", () => {
    expect(normalizeTemplate({ image: PNG, w: 7, h: 9 })).toMatchObject({ naturalW: 7, naturalH: 9, w: 7, h: 9 });
  });

  it("keeps valid fields and drops unknown ones", () => {
    const t = normalizeTemplate({
      id: "abc",
      remoteId: 12,
      owner: 3,
      name: "  Castle  ",
      image: PNG,
      naturalW: 40,
      naturalH: 30,
      gx: 1500,
      gy: 2500,
      w: 80,
      h: 60,
      opacity: 0.4,
      visible: false,
      locked: true,
      aspectLock: false,
      easyPaint: true,
      disabled: [9, 7, 7],
      sortOrder: 4,
      updatedAt: 1234,
      remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
      remoteImageHash: "hash",
      dirty: true,
      imageDirty: true,
      somethingElse: "x",
    })!;
    expect(t).toEqual({
      id: "abc",
      remoteId: 12,
      owner: 3,
      name: "Castle",
      image: PNG,
      naturalW: 40,
      naturalH: 30,
      gx: 1500,
      gy: 2500,
      w: 80,
      h: 60,
      opacity: 0.4,
      visible: false,
      locked: true,
      aspectLock: false,
      easyPaint: true,
      disabled: [7, 9],
      sortOrder: 4,
      updatedAt: 1234,
      remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
      remoteImageHash: "hash",
      dirty: true,
      imageDirty: true,
    });
  });

  it("clamps and repairs out-of-range values", () => {
    const t = normalizeTemplate({
      image: PNG,
      w: 10.4,
      h: 19.6,
      gx: -1,
      gy: WORLD_PIXELS + 500,
      opacity: 7,
      remoteId: -4,
      owner: 1.5,
      visible: "yes",
      disabled: [0, 64, 5, "6", 5.5],
    })!;
    expect(t.w).toBe(10);
    expect(t.h).toBe(20);
    expect(t.gx).toBe(WORLD_PIXELS - 1);
    expect(t.gy).toBe(WORLD_PIXELS - 20);
    expect(t.opacity).toBe(1);
    expect(t.remoteId).toBeNull();
    expect(t.owner).toBeNull();
    expect(t.visible).toBe(true);
    expect(t.disabled).toEqual([5]);
    expect(normalizeTemplate({ image: PNG, w: 1, h: 1, opacity: -2 })!.opacity).toBe(0);
    expect(normalizeTemplate({ image: PNG, w: 1, h: 1, sortOrder: -3 })!.sortOrder).toBe(0);
    expect(normalizeTemplate({ image: PNG, w: 1, h: 1, sortOrder: 2.6 })!.sortOrder).toBe(3);
    expect(normalizeTemplate({ image: PNG, w: 1, h: 1, sortOrder: "x" })!.sortOrder).toBe(0);
  });

  it("reads numbers saved as text", () => {
    expect(normalizeTemplate({ image: PNG, w: "12", h: "8", gx: "100", gy: "200" })).toMatchObject({ w: 12, h: 8, gx: 100, gy: 200 });
  });

  it("shrinks a placed size above the limits, keeping the shape", () => {
    const t = normalizeTemplate({ image: PNG, naturalW: 100, naturalH: 50, w: 8000, h: 4000 })!;
    expect(t.w / t.h).toBeCloseTo(2, 2);
    expect(t.w).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxSide);
    expect(t.w * t.h).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxPixels);
    // The natural size is a fact about the image: left as it is.
    expect(t).toMatchObject({ naturalW: 100, naturalH: 50 });
  });

  it("caps a long id and gives a missing one", () => {
    expect(normalizeTemplate({ image: PNG, w: 1, h: 1, id: "x".repeat(100) })!.id).toHaveLength(64);
    const a = normalizeTemplate({ image: PNG, w: 1, h: 1 })!;
    const b = normalizeTemplate({ image: PNG, w: 1, h: 1, id: "" })!;
    expect(a.id).not.toBe(b.id);
  });
});

describe("cleanName", () => {
  it("trims, replaces control characters and falls back when empty", () => {
    expect(cleanName("  Castle\n\tplan  ")).toBe("Castle  plan");
    expect(cleanName("a\u0000b c\u0085d")).toBe("a b c d");
    expect(cleanName("   ", "Template")).toBe("Template");
    expect(cleanName(null, "Template")).toBe("Template");
    expect(cleanName(undefined)).toBe("");
    expect(cleanName(42)).toBe("42");
  });

  it("caps the length by characters, not by UTF-16 units", () => {
    expect(cleanName("x".repeat(500))).toHaveLength(TEMPLATE_LIMITS.nameMax);
    expect(cleanName("😀😀😀😀", "", 2)).toBe("😀😀");
    // The cut never leaves a trailing space.
    expect(cleanName("ab cd", "", 3)).toBe("ab");
  });
});

describe("paletteIndices", () => {
  it("keeps unique valid palette colours in ascending order", () => {
    expect(paletteIndices([9, 3, 9, 63, 1])).toEqual([1, 3, 9, 63]);
  });

  it("drops transparent, out-of-range and non-integer entries", () => {
    expect(paletteIndices([0, -1, 64, 2.5, "3", null, 4])).toEqual([4]);
    expect(paletteIndices("1,2")).toEqual([]);
    expect(paletteIndices(undefined)).toEqual([]);
  });
});

describe("fitSize", () => {
  it("leaves a size within the limits alone", () => {
    expect(fitSize(10, 5)).toEqual({ w: 10, h: 5 });
    expect(fitSize(2000, 2000)).toEqual({ w: 2000, h: 2000 });
  });

  it("scales down to the longest side and the pixel count, keeping the shape", () => {
    expect(fitSize(8000, 2000)).toEqual({ w: 4000, h: 1000 });
    // 4000 x 4000 fits the side limit but not the pixel limit.
    expect(fitSize(4000, 4000)).toEqual({ w: 2000, h: 2000 });
  });

  it("never returns a side below 1", () => {
    expect(fitSize(100_000, 1)).toEqual({ w: 4000, h: 1 });
  });
});

describe("clampPosition", () => {
  it("wraps X around the world", () => {
    expect(clampPosition(-1, 0, 10).gx).toBe(WORLD_PIXELS - 1);
    expect(clampPosition(WORLD_PIXELS + 5, 0, 10).gx).toBe(5);
    expect(clampPosition(WORLD_PIXELS, 0, 10).gx).toBe(0);
  });

  it("clamps Y so the whole template stays on the map", () => {
    expect(clampPosition(0, -50, 10).gy).toBe(0);
    expect(clampPosition(0, WORLD_PIXELS, 10).gy).toBe(WORLD_PIXELS - 10);
    expect(clampPosition(0, WORLD_PIXELS - 10, 10).gy).toBe(WORLD_PIXELS - 10);
  });

  it("rounds to whole pixels", () => {
    expect(clampPosition(10.6, 20.4, 5)).toEqual({ gx: 11, gy: 20 });
  });
});

describe("dataUrlBytes", () => {
  it("is the decoded size of the base64 part", () => {
    expect(dataUrlBytes("data:image/png;base64,AAAA")).toBe(3);
    expect(dataUrlBytes("data:image/png;base64,AAA=")).toBe(2);
    expect(dataUrlBytes("data:image/png;base64,AA==")).toBe(1);
    expect(dataUrlBytes("data:image/png;base64,AAAAAAAA")).toBe(6);
    expect(dataUrlBytes(`data:image/png;base64,${btoa("hello world")}`)).toBe(11);
  });

  it("is 0 without a payload", () => {
    expect(dataUrlBytes("data:image/png;base64,")).toBe(0);
    expect(dataUrlBytes("no comma here")).toBe(0);
  });
});

describe("accountBlocker", () => {
  const ok = { image: PNG, naturalW: 100, naturalH: 100, w: 100, h: 100 };

  it("is null for a template the account takes", () => {
    expect(accountBlocker(ok)).toBeNull();
    for (const kind of ["jpeg", "webp", "gif"]) {
      expect(accountBlocker({ ...ok, image: `data:image/${kind};base64,AAAA` })).toBeNull();
    }
    expect(accountBlocker({ ...ok, naturalW: 2000, naturalH: 2000, w: 4000, h: 1000 })).toBeNull();
  });

  it("names the format for an image type or encoding the account does not take", () => {
    expect(accountBlocker({ ...ok, image: "data:image/svg+xml;base64,AAAA" })).toBe("format");
    expect(accountBlocker({ ...ok, image: "data:image/png;base64,AA_-" })).toBe("format");
    expect(accountBlocker({ ...ok, image: "data:image/png;base64," })).toBe("format");
  });

  it("names the bytes for an image above the size limit", () => {
    const base64Length = Math.ceil((TEMPLATE_LIMITS.maxImageBytes + 3) / 3) * 4;
    expect(accountBlocker({ ...ok, image: `data:image/png;base64,${"A".repeat(base64Length)}` })).toBe("bytes");
    const atLimit = (TEMPLATE_LIMITS.maxImageBytes / 3) * 4;
    expect(Number.isInteger(atLimit) ? accountBlocker({ ...ok, image: `data:image/png;base64,${"A".repeat(atLimit)}` }) : null).toBeNull();
  });

  it("names the pixels for an image or a placed size above the limits", () => {
    expect(accountBlocker({ ...ok, naturalW: 4001 })).toBe("pixels");
    expect(accountBlocker({ ...ok, naturalH: 4001 })).toBe("pixels");
    expect(accountBlocker({ ...ok, naturalW: 2001, naturalH: 2000 })).toBe("pixels");
    expect(accountBlocker({ ...ok, w: 4001 })).toBe("pixels");
    expect(accountBlocker({ ...ok, w: 2001, h: 2000 })).toBe("pixels");
  });
});

describe("positionText and parsePosition", () => {
  it("writes the tile and the pixel inside it", () => {
    expect(positionText(1_234_567, 890_123)).toBe("[1234, 890] · 567, 123");
    expect(positionText(0, 0)).toBe("[0, 0] · 0, 0");
    expect(positionText(-1, 5)).toBe("[2047, 0] · 999, 5");
  });

  it("round-trips", () => {
    for (const [gx, gy] of [
      [0, 0],
      [999, 1000],
      [1_234_567, 890_123],
      [WORLD_PIXELS - 1, WORLD_PIXELS - 1],
    ] as const) {
      expect(parsePosition(positionText(gx, gy))).toEqual({ gx, gy });
    }
  });

  it("reads four loose numbers and a plain world pixel", () => {
    expect(parsePosition("12 34 56 78")).toEqual({ gx: 12_056, gy: 34_078 });
    expect(parsePosition("1500, 2500")).toEqual({ gx: 1500, gy: 2500 });
  });

  it("refuses what is not a position on the world", () => {
    expect(parsePosition("")).toBeNull();
    expect(parsePosition("hello")).toBeNull();
    expect(parsePosition("1 2 3")).toBeNull();
    expect(parsePosition("1 2 3 4 5")).toBeNull();
    expect(parsePosition("[2048, 0] · 0, 0")).toBeNull();
    expect(parsePosition("[0, 0] · 1000, 0")).toBeNull();
    expect(parsePosition("-5, 10")).toBeNull();
    expect(parsePosition(`${WORLD_PIXELS}, 0`)).toBeNull();
  });
});

describe("resizeFromCorner", () => {
  it("keeps the opposite corner still once the size limit is reached", () => {
    const start = { gx: 10_000, gy: 20_000, w: 1000, h: 500 };
    // Far past the 4000 px side limit, from the top left.
    const big = resizeFromCorner(start, "nw", -9000, -4500, true);
    expect(big.w).toBeLessThanOrEqual(4000);
    expect(big.gx + big.w).toBe(11_000);
    expect(big.gy + big.h).toBe(20_500);
    // Further still: nothing moves any more.
    expect(resizeFromCorner(start, "nw", -20_000, -10_000, true)).toEqual(big);
    // Free shape, past the pixel-count limit.
    const free = resizeFromCorner(start, "sw", -6000, 6000, false);
    expect(free.w * free.h).toBeLessThanOrEqual(4_000_000);
    expect(free.gx + free.w).toBe(11_000);
    expect(free.gy).toBe(20_000);
  });

  const start = { gx: 100, gy: 200, w: 40, h: 20 };

  it("moves the dragged corner and keeps the opposite one in place", () => {
    expect(resizeFromCorner(start, "se", 10, 5, false)).toEqual({ gx: 100, gy: 200, w: 50, h: 25 });
    expect(resizeFromCorner(start, "nw", 10, 5, false)).toEqual({ gx: 110, gy: 205, w: 30, h: 15 });
    expect(resizeFromCorner(start, "ne", 10, 5, false)).toEqual({ gx: 100, gy: 205, w: 50, h: 15 });
    expect(resizeFromCorner(start, "sw", 10, 5, false)).toEqual({ gx: 110, gy: 200, w: 30, h: 25 });
  });

  it("keeps the far edges fixed for every corner", () => {
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      const r = resizeFromCorner(start, corner, -7, 9, false);
      if (corner === "nw" || corner === "sw") expect(r.gx + r.w).toBe(start.gx + start.w);
      else expect(r.gx).toBe(start.gx);
      if (corner === "nw" || corner === "ne") expect(r.gy + r.h).toBe(start.gy + start.h);
      else expect(r.gy).toBe(start.gy);
    }
  });

  it("keeps the shape: the side that moved more leads", () => {
    // Width +50%, height +10%: the width leads.
    expect(resizeFromCorner(start, "se", 20, 2, true)).toEqual({ gx: 100, gy: 200, w: 60, h: 30 });
    // Height +100%, width +5%: the height leads.
    expect(resizeFromCorner(start, "se", 2, 20, true)).toEqual({ gx: 100, gy: 200, w: 80, h: 40 });
    // From the north-west the far corner still stays put.
    expect(resizeFromCorner(start, "nw", -40, 0, true)).toEqual({ gx: 60, gy: 180, w: 80, h: 40 });
  });

  it("never goes below one pixel", () => {
    expect(resizeFromCorner(start, "se", -500, -500, false)).toEqual({ gx: 100, gy: 200, w: 1, h: 1 });
    expect(resizeFromCorner(start, "nw", 500, 500, false)).toEqual({ gx: 139, gy: 219, w: 1, h: 1 });
    const kept = resizeFromCorner(start, "se", -500, -500, true);
    expect(kept.w).toBeGreaterThanOrEqual(1);
    expect(kept.h).toBeGreaterThanOrEqual(1);
  });
});
