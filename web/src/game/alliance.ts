/** Text helpers of the player alliance dialog. */

/** The server stores descriptions HTML-escaped (escapeHtmlAndTrim). */
export function unescapeDescription(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

/** The invite code from what the player pasted: the code or a whole invite link. */
export function parseInvite(text: string): string {
  const trimmed = text.trim();
  const match = /[?&](?:invite|code)=([^&#\s]+)/.exec(trimmed);
  if (!match) return trimmed;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

/**
 * Alliance levels as the server counts them (services/alliance-levels.ts).
 * The screens read the level, the thresholds and the prices from the server
 * answer; these rules are for the mock server and for tests.
 */
export const ALLIANCE_LEVELS: readonly number[] = [0, 10_000, 50_000, 150_000, 400_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000];

/** The level (1 to 10) of an alliance with this many lifetime pixels. */
export function allianceLevel(pixels: number): number {
  let level = 1;
  ALLIANCE_LEVELS.forEach((threshold, index) => {
    if (pixels >= threshold) level = index + 1;
  });
  return level;
}

/** Treasury discount of a level in percent: 5 per level above 1, 40 at most. */
export function levelDiscount(level: number): number {
  return Math.min(40, Math.max(0, level - 1) * 5);
}

export function discountedCost(base: number, level: number): number {
  return Math.ceil((base * (100 - levelDiscount(level))) / 100);
}

/** How far an alliance is from its level's start to the next level, 0 to 1 (1 at the last level). */
export function levelProgress(pixels: number, levelStart: number, nextLevelAt: number | null): number {
  if (nextLevelAt == null || nextLevelAt <= levelStart) return 1;
  return Math.min(1, Math.max(0, (pixels - levelStart) / (nextLevelAt - levelStart)));
}

/** The public page of an alliance. */
export const alliancePagePath = (id: number) => `/alliance/${id}`;
/** The profile page of a player (pages/ProfilePage, group D). */
export const playerPagePath = (id: number) => `/u/${id}`;

/** Text for chat messages and join requests: the server's length rule, checked before sending. */
export const ALLIANCE_CHAT_MAX = 300;
export const ALLIANCE_REQUEST_MESSAGE_MAX = 200;
