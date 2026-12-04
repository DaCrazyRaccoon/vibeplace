/**
 * Strict number input for staff forms (audit T-7 / S-22 `parseUserId`):
 * `Number.parseInt` accepted "12abc" as 12 and truncated "1.9" to 1, so a
 * typo could target another user or send another amount.
 */

/** A positive whole id ("12", " 7 "). "12abc", "1.9", "0", "-3" and "" give null. */
export function parsePositiveId(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** A whole number with an optional sign ("+1000", "-1000", "0"). Anything else gives null. */
export function parseWholeNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}
