import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_COLOR_PRICE,
  DEFAULT_PALETTE,
  FREE_INDICES,
  MAX_COLOR_INDEX,
  PAID_INDICES,
  PAID_PALETTE_INDEX,
  PALETTE,
  TRANSPARENT_COLOR,
  TRANSPARENT_INDEX,
  getClosestColor,
  applyPalette,
  colorPrice,
  getColor,
  isColorUnlocked,
  isPaidColor,
  isPaletteIndex,
  isPickableColor,
  onPaletteChange,
  paletteDerived,
  paletteFromServer,
  paletteVersion,
  resetPalette,
  setOwnedColors,
} from "@/game/palette";
import { builtInColors, customColor, paletteWith } from "../helpers/palette";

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
      price: 0,
      enabled: true,
      custom: false,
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

  it("an id that is no colour is never unlocked", () => {
    expect(isColorUnlocked(-1, 0)).toBe(false);
    expect(isColorUnlocked(64, 0xffffffff)).toBe(false);
    expect(isColorUnlocked(1.5, 0)).toBe(false);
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

  it("colour 64 does not exist in the built-in palette, so no bitmap unlocks it", () => {
    expect(isColorUnlocked(64, 1)).toBe(false);
    expect(isColorUnlocked(64, 0)).toBe(false);
    expect(isColorUnlocked(64, -1)).toBe(false);
  });

  it("a free custom colour is unlocked for everyone", () => {
    applyPalette(paletteWith([{}]));
    expect(isColorUnlocked(64, 0)).toBe(true);
  });

  it("a paid custom colour ignores the bitmap (no bit 0 alias) and unlocks through setOwnedColors", () => {
    applyPalette(paletteWith([{ paid: true, price: 500 }, { paid: true, price: 500 }]));
    expect(isColorUnlocked(64, 0)).toBe(false);
    expect(isColorUnlocked(64, 1)).toBe(false);
    expect(isColorUnlocked(64, 0xffffffff)).toBe(false);
    setOwnedColors([64]);
    expect(isColorUnlocked(64, 0)).toBe(true);
    expect(isColorUnlocked(65, 0)).toBe(false);
    setOwnedColors(undefined);
    expect(isColorUnlocked(64, 0)).toBe(false);
  });

  it("a built-in free colour made premium is not unlocked by a full bitmap, only by the owned list", () => {
    applyPalette(builtInColors({ 5: { paid: true, price: 300 } }));
    expect(isColorUnlocked(5, 0)).toBe(false);
    expect(isColorUnlocked(5, 0xffffffff)).toBe(false);
    expect(isColorUnlocked(5, -1)).toBe(false);
    setOwnedColors([5]);
    expect(isColorUnlocked(5, 0)).toBe(true);
  });

  it("a built-in paid colour made free is unlocked without its bit", () => {
    applyPalette(builtInColors({ 40: { paid: false, price: 0 } }));
    expect(isColorUnlocked(40, 0)).toBe(true);
    expect(isColorUnlocked(41, 0)).toBe(false);
  });

  it("a built-in paid colour 32..63 is not unlocked by the owned list", () => {
    setOwnedColors([32]);
    expect(isColorUnlocked(32, 0)).toBe(false);
  });

  it("a retired colour is locked even when the account owns it", () => {
    applyPalette(paletteWith([{ paid: true, price: 500, enabled: false }, { enabled: false }]));
    setOwnedColors([64, 65]);
    expect(isColorUnlocked(64, -1)).toBe(false);
    expect(isColorUnlocked(65, -1)).toBe(false);
  });
});

