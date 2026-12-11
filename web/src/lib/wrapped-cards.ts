/** The cards of the yearly wrap-up (pages/WrappedPage.tsx) and the lines of its summary. */
import type { WrappedYear } from "@/api/types";
import { BRAND_NAME } from "@/brand";
import type { TFunction } from "@/i18n";
import type { WrappedSummary } from "@/lib/wrapped-image";

export interface StatCard {
  key: string;
  value: string;
  caption: string;
}

function monthName(month: number): string {
  return new Date(Date.UTC(2024, month - 1, 1)).toLocaleDateString(undefined, { month: "long", timeZone: "UTC" });
}

function dayName(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(undefined, { month: "long", day: "numeric", timeZone: "UTC" });
}

/** The cards of a year; a number that is zero or unknown gets no card. */
export function wrappedCards(data: WrappedYear, t: TFunction): StatCard[] {
  const n = (value: number) => value.toLocaleString();
  const cards: StatCard[] = [
    { key: "pixels", value: n(data.pixels), caption: t("wrapped.card.pixels", { count: data.pixels }) },
    { key: "days", value: n(data.activeDays), caption: t("wrapped.card.days", { count: data.activeDays }) },
  ];
  if (data.bestDay) {
    cards.push({ key: "bestDay", value: n(data.bestDay.pixels), caption: t("wrapped.card.bestDay", { count: data.bestDay.pixels, date: dayName(data.bestDay.date) }) });
  }
  if (data.longestStreak > 1) cards.push({ key: "streak", value: n(data.longestStreak), caption: t("wrapped.card.streak") });
  if (data.busiestMonth) {
    cards.push({ key: "month", value: monthName(data.busiestMonth.month), caption: t("wrapped.card.month", { count: n(data.busiestMonth.pixels) }) });
  }
  const region = data.topRegions[0];
  if (region) cards.push({ key: "region", value: region.name, caption: t("wrapped.card.region", { count: n(region.pixels) }) });
  if (data.countries > 0) cards.push({ key: "countries", value: n(data.countries), caption: t("wrapped.card.countries", { count: data.countries }) });
  if (data.rank) cards.push({ key: "rank", value: `#${n(data.rank)}`, caption: t("wrapped.card.rank") });
  if (data.events.joined > 0) cards.push({ key: "events", value: n(data.events.joined), caption: t("wrapped.card.events", { count: data.events.joined }) });
  if (data.friendsMade > 0) cards.push({ key: "friends", value: n(data.friendsMade), caption: t("wrapped.card.friends", { count: data.friendsMade }) });
  if (data.donated > 0) cards.push({ key: "donated", value: n(data.donated), caption: t("wrapped.card.donated", { count: data.donated }) });
  return cards;
}

/** What the saved picture says: the same numbers as the summary card. */
export function wrappedSummary(data: WrappedYear, t: TFunction): WrappedSummary {
  return {
    title: t("wrapped.summary.title", { year: data.year }),
    subtitle: data.name,
    lines: wrappedCards(data, t)
      .slice(0, 7)
      .map((card) => ({ label: t(`wrapped.summary.${card.key}` as "wrapped.summary.pixels"), value: card.value })),
    footer: BRAND_NAME,
  };
}
