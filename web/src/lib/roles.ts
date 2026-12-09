import type { UserRole } from "@/api/types";

/** The staff roles (audit X-1: an allow-list, the same list as the server). */
const STAFF_ROLES: ReadonlySet<string> = new Set(["moderator", "admin", "owner"]);

/** The owner alone (server utils/roles.ts isOwnerRole). */
export function isOwnerRole(role: string | null | undefined): boolean {
  return role === "owner";
}

/** Admin rights: admins and the owner (server utils/roles.ts isAdminRole). */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "owner";
}

/** Moderation = one of the staff roles; admin = admin or owner; owner = the owner alone. */
export function roleSatisfies(userRole: UserRole, required: "moderator" | "admin" | "owner"): boolean {
  if (required === "owner") return isOwnerRole(userRole);
  if (required === "admin") return isAdminRole(userRole);
  return STAFF_ROLES.has(userRole);
}

/**
 * The server's rule for a staff action on another account (utils/roles.ts
 * mayActOn): moderators act on players, a staff target needs an admin, and
 * the owner is acted on by the owner only.
 */
export function mayActOn(actorRole: string | null | undefined, targetRole: string | null | undefined): boolean {
  if (targetRole === "owner") return actorRole === "owner";
  return isAdminRole(actorRole) || !STAFF_ROLES.has(targetRole ?? "");
}
