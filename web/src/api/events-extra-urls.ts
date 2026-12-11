/**
 * The server answers picture and video addresses as paths of its own
 * ("/event/history/7/image.png?v=..."). The real client puts the API base
 * in front, so a page can hand them to an `<img>` or `<video>` as they are.
 */
import { API_BASE } from "./base";
import type { EventPoll, PastGameEvent, PastGameEventPage } from "./types-events-extra";

const withBase = (url: string | null): string | null => (url && url.startsWith("/") ? `${API_BASE}${url}` : url);

export function pastEventUrls<T extends PastGameEvent>(event: T): T {
  return { ...event, imageUrl: withBase(event.imageUrl), timelapseUrl: withBase(event.timelapseUrl) };
}

export function pastPageUrls(page: PastGameEventPage): PastGameEventPage {
  return { ...page, events: page.events.map(pastEventUrls) };
}

export function pollListUrls<T extends { polls: EventPoll[] }>(list: T): T {
  return {
    ...list,
    polls: list.polls.map((poll) => ({
      ...poll,
      options: poll.options.map((option) => ({ ...option, imageUrl: withBase(option.imageUrl) ?? option.imageUrl })),
    })),
  };
}

/** The same file as a download (the server adds a file name). */
export function downloadUrl(url: string): string {
  if (url.startsWith("data:")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}download=1`;
}
