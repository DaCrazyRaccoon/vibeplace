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
