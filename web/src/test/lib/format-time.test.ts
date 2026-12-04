import { describe, expect, it, vi } from "vitest";
import { formatDateTime, formatRelativeTime } from "@/lib/format-time";

describe("formatDateTime (audit U-7)", () => {
  // Local-time dates: the text is in the browser's time zone.
  it.each([
    [new Date(2026, 8, 26, 15, 4, 5), "Sep 26, 2026, 3:04:05 PM"],
    [new Date(2027, 0, 1, 0, 0, 0), "Jan 1, 2027, 12:00:00 AM"],
    [new Date(2026, 11, 31, 12, 30, 59), "Dec 31, 2026, 12:30:59 PM"],
  ])("formats %s as %j (the text of date-fns format 'PPpp')", (date, text) => {
    expect(formatDateTime(date)).toBe(text);
  });

  it("writes a plain space before AM/PM when ICU gives a narrow no-break space", () => {
    // `format` is a getter on the prototype that returns a bound function.
    const prototype = Intl.DateTimeFormat.prototype as unknown as { format: unknown };
    const getter = vi.spyOn(prototype, "format", "get").mockReturnValue(() => "Sep 26, 2026, 3:04:05\u202fPM");
    expect(formatDateTime(new Date(2026, 8, 26, 15, 4, 5))).toBe("Sep 26, 2026, 3:04:05 PM");
    expect(getter).toHaveBeenCalled();
  });

  it("throws on an invalid date, like date-fns", () => {
    expect(() => formatDateTime(new Date("not a date"))).toThrow(RangeError);
  });
});

describe("formatRelativeTime (audit U-7)", () => {
  const NOW = Date.UTC(2026, 8, 26, 12, 0, 0);
  const SECOND = 1_000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const at = (offsetMs: number) => new Date(NOW + offsetMs);

  // The steps of date-fns formatDistanceToNow(…, { addSuffix: true }); the
  // comment gives the old text where it differs.
  it.each([
    [0, "now"], // less than a minute ago
    [-29 * SECOND, "now"], // less than a minute ago
    [29 * SECOND, "now"], // in less than a minute
    [-30 * SECOND, "1 minute ago"],
    [-89 * SECOND, "1 minute ago"],
    [-90 * SECOND, "2 minutes ago"],
    [-44 * MINUTE, "44 minutes ago"],
    [-45 * MINUTE, "1 hour ago"], // about 1 hour ago
    [-89 * MINUTE, "1 hour ago"], // about 1 hour ago
    [-90 * MINUTE, "2 hours ago"], // about 2 hours ago
    [-(DAY - MINUTE), "24 hours ago"], // about 24 hours ago
    [-DAY, "1 day ago"],
    [-(42 * HOUR - MINUTE), "1 day ago"],
    [-42 * HOUR, "2 days ago"],
    [-29 * DAY, "29 days ago"],
    [-30 * DAY, "1 month ago"], // about 1 month ago
    [-45 * DAY, "2 months ago"], // about 2 months ago
    [-200 * DAY, "7 months ago"],
    [-364 * DAY, "12 months ago"],
    [-366 * DAY, "1 year ago"], // about 1 year ago
    [-(365 + 150) * DAY, "1 year ago"], // over 1 year ago
    [-(365 + 290) * DAY, "2 years ago"], // almost 2 years ago
    [-(3 * 365 + 30) * DAY, "3 years ago"], // about 3 years ago
    [5 * MINUTE, "in 5 minutes"],
    [3 * HOUR, "in 3 hours"],
    [2 * DAY, "in 2 days"],
    [60 * DAY, "in 2 months"],
    [400 * DAY, "in 1 year"], // in about 1 year
  ])("writes an offset of %i ms as %j", (offsetMs, text) => {
    expect(formatRelativeTime(at(offsetMs), NOW)).toBe(text);
  });

  it("measures from the current time by default", () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    expect(formatRelativeTime(at(-5 * MINUTE))).toBe("5 minutes ago");
  });

  it("throws on an invalid date, like date-fns", () => {
    expect(() => formatRelativeTime(new Date("not a date"), NOW)).toThrow(RangeError);
  });
});
