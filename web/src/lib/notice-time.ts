/**
 * Times inside a notification. The server writes them as UTC timestamps
 * ("2026-12-19T17:00:00.000Z"); the player reads them in their own time zone,
 * like the event card does.
 */
const ISO = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/g;

/** Notices sent before that: a date the server wrote out in its own zone, UTC. */
const WRITTEN = /^(?:([A-Z][a-z]{2}) (\d{1,2}), (\d{4}),|(\d{1,2})\/(\d{1,2})\/(\d{4}),) (\d{1,2}):(\d{2})(?::\d{2})?\s?([AP])M$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function local(date: Date): string {
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }).replace(/\s/g, " ");
}

/** The same written date after the word "Ends" inside a sentence: "Ends 12/19/2026, 5:00:00 PM." */
const WRITTEN_INLINE =
  /(\bEnds:?\s)((?:[A-Z][a-z]{2} \d{1,2}, \d{4},|\d{1,2}\/\d{1,2}\/\d{4},)\s\d{1,2}:\d{2}(?::\d{2})?\s?[AP]M)/g;

/** Every UTC time in the text, written in the player's time zone. */
export function localTimes(text: string): string {
  return text
    .replace(ISO, (stamp) => {
      const date = new Date(stamp);
      return Number.isNaN(date.getTime()) ? stamp : local(date);
    })
    .replace(WRITTEN_INLINE, (_all, lead: string, written: string) => lead + localEndTime(written));
}

/** The value of an "Ends" line, whichever way the server wrote it. */
export function localEndTime(value: string): string {
  const match = WRITTEN.exec(value.replace(/\s/g, " ").replace(/\.$/, ""));
  if (!match) return localTimes(value);
  const [, monthName, day, year, month, slashDay, slashYear, hour, minute, half] = match;
  const monthIndex = monthName ? MONTHS.indexOf(monthName) : Number(month) - 1;
  if (monthIndex < 0) return value;
  const hours = (Number(hour) % 12) + (half === "P" ? 12 : 0);
  const date = new Date(Date.UTC(Number(year ?? slashYear), monthIndex, Number(day ?? slashDay), hours, Number(minute)));
  return Number.isNaN(date.getTime()) ? value : local(date);
}
