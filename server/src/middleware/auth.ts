import jwt from "jsonwebtoken";
import { SESSION_COOKIE } from "../config/session-cookie.js";
import { JWT_SECRET } from "../config/auth.js";
import { prisma } from "../config/database.js";
import { NextFunction, Response } from "@tinyhttp/app";
import { AuthenticatedRequest } from "../types/index.js";
import { AuthToken } from "../services/auth.js";
import { isBlockedRole } from "../utils/roles.js";

/**
 * A session row joined with the account fields every request needs. The
 * account columns are NULL when the User row is gone (no foreign key): such a
 * session passes here with no role, as before, and every route handles the
 * missing account itself (the staff gates answer 403).
 */
interface SessionRow {
	userId: number;
	expiresAt: Date;
	role: string | null;
	/** TINYINT(1): the driver may hand it back as a number. */
	banned: boolean | number | null;
	timeoutUntil: Date | null;
}

async function validateAuth(req: AuthenticatedRequest): Promise<boolean> {
	const token = req.cookies?.[SESSION_COOKIE];
	if (!token) {
		return false;
	}

	// Pinned: /login and /register sign with HS256 (the jsonwebtoken default);
	// no other algorithm is ever accepted (audit X-24). verify also refuses an
	// expired token: it throws once Math.floor(Date.now() / 1000) >= exp, and
	// the server signs exp as whole seconds, so the separate `exp` check that
	// stood here could never refuse a token that verify accepted (audit S-9).
	const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as AuthToken;

	if (!decoded.userId || typeof decoded.sessionId !== "string" || !decoded.sessionId) {
		return false;
	}

	// One round trip for the session and the account (Session has no Prisma
	// relation to User). The role is the stored one, never the JWT claim.
	const [row] = await prisma.$queryRaw<SessionRow[]>`
		SELECT s.userId, s.expiresAt, u.role, u.banned, u.timeoutUntil
		FROM Session s LEFT JOIN User u ON u.id = s.userId
		WHERE s.id = ${decoded.sessionId}
		LIMIT 1
	`;

	if (!row || row.userId !== decoded.userId || row.expiresAt < new Date()) {
		return false;
	}

	// Deleted and operator-disabled accounts cannot use a session, including
	// one created in the login race before the role changed (audit X-1, Q5).
	if (isBlockedRole(row.role)) {
		return false;
	}

	req.user = {
		id: decoded.userId,
		sessionId: decoded.sessionId,
		...(row.role === null ? {} : { role: row.role }),
		suspended: Boolean(row.banned) || (row.timeoutUntil !== null && row.timeoutUntil.getTime() > Date.now())
	};

	return true;
}

export async function authMiddleware(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	try {
		if (!await validateAuth(req)) {
			return res.status(401)
				.json({ error: "Unauthorized", status: 401 });
		}
		return next?.();
	} catch {
		return res.status(401)
			.json({ error: "Unauthorized", status: 401 });
	}
}

/**
 * 403 unless the signed-in user's stored role passes `allowed` (audit S8:
 * the admin and moderator gates were the same code with a different test)
 * and the account is not suspended: banned or timed-out staff keep the role
 * but lose the tools until the suspension ends (audit X-2, Q6).
 * authMiddleware read both with the session, so the gate needs no query of
 * its own; routes read the actor's role from req.user.role (audit S-12).
 */
export function requireRole(allowed: (role: string) => boolean) {
	return (req: AuthenticatedRequest, res: Response, next?: NextFunction) => {
		const user = req.user;
		if (!user?.role || user.suspended !== false || !allowed(user.role)) {
			return res.status(403)
				.json({ error: "Forbidden", status: 403 });
		}
		return next?.();
	};
}
