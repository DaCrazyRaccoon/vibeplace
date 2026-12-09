import { parseWholeNumber } from "@/lib/parse";

/** The recharge of a lower-cooldown event that names none (server EVENT_LOW_COOLDOWN_MS). */
export const DEFAULT_EVENT_COOLDOWN_S = 2;
export const MIN_EVENT_COOLDOWN_S = 1;
export const MAX_EVENT_COOLDOWN_S = 30;

/** The seconds an admin typed, as ms; null when it is not a whole number from 1 to 30. */
export function eventCooldownMs(text: string): number | null {
  const seconds = parseWholeNumber(text.trim());
  if (seconds === null || seconds < MIN_EVENT_COOLDOWN_S || seconds > MAX_EVENT_COOLDOWN_S) return null;
  return seconds * 1000;
}

/** The seconds of an event's boost, for display. */
export function eventCooldownSeconds(event: { cooldownMs?: number }): number {
  return (event.cooldownMs ?? DEFAULT_EVENT_COOLDOWN_S * 1000) / 1000;
}
