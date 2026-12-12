/** The styles of the recap story (components/wrapped/styles.ts): which year gets which, and that each one shows every slide. */
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { WrappedYear } from "@/api";
import { WrappedStory } from "@/components/wrapped/WrappedStory";
import { WRAPPED_STYLES, wrappedStyle } from "@/components/wrapped/styles";
import { translate as t } from "@/i18n";
import { wrappedSlides, wrappedSummary } from "@/lib/wrapped-cards";
import { WRAPPED_PALETTES } from "@/lib/wrapped-palettes";
import { makeWrapped } from "./helpers/social";

vi.mock("@/lib/wrapped-picture", () => ({ regionPicture: vi.fn(() => Promise.resolve(null)) }));

const LONG = "Maximilian-Alexander von Hohenzollern-Sigmaringen ".repeat(3).trim();

const DATA: Record<string, (year: number) => WrappedYear> = {
  usual: (year) => makeWrapped({ year }),
  "worst case": (year) =>
    makeWrapped({
      year,
      name: LONG,
      pixels: 987_654_321_012,
      activeDays: 366,
      longestStreak: 366,
      bestDay: { date: `${year}-12-31`, pixels: 123_456_789 },
      months: Array.from({ length: 12 }, () => 99_999_999),
      topRegions: [
        { cityId: 1, name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch", countryCode: "GB", latitude: 53.2, longitude: -4.2, pixels: 900_000_000 },
        { cityId: 2, name: "北京市朝阳区", countryCode: "CN", latitude: 39.9, longitude: 116.4, pixels: 5 },
        { cityId: 3, name: LONG, countryCode: null as never, latitude: 0, longitude: 0, pixels: 1 },
      ],
      countries: 249,
      rank: 1_234_567,
      rankedPlayers: 9_876_543,
      events: { joined: 12_345, droplets: 999_999_999 },
      alliance: { id: 1, name: LONG },
      donated: 123_456_789,
      streakDroplets: 987_654,
      friendsMade: 54_321,
    }),
  "one pixel": (year) =>
    makeWrapped({
      year,
      name: "B",
      pixels: 1,
      activeDays: 1,
      days: [{ date: `${year}-07-01`, pixels: 1 }],
      bestDay: { date: `${year}-07-01`, pixels: 1 },
      longestStreak: 1,
      busiestMonth: { month: 7, pixels: 1 },
      months: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
      topRegions: [],
      topCountries: [],
      countries: 0,
      rank: null,
      rankedPlayers: null,
      events: { joined: 0, droplets: 0 },
      streakDroplets: 0,
      friendsMade: 0,
    }),
};

describe("wrapped styles", () => {
  it("a year next to another has another style, and the first three years are all different", () => {
    const names = Object.keys(WRAPPED_STYLES);
    expect(names.length).toBeGreaterThanOrEqual(3);
    for (const palette of WRAPPED_PALETTES) expect(names).toContain(palette.style);
    for (const [name, style] of Object.entries(WRAPPED_STYLES)) expect(style.name).toBe(name);
    expect(new Set([2025, 2026, 2027].map((year) => wrappedStyle(year).name)).size).toBe(3);
    for (let year = 2025; year < 2025 + WRAPPED_PALETTES.length * 2; year++) {
      expect(wrappedStyle(year)).toBe(wrappedStyle(year));
      expect(wrappedStyle(year)).not.toBe(wrappedStyle(year + 1));
      expect(wrappedStyle(year + WRAPPED_PALETTES.length)).toBe(wrappedStyle(year));
    }
  });

  it("the styles differ in backdrop, progress bar, corners, big number and emblem order", () => {
    const styles = Object.values(WRAPPED_STYLES);
    for (const pick of [
      (style: (typeof styles)[number]) => style.backdrop,
      (style: (typeof styles)[number]) => style.progress.segment,
      (style: (typeof styles)[number]) => style.stage,
      (style: (typeof styles)[number]) => style.hero,
      (style: (typeof styles)[number]) => style.bullet,
      (style: (typeof styles)[number]) => [style.emblemDelay(0, 0), style.emblemDelay(7, 0), style.emblemDelay(3, 7)].join(),
    ]) {
      expect(new Set(styles.map(pick)).size).toBe(styles.length);
    }
    // Nothing waits long: an emblem is whole within a second.
    for (const style of styles) for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) expect(style.emblemDelay(x, y)).toBeLessThanOrEqual(1000);
  });

  describe.each([2025, 2026, 2027])("the style of %i", (year) => {
    it.each(Object.keys(DATA))("shows every slide with %s data", (kind) => {
      const data = DATA[kind]!(year);
      const slides = wrappedSlides(data, t);
      const summary = wrappedSummary(data, t);
      const total = slides.length + 2;
      const backdrops = new Set<string>();
      for (let index = 0; index < total; index++) {
        const view = render(<WrappedStory data={data} slides={slides} summary={summary} index={index} onIndex={() => {}} saving={false} onSave={() => {}} />);
        const stage = view.container.querySelector<HTMLElement>("[data-wr-style]")!;
        expect(stage.dataset.wrStyle).toBe(wrappedStyle(year).name);
        expect(stage.style.background).not.toBe("");
        const slide = stage.querySelector('[aria-roledescription="slide"]')!;
        expect(slide.textContent!.trim().length).toBeGreaterThan(0);
        expect(stage.querySelectorAll("[aria-hidden] > .overflow-hidden, .overflow-hidden").length).toBeGreaterThan(0);
        backdrops.add(stage.firstElementChild!.innerHTML.length > 0 ? "drawn" : "empty");
        if (index === 0) expect(slide.textContent).toContain(String(year));
        else if (index === total - 1) expect(slide.textContent).toContain(`Recap ${year}`);
        else expect(slide.textContent).toContain(slides[index - 1]!.headline);
        view.unmount();
      }
      expect([...backdrops]).toEqual(["drawn"]);
    });
  });
});
