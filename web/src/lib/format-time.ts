/**
 * Date and time text for the player. Audit U-7 replaced date-fns with the
 * built-in Intl API. The locale is US English, like the dictionary in
 * src/i18n/en.ts and like date-fns's default; the time zone is the
 * browser's.
 */
const LOCALE = "en-US";

const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium", timeStyle: "medium" });
const relativeFormat = new Intl.RelativeTimeFormat(LOCALE, { numeric: "always" });
/** Only for 0 seconds, which it writes as "now". */
const nowFormat = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

/** "Sep 26, 2026, 3:04:05 PM": the same text as date-fns `format(date, "PPpp")`. */
export function formatDateTime(date: Date): string {
  // Some ICU versions put a narrow no-break space (U+202F) before AM/PM.
  return dateTimeFormat.format(date).replace(/\u202f/g, " ");
}

const MINUTE_MS = 60_000;
const MINUTES_IN_HOUR = 60;
const MINUTES_IN_DAY = 1_440;
const MINUTES_IN_ALMOST_TWO_DAYS = 2_520;
/** 30 days, as date-fns counts a month below one year. */
const MINUTES_IN_MONTH = 43_200;
/** 365.25 days. */
const MINUTES_IN_YEAR = 525_960;

/**
 * "5 minutes ago", "in 2 hours", "3 days ago". The unit steps and the
 * rounding are those of date-fns `formatDistanceToNow(date, { addSuffix: true })`.
 * Intl has no words for date-fns's "about", "over", "almost" and "less than":
 * under 30 seconds (in the past or the future) the text is "now".
 */
export function formatRelativeTime(date: Date, now: number = Date.now()): string {
  const deltaMs = date.getTime() - now;
  if (Number.isNaN(deltaMs)) throw new RangeError("Invalid time value");
  const sign = deltaMs < 0 ? -1 : 1;
  const minutes = Math.round(Math.abs(deltaMs) / MINUTE_MS);

  if (minutes === 0) return nowFormat.format(0, "second");
  if (minutes < 45) return relativeFormat.format(sign * minutes, "minute");
  if (minutes < MINUTES_IN_DAY) return relativeFormat.format(sign * Math.round(minutes / MINUTES_IN_HOUR), "hour");
  if (minutes < MINUTES_IN_ALMOST_TWO_DAYS) return relativeFormat.format(sign, "day");
  if (minutes < MINUTES_IN_MONTH) return relativeFormat.format(sign * Math.round(minutes / MINUTES_IN_DAY), "day");
  if (minutes < MINUTES_IN_YEAR) return relativeFormat.format(sign * Math.round(minutes / MINUTES_IN_MONTH), "month");
  // Whole average months; 9 or more months into a year round up to the next
  // year (date-fns: "almost N years").
  const months = Math.floor(minutes / (MINUTES_IN_YEAR / 12));
  const years = Math.floor(months / 12) + (months % 12 >= 9 ? 1 : 0);
  return relativeFormat.format(sign * years, "year");
}
