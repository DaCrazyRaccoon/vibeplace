/**
 * Who may open the yearly wrap-up (/wrapped and its account menu entry).
 * The server has the same switch: backend src/services/wrapped.ts
 * WRAPPED_AUDIENCE. Change both lines to open it to every player.
 */
export const WRAPPED_AUDIENCE: "owner" | "everyone" = "everyone";

/** Server services/wrapped.ts WRAPPED_FIRST_YEAR and WRAPPED_OPENS_MONTH. */
export const WRAPPED_FIRST_YEAR = 2025;
export const WRAPPED_OPENS_MONTH = 12;

/** The newest year whose recap is open: this year from December 1 (UTC), last year before that. */
export function latestWrappedYear(now: Date = new Date()): number {
  const year = now.getUTCMonth() + 1 >= WRAPPED_OPENS_MONTH ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return Math.max(WRAPPED_FIRST_YEAR, year);
}

export function maySeeWrapped(role: string | null | undefined): boolean {
  return (WRAPPED_AUDIENCE as string) === "everyone" || role === "owner";
}
