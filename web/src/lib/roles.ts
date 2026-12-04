import type { UserRole } from "@/api/types";

/** The staff roles (audit X-1: an allow-list, the same list as the server). */
const STAFF_ROLES: ReadonlySet<string> = new Set(["moderator", "global_moderator", "admin"]);

/** Moderation = one of the staff roles; admin = exactly "admin". */
export function roleSatisfies(userRole: UserRole, required: "moderator" | "admin"): boolean {
  if (required === "admin") return userRole === "admin";
  return STAFF_ROLES.has(userRole);
}
