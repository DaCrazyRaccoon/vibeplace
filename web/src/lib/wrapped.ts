/**
 * Who may open the yearly wrap-up (/wrapped and its account menu entry).
 * The server has the same switch: backend src/services/wrapped.ts
 * WRAPPED_AUDIENCE. Change both lines to open it to every player.
 */
export const WRAPPED_AUDIENCE: "owner" | "everyone" = "everyone";

export function maySeeWrapped(role: string | null | undefined): boolean {
  return (WRAPPED_AUDIENCE as string) === "everyone" || role === "owner";
}
