/**
 * The small facts of the yearly wrap-up, worked out from the player's own
 * numbers. Every function answers null when its data is missing or the
 * result would be silly (zero, one, the whole), and the slide then leaves
 * the line out.
 */

export interface DayCount {
  /** A UTC day, "2026-06-14". */
  date: string;
  pixels: number;
}

export function daysIn(year: number): number {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
}

/** A share as a whole percent from 1 to 99; null for nothing, for everything and for less than half a percent. */
export function percentOf(part: number, whole: number): number | null {
  if (!(part > 0) || !(whole > 0) || part >= whole) return null;
  const percent = Math.min(99, Math.round((part / whole) * 100));
  return percent >= 1 ? percent : null;
}

/** The side of the square the pixels would fill, from 2 up. */
export function squareSide(pixels: number): number | null {
  const side = Math.floor(Math.sqrt(Math.max(0, pixels)));
  return side >= 2 ? side : null;
}

/** Pixels on an average painted day; needs two days to be an average. */
export function averageDay(pixels: number, activeDays: number): number | null {
  if (activeDays < 2 || pixels <= 0) return null;
  return Math.max(1, Math.round(pixels / activeDays));
}

export type DayShare = { kind: "oneIn"; n: number } | { kind: "percent"; percent: number };

/**
 * The painted days as a share of the year: "1 day in 3" up to half the year,
 * a percent above it. Null for a single day, for every day of the year and
 * for a share so small the line would read as a put-down.
 */
export function dayShare(activeDays: number, year: number): DayShare | null {
  const total = daysIn(year);
  if (activeDays < 2 || activeDays >= total) return null;
  if (activeDays * 2 > total) {
    const percent = percentOf(activeDays, total);
    return percent === null ? null : { kind: "percent", percent };
  }
  const n = Math.round(total / activeDays);
  return n >= 2 && n <= 12 ? { kind: "oneIn", n } : null;
}

/** How many times the average painted day the best day was: whole, from 2 up, with three days or more. */
export function bestDayTimes(bestPixels: number | null | undefined, pixels: number, activeDays: number): number | null {
  if (!bestPixels || activeDays < 3 || pixels <= 0) return null;
  const times = Math.round(bestPixels / (pixels / activeDays));
  return times >= 2 ? times : null;
}

/** The busiest month's share of the year, when more than one month was painted in. */
export function monthShare(monthPixels: number, months: readonly number[]): number | null {
  if (months.filter((pixels) => pixels > 0).length < 2) return null;
  return percentOf(monthPixels, months.reduce((a, b) => a + b, 0));
}

/**
 * The weekday (0 Sunday to 6 Saturday, UTC) with the most pixels. Null with
 * under a week of painted days or when two weekdays share the top.
 */
export function favouriteWeekday(days: readonly DayCount[]): number | null {
  if (days.length < 7) return null;
  const totals = Array.from({ length: 7 }, () => 0);
  for (const day of days) {
    const weekday = new Date(`${day.date}T00:00:00Z`).getUTCDay();
    if (!Number.isNaN(weekday)) totals[weekday]! += day.pixels;
  }
  const top = Math.max(...totals);
  if (top <= 0 || totals.filter((pixels) => pixels === top).length !== 1) return null;
  return totals.indexOf(top);
}

export type Standing = { kind: "top"; percent: number } | { kind: "ahead"; players: number };

/**
 * Where a rank stands among all ranked players: "top 4%" in the upper half
 * of a ranking of twenty or more, else how many players are behind. Null for
 * first place (the slide says that already), without a total, or with nobody behind.
 */
export function standing(rank: number | null, total: number | null | undefined): Standing | null {
  if (!rank || !total || rank <= 1 || rank > total) return null;
  const percent = Math.max(1, Math.ceil((rank / total) * 100));
  if (total >= 20 && percent <= 50) return { kind: "top", percent };
  const players = total - rank;
  return players >= 1 ? { kind: "ahead", players } : null;
}

/** 0 for a day without a pixel, 1 to 4 by how the day compares with the best one. */
export function heatLevel(pixels: number, max: number): number {
  if (!(pixels > 0) || !(max > 0)) return 0;
  return Math.min(4, 1 + Math.floor(3 * Math.sqrt(Math.min(1, pixels / max))));
}

function dayLevels(days: readonly DayCount[], year: number): Map<string, number> {
  const own = days.filter((day) => day.date.startsWith(`${year}-`));
  const max = Math.max(0, ...own.map((day) => day.pixels));
  return new Map(own.map((day) => [day.date, heatLevel(day.pixels, max)]));
}

/**
 * The year as twelve rows of 31 cells, January first: the level of each day
 * (0 to 4), and -1 where the month has no such day.
 */
export function monthGrid(days: readonly DayCount[], year: number): number[][] {
  const levels = dayLevels(days, year);
  return Array.from({ length: 12 }, (_, month) => {
    const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const prefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
    return Array.from({ length: 31 }, (_, day) => (day < length ? (levels.get(prefix + String(day + 1).padStart(2, "0")) ?? 0) : -1));
  });
}

/**
 * The year as weeks, like a contribution calendar: one column per week (53
 * or 54), seven rows from Sunday, -1 outside the year.
 */
export function weekGrid(days: readonly DayCount[], year: number): number[][] {
  const levels = dayLevels(days, year);
  const offset = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  const total = daysIn(year);
  const columns = Math.ceil((offset + total) / 7);
  return Array.from({ length: columns }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => {
      const index = week * 7 + weekday - offset;
      if (index < 0 || index >= total) return -1;
      return levels.get(new Date(Date.UTC(year, 0, 1 + index)).toISOString().slice(0, 10)) ?? 0;
    }),
  );
}

/* ---- Which wording a number gets: a small year is not mocked, a huge one feels earned. ---- */

export function pixelsTier(pixels: number): "small" | "medium" | "large" | "huge" {
  return pixels < 100 ? "small" : pixels < 10_000 ? "medium" : pixels < 1_000_000 ? "large" : "huge";
}

export function daysTier(activeDays: number, year: number): "few" | "some" | "many" | "most" | "all" {
  if (activeDays >= daysIn(year)) return "all";
  return activeDays >= 300 ? "most" : activeDays >= 100 ? "many" : activeDays >= 20 ? "some" : "few";
}

export function monthTier(months: readonly number[]): "single" | "peak" | "steady" {
  const active = months.filter((pixels) => pixels > 0).length;
  return active <= 1 ? "single" : active >= 6 ? "steady" : "peak";
}

export function regionTier(countries: number): "home" | "few" | "many" {
  return countries <= 1 ? "home" : countries < 5 ? "few" : "many";
}

export function rankTier(rank: number, total: number | null | undefined): "first" | "top" | "high" | "rest" {
  if (rank <= 1) return "first";
  // A top ten place in a ranking of a dozen is not "the very best".
  if (rank <= 10 && (!total || rank / total <= 0.25)) return "top";
  return total && total >= 20 && rank / total <= 0.1 ? "high" : "rest";
}
