/** The recap's colours per year (lib/wrapped-palettes.ts): which year gets which, and that every pair is readable. */
import { describe, expect, it } from "vitest";
import { translate as t } from "@/i18n";
import { wrappedSummary } from "@/lib/wrapped-cards";
import { WRAPPED_PALETTE_FIRST_YEAR, WRAPPED_PALETTES, wrappedPalette, wrappedSlideTheme, type WrappedTheme } from "@/lib/wrapped-palettes";
import { makeWrapped } from "../components/helpers/social";

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((value) => {
    const part = value / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const over = (top: Rgb, under: Rgb, alpha: number): Rgb => top.map((value, i) => Math.round(value * alpha + under[i]! * (1 - alpha))) as Rgb;

const themes = (): [string, WrappedTheme][] =>
  WRAPPED_PALETTES.flatMap((palette) => [
    [`${palette.name} cover`, palette.cover] as [string, WrappedTheme],
    ...palette.slides.map((theme, i) => [`${palette.name} slide ${i + 1}`, theme] as [string, WrappedTheme]),
  ]);

describe("wrapped palettes", () => {
  it("gives a year the same palette every time, the next year another, and starts over after the last", () => {
    const count = WRAPPED_PALETTES.length;
    expect(count).toBeGreaterThanOrEqual(3);
    expect(wrappedPalette(WRAPPED_PALETTE_FIRST_YEAR)).toBe(WRAPPED_PALETTES[0]);
    expect([2025, 2026, 2027].map((year) => wrappedPalette(year).name)).toEqual(["neon", "forest", "ember"]);
    for (let year = 2025; year < 2025 + count * 3; year++) {
      expect(wrappedPalette(year)).toBe(wrappedPalette(year));
      expect(wrappedPalette(year)).not.toBe(wrappedPalette(year + 1));
      expect(wrappedPalette(year).cover.bg).not.toBe(wrappedPalette(year + 1).cover.bg);
      expect(wrappedPalette(year + count)).toBe(wrappedPalette(year));
    }
    // Before the first year and without a real number: still a palette.
    expect(wrappedPalette(2024)).toBe(WRAPPED_PALETTES[count - 1]);
    expect(wrappedPalette(Number.NaN)).toBe(WRAPPED_PALETTES[0]);
  });

  it("has names, covers and backgrounds that are all different", () => {
    expect(new Set(WRAPPED_PALETTES.map((palette) => palette.name)).size).toBe(WRAPPED_PALETTES.length);
    expect(new Set(WRAPPED_PALETTES.map((palette) => palette.cover.bg)).size).toBe(WRAPPED_PALETTES.length);
    for (const palette of WRAPPED_PALETTES) {
      expect(palette.slides).toHaveLength(6);
      expect(new Set([palette.cover.bg, ...palette.slides.map((theme) => theme.bg)]).size).toBe(7);
    }
  });

  it("gives the first and the last slide the cover and the others the slide themes in order", () => {
    const palette = wrappedPalette(2026);
    expect(wrappedSlideTheme(palette, 0, 8)).toBe(palette.cover);
    expect(wrappedSlideTheme(palette, 7, 8)).toBe(palette.cover);
    expect([1, 2, 3, 4, 5, 6].map((index) => wrappedSlideTheme(palette, index, 8))).toEqual(palette.slides);
    // The shortest story: intro, two slides, summary.
    expect(wrappedSlideTheme(palette, 2, 4)).toBe(palette.slides[1]);
    expect(wrappedSlideTheme(palette, 3, 4)).toBe(palette.cover);
  });

  it("the saved picture takes the cover of its year", () => {
    expect(wrappedSummary(makeWrapped({ year: 2025 }), t).theme).toBe(WRAPPED_PALETTES[0]!.cover);
    expect(wrappedSummary(makeWrapped({ year: 2026 }), t).theme).toBe(WRAPPED_PALETTES[1]!.cover);
  });

  it.each(themes())("%s is readable", (_name, theme) => {
    for (const colour of Object.values(theme)) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
    const [bg, ink, a1, a2] = [theme.bg, theme.ink, theme.a1, theme.a2].map(rgb) as [Rgb, Rgb, Rgb, Rgb];
    // Text, and the dimmest text a slide has (70% ink).
    expect(contrast(ink, bg)).toBeGreaterThanOrEqual(7);
    expect(contrast(over(ink, bg, 0.7), bg)).toBeGreaterThanOrEqual(4.5);
    // The big number and the title.
    expect(contrast(a2, bg)).toBeGreaterThanOrEqual(4.5);
    // Charts and emblems.
    expect(contrast(a1, bg)).toBeGreaterThanOrEqual(3);
  });

  it.each(WRAPPED_PALETTES.map((palette) => [palette.name, palette.cover] as [string, WrappedTheme]))("the %s cover is readable on the summary tiles", (_name, theme) => {
    const [bg, ink, a2] = [theme.bg, theme.ink, theme.a2].map(rgb) as [Rgb, Rgb, Rgb];
    const tile = over(ink, bg, 0.12);
    expect(contrast(a2, tile)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over(ink, tile, 0.75), tile)).toBeGreaterThanOrEqual(4.5);
  });
});