describe("applyPalette", () => {
  it("adds colour 64 after the built-in colours", () => {
    expect(applyPalette(paletteWith([{ name: "Mint", hex: "#aaffcc" }]))).toBe(true);
    expect(PALETTE).toHaveLength(65);
    expect(PALETTE[64]).toEqual({
      index: 64,
      name: "Mint",
      hex: "#AAFFCC",
      rgba: [170, 255, 204, 1],
      access: "default",
      price: 0,
      enabled: true,
      custom: true,
    });
    expect(getColor(64)).toBe(PALETTE[64]);
    expect(PALETTE[0]).toBe(TRANSPARENT_COLOR);
  });

  it("replaces the list in place: PALETTE, FREE_INDICES and PAID_INDICES stay the same arrays", () => {
    const palette = PALETTE;
    const free = FREE_INDICES;
    const paid = PAID_INDICES;
    applyPalette(paletteWith([{}, { paid: true, price: 10 }]));
    expect(PALETTE).toBe(palette);
    expect(FREE_INDICES).toBe(free);
    expect(PAID_INDICES).toBe(paid);
    expect(palette).toHaveLength(66);
    expect(free).toContain(64);
    expect(paid).toContain(65);
  });

  it("bumps the version by one and calls every listener once", () => {
    const listener = vi.fn();
    const other = vi.fn();
    const off = onPaletteChange(listener);
    const offOther = onPaletteChange(other);
    const before = paletteVersion();
    applyPalette(paletteWith([{}]));
    expect(paletteVersion()).toBe(before + 1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    off();
    offOther();
  });

  it("a listener that was removed is not called again", () => {
    const listener = vi.fn();
    const off = onPaletteChange(listener);
    off();
    applyPalette(paletteWith([{}]));
    expect(listener).not.toHaveBeenCalled();
  });

  it("an unchanged list returns false, keeps the version and calls no listener", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    const listener = vi.fn();
    const off = onPaletteChange(listener);
    const before = paletteVersion();
    expect(applyPalette(paletteWith([{ name: "Mint" }]))).toBe(false);
    expect(applyPalette(paletteWith([{ name: "Mint", hex: customColor(64).hex.toLowerCase() }]))).toBe(false);
    expect(paletteVersion()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it("the built-in list on a fresh palette is no change", () => {
    const before = paletteVersion();
    expect(applyPalette(builtInColors())).toBe(false);
    expect(paletteVersion()).toBe(before);
  });

  it.each([
    ["a name", { name: "Renamed" }],
    ["a colour value", { hex: "#010203" }],
    ["the premium flag", { paid: true, price: 0 }],
    ["retirement", { enabled: false }],
  ])("a change of %s alone counts as a change", (_what, edit) => {
    applyPalette(paletteWith([{}]));
    expect(applyPalette(paletteWith([edit]))).toBe(true);
  });

  it("a price change alone counts as a change", () => {
    applyPalette(paletteWith([{ paid: true, price: 100 }]));
    expect(applyPalette(paletteWith([{ paid: true, price: 101 }]))).toBe(true);
    expect(colorPrice(64)).toBe(101);
  });

  const refused: Array<[string, () => unknown]> = [
    ["a gap in the ids", () => [...builtInColors(), customColor(65)]],
    ["ids out of order", () => [...builtInColors().slice(1), builtInColors()[0]]],
    ["a bad hex value", () => paletteWith([{ hex: "#12345" }])],
    ["a hex value without #", () => paletteWith([{ hex: "123456" }])],
    ["a hex value that is not a string", () => paletteWith([{ hex: 0x123456 as unknown as string }])],
    ["a name that is not a string", () => paletteWith([{ name: null as unknown as string }])],
    ["fewer than 63 colours", () => builtInColors().slice(0, 62)],
    ["an empty list", () => []],
    ["more than 255 colours", () => paletteWith(Array.from({ length: 193 }, () => ({})))],
    ["a null entry", () => [...builtInColors(), null]],
    ["something that is not a list", () => ({ colors: builtInColors() })],
    ["null", () => null],
  ];

  it.each(refused)("refuses %s and leaves the palette intact", (_what, build) => {
    applyPalette(paletteWith([{ name: "Kept" }]));
    const listener = vi.fn();
    const off = onPaletteChange(listener);
    const before = paletteVersion();
    const snapshot = [...PALETTE];
    expect(applyPalette(build() as never)).toBe(false);
    expect(paletteFromServer(build() as never)).toBeNull();
    expect([...PALETTE]).toEqual(snapshot);
    expect(PALETTE[64].name).toBe("Kept");
    expect(paletteVersion()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it("accepts the largest palette: 255 colours, ids 1..255", () => {
    expect(applyPalette(paletteWith(Array.from({ length: 192 }, () => ({}))))).toBe(true);
    expect(PALETTE).toHaveLength(MAX_COLOR_INDEX + 1);
    expect(PALETTE[MAX_COLOR_INDEX].index).toBe(255);
  });

  it("truncates a fractional price, floors a negative one at 0 and reads a missing one as 0", () => {
    applyPalette(
      paletteWith([
        { paid: true, price: 12.9 },
        { paid: true, price: -5 },
        { paid: true, price: undefined as unknown as number },
      ]),
    );
    expect(PALETTE[64].price).toBe(12);
    expect(PALETTE[65].price).toBe(0);
    expect(PALETTE[66].price).toBe(0);
  });

  it("resetPalette puts the built-in colours back and counts as one change", () => {
    applyPalette(paletteWith([{}], { 5: { paid: true, price: 9 } }));
    const before = paletteVersion();
    resetPalette();
    expect(paletteVersion()).toBe(before + 1);
    expect([...PALETTE]).toEqual([...DEFAULT_PALETTE]);
    expect(FREE_INDICES).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(PAID_INDICES).toEqual(Array.from({ length: 32 }, (_, i) => i + 32));
    resetPalette();
    expect(paletteVersion()).toBe(before + 1);
  });

  it("DEFAULT_PALETTE is not touched by a custom palette", () => {
    applyPalette(paletteWith([{}], { 1: { name: "Ink" } }));
    expect(DEFAULT_PALETTE).toHaveLength(64);
    expect(DEFAULT_PALETTE[1].name).toBe("Black");
    expect(PALETTE[1].name).toBe("Ink");
  });
});

describe("free and paid lists follow the premium flag", () => {
  it("a built-in free colour made premium moves to PAID_INDICES, in id order", () => {
    applyPalette(builtInColors({ 5: { paid: true, price: 300 } }));
    expect(FREE_INDICES).not.toContain(5);
    expect(FREE_INDICES).toHaveLength(30);
    expect(PAID_INDICES[0]).toBe(5);
    expect(PAID_INDICES).toHaveLength(33);
    expect(isPaidColor(5)).toBe(true);
  });

  it("a built-in paid colour made free moves to FREE_INDICES, in id order", () => {
    applyPalette(builtInColors({ 40: { paid: false, price: 0 } }));
    expect(PAID_INDICES).not.toContain(40);
    expect(PAID_INDICES).toHaveLength(31);
    expect(FREE_INDICES[FREE_INDICES.length - 1]).toBe(40);
    expect(isPaidColor(40)).toBe(false);
  });

  it("custom colours join the list of their flag", () => {
    applyPalette(paletteWith([{}, { paid: true, price: 10 }]));
    expect(FREE_INDICES).toContain(64);
    expect(PAID_INDICES).not.toContain(64);
    expect(PAID_INDICES).toContain(65);
    expect(FREE_INDICES).not.toContain(65);
  });

  it("with every colour free PAID_INDICES is empty", () => {
    applyPalette(builtInColors(Object.fromEntries(PAID_INDICES.map((id) => [id, { paid: false, price: 0 }]))));
    expect(PAID_INDICES).toEqual([]);
    expect(FREE_INDICES).toHaveLength(63);
  });

  it("the eraser is in neither list", () => {
    applyPalette(paletteWith([{}]));
    expect(FREE_INDICES).not.toContain(0);
    expect(PAID_INDICES).not.toContain(0);
  });
});

describe("retired colours", () => {
  const retire = () =>
    applyPalette(paletteWith([{ name: "Gone", hex: "#010203", enabled: false }, { name: "Gone too", hex: "#040506", paid: true, price: 5, enabled: false }]));

  it("are in neither list", () => {
    retire();
    expect(FREE_INDICES).not.toContain(64);
    expect(PAID_INDICES).not.toContain(64);
    expect(FREE_INDICES).not.toContain(65);
    expect(PAID_INDICES).not.toContain(65);
  });

  it("can still be read with getColor and are still palette ids, but cannot be picked", () => {
    retire();
    expect(getColor(64)).toMatchObject({ name: "Gone", hex: "#010203", enabled: false });
    expect(isPaletteIndex(64)).toBe(true);
    expect(isPaletteIndex(65)).toBe(true);
    expect(isPickableColor(64)).toBe(false);
    expect(isPickableColor(65)).toBe(false);
  });

  it("are never the closest colour, with or without paid colours", () => {
    retire();
    expect(getClosestColor({ r: 1, g: 2, b: 3, a: 255 }).index).toBe(1);
    expect(getClosestColor({ r: 1, g: 2, b: 3, a: 255 }, true).index).toBe(1);
    expect(getClosestColor({ r: 4, g: 5, b: 6, a: 255 }, true).index).toBe(1);
  });

  it("come back when the owner enables them again", () => {
    retire();
    applyPalette(paletteWith([{ name: "Gone", hex: "#010203" }, { name: "Gone too", hex: "#040506", paid: true, price: 5, enabled: false }]));
    expect(FREE_INDICES).toContain(64);
    expect(isPickableColor(64)).toBe(true);
    expect(getClosestColor({ r: 1, g: 2, b: 3, a: 255 }).index).toBe(64);
  });
});

describe("isPickableColor, isPaletteIndex, isPaidColor and colorPrice", () => {
  it("isPickableColor: known colours other than the eraser", () => {
    expect(isPickableColor(0)).toBe(false);
    expect(isPickableColor(1)).toBe(true);
    expect(isPickableColor(63)).toBe(true);
    expect(isPickableColor(64)).toBe(false);
    expect(isPickableColor(-1)).toBe(false);
    expect(isPickableColor(1.5)).toBe(false);
    applyPalette(paletteWith([{}]));
    expect(isPickableColor(64)).toBe(true);
    expect(isPickableColor(65)).toBe(false);
  });

  it("isPaletteIndex: whole ids from 1 to the last colour", () => {
    expect(isPaletteIndex(0)).toBe(false);
    expect(isPaletteIndex(1)).toBe(true);
    expect(isPaletteIndex(63)).toBe(true);
    expect(isPaletteIndex(64)).toBe(false);
    expect(isPaletteIndex(1.5)).toBe(false);
    expect(isPaletteIndex("7")).toBe(false);
    expect(isPaletteIndex(null)).toBe(false);
    expect(isPaletteIndex(NaN)).toBe(false);
    applyPalette(paletteWith([{}]));
    expect(isPaletteIndex(64)).toBe(true);
    expect(isPaletteIndex(65)).toBe(false);
  });

  it("isPaidColor reads the flag, not the id", () => {
    expect(isPaidColor(31)).toBe(false);
    expect(isPaidColor(32)).toBe(true);
    expect(isPaidColor(0)).toBe(false);
    expect(isPaidColor(64)).toBe(false);
    applyPalette(paletteWith([{ paid: true, price: 1 }], { 32: { paid: false, price: 0 }, 31: { paid: true, price: 1 } }));
    expect(isPaidColor(31)).toBe(true);
    expect(isPaidColor(32)).toBe(false);
    expect(isPaidColor(64)).toBe(true);
  });

  it("colorPrice: 2000 for a built-in paid colour, 0 for a free one, the default for an unknown id", () => {
    expect(DEFAULT_COLOR_PRICE).toBe(2000);
    expect(colorPrice(32)).toBe(2000);
    expect(colorPrice(63)).toBe(2000);
    expect(colorPrice(1)).toBe(0);
    expect(colorPrice(64)).toBe(DEFAULT_COLOR_PRICE);
    expect(colorPrice(-1)).toBe(DEFAULT_COLOR_PRICE);
  });

  it("colorPrice follows the owner's prices", () => {
    applyPalette(paletteWith([{ paid: true, price: 750 }], { 33: { price: 1234 } }));
    expect(colorPrice(64)).toBe(750);
    expect(colorPrice(33)).toBe(1234);
    expect(colorPrice(32)).toBe(2000);
  });
});

describe("paletteDerived", () => {
  it("builds on the first read and rebuilds only after a change", () => {
    const build = vi.fn(() => PALETTE.length);
    const read = paletteDerived(build);
    expect(build).not.toHaveBeenCalled();
    expect(read()).toBe(64);
    expect(read()).toBe(64);
    expect(build).toHaveBeenCalledTimes(1);
    applyPalette(builtInColors());
    expect(read()).toBe(64);
    expect(build).toHaveBeenCalledTimes(1);
    applyPalette(paletteWith([{}]));
    expect(build).toHaveBeenCalledTimes(1);
    expect(read()).toBe(65);
    expect(read()).toBe(65);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("returns the same object until the palette changes", () => {
    const read = paletteDerived(() => ({ names: PALETTE.map((c) => c.name) }));
    const first = read();
    expect(read()).toBe(first);
    applyPalette(paletteWith([{ name: "Mint" }]));
    expect(read()).not.toBe(first);
    expect(read().names[64]).toBe("Mint");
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

  it("a free custom colour is a candidate without paid colours", () => {
    applyPalette(paletteWith([{ hex: "#AAAAAB" }]));
    expect(getClosestColor(opaque(170, 170, 171)).index).toBe(64);
  });

  it("a premium custom colour is a candidate only with paid colours", () => {
    applyPalette(paletteWith([{ hex: "#FFFFFE", paid: true, price: 5 }]));
    expect(getClosestColor(opaque(255, 255, 254)).name).toBe("White");
    expect(getClosestColor(opaque(255, 255, 254), true).index).toBe(64);
  });

  it("skips premium colours by flag, not by id: a built-in free colour made premium, a built-in paid one made free", () => {
    applyPalette(builtInColors({ 5: { paid: true, price: 300 }, 32: { paid: false, price: 0 } }));
    // White (5) is premium now: without paid colours the nearest free one is Light Yellow.
    expect(getClosestColor(opaque(255, 255, 255)).name).toBe("Light Yellow");
    expect(getClosestColor(opaque(255, 255, 255), true).name).toBe("White");
    // Medium Gray (32) is free now.
    expect(getClosestColor(opaque(170, 170, 170)).name).toBe("Medium Gray");
  });

  it("ignores alpha once it is above the threshold (distance is rgb only)", () => {
    const a = getClosestColor({ r: 40, g: 80, b: 158, a: 129 });
    const b = getClosestColor({ r: 40, g: 80, b: 158, a: 255 });
    expect(a).toBe(b);
    expect(a.name).toBe("Dark Blue");
  });
});
