/** Words the event pages, the poll dialog and the admin page share. */
import type { PastEventResult } from "@/api/types";
import type { useT } from "@/i18n";

type T = ReturnType<typeof useT>;

/** Hill points grow by the second: 12.3K and 4.5M read better than every digit. */
const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export function compactPoints(points: number): string {
  return COMPACT.format(Math.max(0, points));
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const eventDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
/** In the reader's own time zone. */
export const eventTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** One line for what the event came to; "" for a classic event. */
export function resultLine(t: T, result: PastEventResult): string {
  if (!result) return "";
  if (result.kind === "mosaic") return t("events.result.mosaic", { percent: result.percent });
  if (result.kind === "stops") return t("events.result.stops", { done: result.done, stops: result.stops });
  if (result.kind === "treasure") return t("events.result.treasure", { found: result.found, spots: result.spots });
  if (result.kind === "blind") return t("events.result.blind", { painters: result.painters.toLocaleString(), pixels: result.pixels.toLocaleString() });
  if (result.kind === "hill") return result.leader ? t("events.result.hill", { name: result.leader }) : t("events.result.hill.none");
  const winners = result.teams.filter((team) => team.winner).map((team) => team.name);
  if (winners.length === 0) return t("events.result.clash.none");
  return t(winners.length === 1 ? "events.result.clash" : "events.result.clash.tie", { names: winners.join(", ") });
}

/** "2 days left", in the largest unit that fits. */
export function timeLeftText(t: T, closesAt: string, now: number): string {
  const left = new Date(closesAt).getTime() - now;
  if (left >= DAY) {
    const n = Math.floor(left / DAY);
    return t("poll.left.days", { count: n, n });
  }
  if (left >= HOUR) {
    const n = Math.floor(left / HOUR);
    return t("poll.left.hours", { count: n, n });
  }
  const n = Math.max(1, Math.ceil(left / MINUTE));
  return t("poll.left.minutes", { count: n, n });
}
