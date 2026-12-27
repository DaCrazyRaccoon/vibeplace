/** The plain text and title of a notification, shared by the panel and the pop-ups. */
import type { NotificationItem } from "@/api/types";

/**
 * Strip markup from server-rendered notification HTML (no HTML injection).
 * Parsed once per distinct message (audit F3-18): the panel re-renders on
 * every live signal and used to run DOMParser for every row each time.
 */
const textCache = new Map<string, string>();
const TEXT_CACHE_LIMIT = 500;
export function htmlToText(html: string): string {
  const cached = textCache.get(html);
  if (cached !== undefined) return cached;
  let text: string;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    // Paragraphs and line breaks end in a space, so sentences do not run together.
    for (const block of doc.body.querySelectorAll("p, br, li, div")) block.after(" ");
    text = (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  } catch {
    text = html;
  }
  if (textCache.size >= TEXT_CACHE_LIMIT) {
    const oldest = textCache.keys().next().value;
    if (oldest !== undefined) textCache.delete(oldest);
  }
  textCache.set(html, text);
  return text;
}

/** An edited start notice is about the event, not about its start: "Event started: Harbour" reads "Harbour". */
export function noticeTitle(item: Pick<NotificationItem, "title" | "updateNote">): string {
  return item.updateNote ? item.title.replace(/^Event started: /, "") : item.title;
}
