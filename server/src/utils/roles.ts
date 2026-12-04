import { UserRole } from "../types/index.js";

/**
 * The staff roles (audit X-1). One allow-list for every staff gate, the live
 * stream and the SPA: a role that is not listed here is never staff, so an
 * operator-set or future role string cannot open the moderator tools.
 */
const STAFF_ROLES: ReadonlySet<string> = new Set([UserRole.Moderator, UserRole.GlobalModerator, UserRole.Admin]);

/**
 * Roles whose account cannot sign in or use a session: deleted accounts, and
 * "disabled", which operators set by hand (audit X-1, owner decision Q5:
 * "disabled" acts like "deleted").
 */
const BLOCKED_ROLES: ReadonlySet<string> = new Set([UserRole.Deleted, UserRole.Disabled]);

export function isStaffRole(role: string | null | undefined): boolean {
	return role !== null && role !== undefined && STAFF_ROLES.has(role);
}

export function isBlockedRole(role: string | null | undefined): boolean {
	return role !== null && role !== undefined && BLOCKED_ROLES.has(role);
}

/**
 * The one rule for a staff action on another account (audit X-12, S-12):
 * moderators act on players; a staff target (any staff role) needs an admin.
 * `actorRole` is the stored role that authMiddleware puts on the request.
 */
export function mayActOn(actorRole: string | null | undefined, targetRole: string | null | undefined): boolean {
	return actorRole === UserRole.Admin || !isStaffRole(targetRole);
}
