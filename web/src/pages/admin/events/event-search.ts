/** What the events log of `/admin/events` searches: one folded text per event. */
import type { AdminGameEvent } from "@/api/types";

/** GET /admin/game-events answers at most this many events (backend `take: 50`), and has no search. */
export const EVENT_LIST_CAP = 1000;

export type EventStatus = "active" | "scheduled" | "ended";

export function eventStatus(event: AdminGameEvent): EventStatus {
  if (event.endedAt) return "ended";
  return new Date(event.endsAt) > new Date() ? "active" : "scheduled";
}

/** Lower case, no accents, single spaces: "Été  2026" reads as "ete 2026". */
export function searchFold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The names and texts inside an event's settings and progress: stop titles, team names, winners, clues. */
function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (out.length > 200 || depth > 5) return;
  if (typeof value === "string") {
    if (value.length <= 300) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value.slice(0, 60)) collectStrings(item, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out, depth + 1);
  }
}

/** What a collapsed row shows: status, title, id and date. Folded. */
export function eventHeadText(event: AdminGameEvent, labels: { status: string }): string {
  return searchFold(
    [String(event.id), `#${event.id}`, event.title, labels.status, new Date(event.endsAt).toLocaleString()].join(" \n "),
  );
}

/** The texts a row only shows when it is open, as written: one entry per thing. */
export function eventDetailParts(event: AdminGameEvent, labels: { type: string }): string[] {
  const parts: string[] = [
    event.message ?? "",
    event.templateCode ?? "",
    labels.type,
    event.type ?? "classic",
    String(event.rewardDroplets),
  ];
  for (const p of event.payouts?.participants ?? []) parts.push(`${p.name} #${p.userId}`);
  collectStrings(event.config, parts);
  collectStrings(event.play, parts);
  return parts.filter((part) => part !== "");
}

/** All the text one row can be found by, folded. */
export function eventSearchText(event: AdminGameEvent, labels: { status: string; type: string }): string {
  return `${eventHeadText(event, labels)} ${searchFold(eventDetailParts(event, labels).join(" \n "))}`;
}

/** Letters shown on each side of the found word. */
const SNIPPET_SIDE = 36;

/**
 * Where a search found a row whose match is not on its one line: the first
 * detail text holding a word the line does not. `hit` is empty when the place
 * cannot be marked (the text folds to another length).
 */
export function searchSnippet(
  head: string,
  parts: readonly string[],
  words: readonly string[],
): { before: string; hit: string; after: string } | null {
  const word = words.find((w) => !matchesEventSearch(head, [w]));
  if (word === undefined) return null;
  for (const part of parts) {
    const folded = searchFold(part);
    if (!matchesEventSearch(folded, [word])) continue;
    const text = part.normalize("NFC");
    const at = folded.length === text.length ? folded.indexOf(word) : -1;
    if (at < 0) return { before: text.slice(0, SNIPPET_SIDE * 2), hit: "", after: "" };
    const start = Math.max(0, at - SNIPPET_SIDE);
    const end = Math.min(text.length, at + word.length + SNIPPET_SIDE);
    return {
      before: (start > 0 ? "…" : "") + text.slice(start, at),
      hit: text.slice(at, at + word.length),
      after: text.slice(at + word.length, end) + (end < text.length ? "…" : ""),
    };
  }
  return null;
}

/**
 * Every word has to be found. "#12" is the event or the player with that id
 * and no other (not #123); "12" alone is found anywhere.
 */
export function matchesEventSearch(haystack: string, words: readonly string[]): boolean {
  return words.every((word) => (/^#\d+$/.test(word) ? ` ${haystack} `.includes(` ${word} `) : haystack.includes(word)));
}
