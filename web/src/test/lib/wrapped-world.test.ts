import { describe, expect, it } from "vitest";
import { translate as t } from "@/i18n";
import { wrappedSlides } from "@/lib/wrapped-cards";
import type { WrappedYear } from "@/api/types";

function year(extra: Partial<WrappedYear>): WrappedYear {
  return {
    year: 2026,
    name: "Ann",
    pixels: 5_000,
    activeDays: 3,
    days: [],
    bestDay: null,
    longestStreak: 1,
    busiestMonth: null,
    months: Array.from({ length: 12 }, () => 0),
    topRegions: [],
    topCountries: [],
    countries: 0,
    rank: null,
    rankedPlayers: null,
    events: { joined: 0, droplets: 0 },
    alliance: null,
    donated: 0,
    streakDroplets: 0,
    friendsMade: 0,
    ...extra,
  };
}

const world = {
  pixels: 100_000,
  painters: 42,
  busiestDay: { date: "2026-06-14", pixels: 9_000 },
  crowdedDay: { date: "2026-07-04", players: 30 },
  topPainter: { name: "Bo", pixels: 20_000 },
  biggestEvent: { title: "Summer mosaic", players: 25 },
};

describe("the recap's whole-canvas slide", () => {
  it("shows the year's records and the player's share", () => {
    const slide = wrappedSlides(year({ world }), t).find((s) => s.key === "world")!;
    expect(slide.headline).toBe("You shared the canvas with 42 painters this year");
    expect(slide.hero).toBe("100,000");
    expect(slide.stats.map((stat) => stat.label)).toEqual(["Busiest day", "Most painters in a day", "Top painter"]);
    expect(slide.stats[2]!.value).toBe("Bo");
    expect(slide.fact).toBe("5% of the year's pixels were yours");
  });

  it("says when the player painted on the busiest day", () => {
    const slide = wrappedSlides(year({ world, onBusiestDay: true }), t).find((s) => s.key === "world")!;
    expect(slide.fact).toBe("You were there on the busiest day of the year");
  });

  it("has no slide without records", () => {
    expect(wrappedSlides(year({}), t).some((s) => s.key === "world")).toBe(false);
  });
});
