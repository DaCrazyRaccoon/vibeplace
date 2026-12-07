/** Quantity of a store upgrade (the server takes any whole number from 1). */

/** The most units of one upgrade a single purchase takes. */
export const MAX_QUANTITY = 9999;

/** The typed quantity as a whole number from 1 to MAX_QUANTITY (1 when it is not usable). */
export function parseQuantity(text: string): number {
  if (!/^\d+$/.test(text.trim())) return 1;
  return Math.min(MAX_QUANTITY, Math.max(1, Number(text.trim())));
}
