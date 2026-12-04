import { UserRole } from "../types/index.js";

/**
 * The staff roles (audit X-1). One allow-list for every staff gate, the live
 * stream and the SPA: a role that is not listed here is never staff, so an
 * operator-set or future role string cannot open the moderator tools.
 */
const STAFF_ROLES: ReadonlySet<string> = new Set([UserRole.Moderator, UserRole.GlobalModerator, UserRole.Admin, UserRole.Owner]);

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

/** Admin rights: admins and the owner. Every admin gate uses this. */
export function isAdminRole(role: string | null | undefined): boolean {
	return role === UserRole.Admin || role === UserRole.Owner;
}

export function isOwnerRole(role: string | null | undefined): boolean {
	return role === UserRole.Owner;
}

/** The answer when someone who is not the owner acts on the owner. */
export const OWNER_PROTECTED = "The owner cannot be changed by other staff";

/**
 * The one rule for a staff action on another account (audit X-12, S-12):
 * moderators act on players; a staff target (any staff role) needs an admin;
 * the owner is acted on by the owner only.
 * `actorRole` is the stored role that authMiddleware puts on the request.
 */
export function mayActOn(actorRole: string | null | undefined, targetRole: string | null | undefined): boolean {
	if (isOwnerRole(targetRole)) return isOwnerRole(actorRole);
	return isAdminRole(actorRole) || !isStaffRole(targetRole);
}

/** The refusal text of a failed mayActOn: the owner rule, else the route's own text. */
export function actRefusal(targetRole: string | null | undefined, fallback: string): string {
	return isOwnerRole(targetRole) ? OWNER_PROTECTED : fallback;
}
