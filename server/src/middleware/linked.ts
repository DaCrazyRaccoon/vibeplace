import { NextFunction, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { isLinkedUser, LINK_REQUIRED_CODE, requireLinkedForSocial } from "../services/link.js";
import { AuthenticatedRequest } from "../types/index.js";
import { HTTP_STATUS } from "../utils/response.js";
import { isStaffRole } from "../utils/roles.js";
import { handleServiceError } from "./errorHandler.js";

export const SOCIAL_LINK_MESSAGE = "Link your account to do this.";

/**
 * REQUIRE_LINKED_FOR_SOCIAL: what other players see or gain from (chat,
 * friend requests, kudos, a new alliance, donations, votes, the gallery,
 * pictures) needs a linked account. Staff are exempt. After authMiddleware.
 */
export async function linkedForSocial(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	if (!requireLinkedForSocial()) return next?.();
	try {
		const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, role: true, emailVerified: true, discordUserId: true } });
		if (user && (isStaffRole(user.role) || await isLinkedUser(prisma, user))) return next?.();
	} catch (error) {
		return handleServiceError(error as Error, res);
	}
	return res.status(HTTP_STATUS.FORBIDDEN)
		.json({ error: SOCIAL_LINK_MESSAGE, code: LINK_REQUIRED_CODE, status: HTTP_STATUS.FORBIDDEN });
}
