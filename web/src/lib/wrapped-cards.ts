/**
 * The slides of the yearly wrap-up (pages/WrappedPage.tsx) and the lines of
 * its summary. A slide groups related numbers: a sentence to the player, one
 * big number or name, up to three smaller ones, and one fact worked out from
 * the player's own numbers (lib/wrapped-facts.ts).
 */
import type { WrappedYear } from "@/api/types";
import { BRAND_NAME } from "@/brand";
import type { TFunction } from "@/i18n";
import {
  averageDay,
  bestDayTimes,
  dayShare,
  daysTier,
  favouriteWeekday,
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
import type { WrappedSummary } from "@/lib/wrapped-image";
import { wrappedPalette } from "@/lib/wrapped-palettes";

export type SlideKey = "pixels" | "days" | "month" | "region" | "rank" | "community" | "world";

export interface SlideStat {
  label: string;
  value: string;
}

export interface WrappedSlide {
  key: SlideKey;
  /** A sentence to the player. */
  headline: string;
  /** The big number or name, as text. */
  hero: string;
  /** Set when the hero is a number that may count up. */
  number?: { value: number; prefix?: string };
  /** What the hero is. */
  caption: string;
  stats: SlideStat[];
  fact: string | null;
}

const n = (value: number) => value.toLocaleString();

function monthName(month: number): string {
  return new Date(Date.UTC(2024, month - 1, 1)).toLocaleDateString(undefined, { month: "long", timeZone: "UTC" });
}

function dayName(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(undefined, { month: "long", day: "numeric", timeZone: "UTC" });
}

/** 0 is Sunday. */
function weekdayName(weekday: number): string {
  return new Date(Date.UTC(2024, 0, 7 + weekday)).toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
}

function pixelsSlide(data: WrappedYear, t: TFunction): WrappedSlide {
  const average = averageDay(data.pixels, data.activeDays);
  const side = squareSide(data.pixels);
  return {
    key: "pixels",
    headline: t(`wrapped.pixels.headline.${pixelsTier(data.pixels)}`),
    hero: n(data.pixels),
    number: { value: data.pixels },
    caption: t("wrapped.pixels.caption", { count: data.pixels }),
    stats: average === null ? [] : [{ label: t("wrapped.stat.average"), value: t("wrapped.value.px", { amount: n(average) }) }],
    fact: side === null ? null : t("wrapped.pixels.fact", { side: n(side) }),
  };
}

function daysSlide(data: WrappedYear, t: TFunction): WrappedSlide {
  const stats: SlideStat[] = [];
  if (data.longestStreak > 1) stats.push({ label: t("wrapped.stat.streak"), value: t("wrapped.value.days", { count: data.longestStreak, amount: n(data.longestStreak) }) });
  // With one painted day the best day is the whole year: nothing new to say.
  if (data.bestDay && data.activeDays > 1) {
    stats.push({ label: t("wrapped.stat.bestDay"), value: t("wrapped.value.bestDay", { amount: n(data.bestDay.pixels), date: dayName(data.bestDay.date) }) });
  }
  const share = dayShare(data.activeDays, data.year);
  const times = bestDayTimes(data.bestDay?.pixels, data.pixels, data.activeDays);
  let fact: string | null = null;
  if (share?.kind === "oneIn") fact = t("wrapped.days.fact.oneIn", { n: share.n });
  else if (share?.kind === "percent") fact = t("wrapped.days.fact.percent", { percent: share.percent });
  else if (times !== null) fact = t("wrapped.days.fact.best", { times: n(times) });
  return {
    key: "days",
    headline: t(`wrapped.days.headline.${daysTier(data.activeDays, data.year)}`),
    hero: n(data.activeDays),
    number: { value: data.activeDays },
    caption: t("wrapped.days.caption", { count: data.activeDays }),
    stats,
    fact,
  };
}

function monthSlide(data: WrappedYear, t: TFunction): WrappedSlide | null {
  // One painted day: the month has nothing to add to the day.
  if (!data.busiestMonth || data.activeDays < 2) return null;
  const tier = monthTier(data.months);
  const stats: SlideStat[] = [];
  // One month only: its pixels are the year's, already told.
  if (tier !== "single") stats.push({ label: t("wrapped.stat.monthPixels"), value: t("wrapped.value.px", { amount: n(data.busiestMonth.pixels) }) });
  const weekday = favouriteWeekday(data.days ?? []);
  if (weekday !== null) stats.push({ label: t("wrapped.stat.weekday"), value: weekdayName(weekday) });
  const percent = monthShare(data.busiestMonth.pixels, data.months);
  return {
    key: "month",
    headline: t(`wrapped.month.headline.${tier}`),
    hero: monthName(data.busiestMonth.month),
    caption: t("wrapped.month.caption"),
    stats,
    fact: percent === null ? null : t("wrapped.month.fact", { percent }),
  };
}

function regionSlide(data: WrappedYear, t: TFunction): WrappedSlide | null {
  const region = data.topRegions[0];
  if (!region) return null;
  const percent = percentOf(region.pixels, data.pixels);
  const stats: SlideStat[] = [];
  if (percent !== null) stats.push({ label: t("wrapped.stat.regionPixels"), value: t("wrapped.value.px", { amount: n(region.pixels) }) });
  if (data.countries > 1) stats.push({ label: t("wrapped.stat.countries"), value: n(data.countries) });
  const next = data.topRegions.slice(1, 3).map((other) => other.name);
  if (next.length > 0) stats.push({ label: t("wrapped.stat.nextRegions"), value: next.join(", ") });
  return {
    key: "region",
    headline: t(`wrapped.region.headline.${regionTier(data.countries)}`),
    hero: region.name,
    caption: t("wrapped.region.caption"),
    stats,
    fact: percent === null ? null : t("wrapped.region.fact", { percent }),
  };
}

function rankSlide(data: WrappedYear, t: TFunction): WrappedSlide | null {
  if (!data.rank) return null;
  const total = data.rankedPlayers ?? null;
  const place = standing(data.rank, total);
  let fact: string | null = null;
  if (place?.kind === "top") fact = t("wrapped.rank.fact.top", { percent: place.percent });
  else if (place?.kind === "ahead") fact = t("wrapped.rank.fact.ahead", { count: place.players, amount: n(place.players) });
  return {
    key: "rank",
    headline: t(`wrapped.rank.headline.${rankTier(data.rank, total)}`),
    hero: `#${n(data.rank)}`,
    number: { value: data.rank, prefix: "#" },
    caption: t("wrapped.rank.caption"),
    stats: total !== null && total > 1 ? [{ label: t("wrapped.stat.players"), value: n(total) }] : [],
    fact,
  };
}

function communitySlide(data: WrappedYear, t: TFunction): WrappedSlide | null {
  const earned = data.events.droplets + data.streakDroplets;
  const parts = [
    { kind: "friends" as const, value: data.friendsMade },
    { kind: "events" as const, value: data.events.joined },
    { kind: "donated" as const, value: data.donated },
    { kind: "earned" as const, value: earned },
  ].filter((part) => part.value > 0);
  const hero = parts[0];
  if (!hero) return null;
  // The droplets earned are the fact of the slide unless they are its big number.
  const stats: SlideStat[] = [];
  for (const part of parts.slice(1)) {
    if (part.kind === "events") stats.push({ label: t("wrapped.stat.events"), value: n(part.value) });
    if (part.kind === "donated") stats.push({ label: t("wrapped.stat.donated"), value: n(part.value) });
  }
  if (data.alliance) stats.push({ label: t("wrapped.stat.alliance"), value: data.alliance.name });
  let fact: string | null = null;
  if (hero.kind !== "earned" && earned > 0) {
    const source = data.events.droplets > 0 && data.streakDroplets > 0 ? "both" : data.events.droplets > 0 ? "events" : "streaks";
    fact = t(`wrapped.community.fact.${source}`, { count: earned, amount: n(earned) });
  }
  return {
    key: "community",
    headline: t(`wrapped.community.headline.${hero.kind}`),
    hero: n(hero.value),
    number: { value: hero.value },
    caption: t(`wrapped.community.caption.${hero.kind}`, { count: hero.value }),
    stats,
    fact,
  };
}

/** The whole canvas's year: the same records for every player, with one line on where they fit. */
function worldSlide(data: WrappedYear, t: TFunction): WrappedSlide | null {
  const world = data.world;
  if (!world || world.pixels <= 0) return null;
  const stats: SlideStat[] = [];
  if (world.busiestDay) stats.push({ label: t("wrapped.world.busiestDay"), value: t("wrapped.value.bestDay", { amount: n(world.busiestDay.pixels), date: dayName(world.busiestDay.date) }) });
  if (world.crowdedDay && world.crowdedDay.players > 1) {
    stats.push({ label: t("wrapped.world.crowdedDay"), value: t("wrapped.world.players", { amount: n(world.crowdedDay.players), date: dayName(world.crowdedDay.date) }) });
  }
  if (world.topPainter) stats.push({ label: t("wrapped.world.topPainter"), value: world.topPainter.name });
  if (world.biggestEvent) stats.push({ label: t("wrapped.world.biggestEvent"), value: world.biggestEvent.title });
  let fact: string | null = null;
  if (data.onBusiestDay) fact = t("wrapped.world.fact.busiest");
  else {
    const percent = percentOf(data.pixels, world.pixels);
    if (percent !== null && data.pixels > 0) fact = t("wrapped.world.fact.share", { percent });
  }
  return {
    key: "world",
    headline: t("wrapped.world.headline", { count: world.painters, amount: n(world.painters) }),
    hero: n(world.pixels),
    number: { value: world.pixels },
    caption: t("wrapped.world.caption"),
    // The slide is tall enough for three records.
    stats: stats.slice(0, 3),
    fact,
  };
}

/** The slides of a year between the intro and the summary; a group without data gets no slide. */
export function wrappedSlides(data: WrappedYear, t: TFunction): WrappedSlide[] {
  return [pixelsSlide(data, t), daysSlide(data, t), monthSlide(data, t), regionSlide(data, t), rankSlide(data, t), communitySlide(data, t), worldSlide(data, t)].filter(
    (slide): slide is WrappedSlide => slide !== null,
  );
}

/** What the saved picture says: the same numbers as the summary slide, seven at most. */
export function wrappedSummary(data: WrappedYear, t: TFunction): WrappedSummary {
  const lines: WrappedSummary["lines"] = [
    { label: t("wrapped.summary.pixels"), value: n(data.pixels) },
    { label: t("wrapped.summary.days"), value: n(data.activeDays) },
  ];
  if (data.longestStreak > 1) lines.push({ label: t("wrapped.summary.streak"), value: n(data.longestStreak) });
  if (data.bestDay && data.activeDays > 1) lines.push({ label: t("wrapped.summary.bestDay"), value: n(data.bestDay.pixels) });
  if (data.busiestMonth) lines.push({ label: t("wrapped.summary.month"), value: monthName(data.busiestMonth.month) });
  const region = data.topRegions[0];
  if (region) lines.push({ label: t("wrapped.summary.region"), value: region.name });
  if (data.rank) lines.push({ label: t("wrapped.summary.rank"), value: `#${n(data.rank)}` });
  if (data.countries > 1) lines.push({ label: t("wrapped.summary.countries"), value: n(data.countries) });
  if (data.friendsMade > 0) lines.push({ label: t("wrapped.summary.friends"), value: n(data.friendsMade) });
  if (data.events.joined > 0) lines.push({ label: t("wrapped.summary.events"), value: n(data.events.joined) });
  const days = data.days ?? [];
  return {
    title: t("wrapped.summary.title", { year: data.year }),
    subtitle: data.name,
    lines: lines.slice(0, 7),
    calendar: days.length > 1 ? weekGrid(days, data.year) : null,
    footer: BRAND_NAME,
    theme: wrappedPalette(data.year).cover,
  };
}
