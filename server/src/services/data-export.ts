import { PrismaClient } from "@prisma/client";
import { decryptEmail } from "./account-security.js";

/** Standing pixels listed in the export at most; the count is always exact. */
export const EXPORT_PIXEL_LIMIT = 200_000;

/**
 * Everything the account holds about its owner, as one JSON document
 * (POST /me/export). Only the owner's own data: no password hash, session,
 * recovery code or staff notes, and nothing other players wrote (a ticket's
 * evidence and other members' chat stay out). Dates are ISO strings.
 */
export async function buildDataExport(prisma: PrismaClient, userId: number): Promise<Record<string, unknown>> {
	const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
	const where = { userId };
	const [
		favorites,
		folders,
		templates,
		pictures,
		showcase,
		achievements,
		streak,
		colors,
		friendships,
		messages,
		notifications,
		appeals,
		tickets,
		ticketMessages,
		nameChanges,
		linkRequests,
		pollVotes,
		eventAwards,
		socialSettings,
		pixelCount,
		pixels
	] = await Promise.all([
		prisma.favoriteLocation.findMany({ where, select: { name: true, latitude: true, longitude: true, folderId: true } }),
		prisma.favoriteFolder.findMany({ where, select: { id: true, name: true, position: true } }),
		prisma.userTemplate.findMany({ where, select: { name: true, imageMime: true, image: true, naturalW: true, naturalH: true, gx: true, gy: true, w: true, h: true, opacity: true, visible: true, createdAt: true, updatedAt: true } }),
		prisma.profilePicture.findMany({ where: { userId, deletedAt: null }, select: { url: true } }),
		prisma.profileShowcase.findMany({ where, select: { slot: true, title: true, x: true, y: true, w: true, h: true, createdAt: true } }),
		prisma.userAchievement.findMany({ where, select: { code: true, tier: true, unlockedAt: true } }),
		prisma.userStreak.findUnique({ where: { userId }, select: { current: true, best: true, lastDay: true } }),
		prisma.userColor.findMany({ where, select: { colorId: true, createdAt: true } }),
		prisma.friendship.findMany({ where: { OR: [{ requesterId: userId }, { addresseeId: userId }] }, select: { requesterId: true, addresseeId: true, status: true, createdAt: true, acceptedAt: true } }),
		prisma.allianceMessage.findMany({ where: { userId, deletedBy: null }, select: { allianceId: true, body: true, createdAt: true } }),
		prisma.notification.findMany({ where, select: { title: true, message: true, read: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 1000 }),
		prisma.appeal.findMany({ where, select: { suspensionReason: true, message: true, createdAt: true, reviewedAt: true, reviewNote: true } }),
		prisma.ticket.findMany({ where, select: { reportedUserId: true, reason: true, notes: true, latitude: true, longitude: true, resolution: true, createdAt: true } }),
		prisma.ticketMessage.findMany({ where: { authorId: userId, kind: "player" }, select: { ticketId: true, body: true, createdAt: true } }),
		prisma.userNameChange.findMany({ where, select: { oldName: true, newName: true, createdAt: true } }),
		prisma.linkRequest.findMany({ where, select: { answers: true, status: true, createdAt: true, decidedAt: true } }),
		prisma.eventPollVote.findMany({ where, select: { pollId: true, optionId: true, createdAt: true } }),
		prisma.gameEventAward.findMany({ where, select: { eventId: true, kind: true, droplets: true, pixels: true, createdAt: true } }),
		prisma.userSocialSettings.findUnique({ where: { userId }, select: { showOnline: true, allowFriendRequests: true, showDiscord: true } }),
		prisma.pixel.count({ where: { paintedBy: userId, season: 0 } }),
		prisma.pixel.findMany({ where: { paintedBy: userId, season: 0 }, select: { tileX: true, tileY: true, x: true, y: true, colorId: true, paintedAt: true }, orderBy: { paintedAt: "desc" }, take: EXPORT_PIXEL_LIMIT })
	]);
	return {
		exportedAt: new Date()
			.toISOString(),
		account: {
			id: user.id,
			username: user.name,
			displayName: user.nickname,
			email: decryptEmail(user.email),
			emailVerified: user.emailVerified,
			discord: user.discord,
			country: user.country,
			role: user.role,
			createdAt: user.createdAt,
			pixelsPainted: user.pixelsPainted,
			droplets: user.droplets,
			level: user.level,
			allianceId: user.allianceId,
			allianceRole: user.allianceId ? user.allianceRole : null,
			banned: user.banned,
			timeoutUntil: user.timeoutUntil,
			suspensionReason: user.suspensionReason,
			deletionRequestedAt: user.deletionRequestedAt,
			// Addresses the server keeps for safety (bans, multi-account checks).
			registrationIP: user.registrationIP,
			lastIP: user.lastIP
		},
		profilePictures: pictures.map(p => p.url),
		showcase,
		achievements,
		streak,
		colors,
		socialSettings,
		friendships: friendships.map(f => ({ ...f, otherUserId: f.requesterId === userId ? f.addresseeId : f.requesterId, sentByMe: f.requesterId === userId })),
		favoriteFolders: folders,
		favorites,
		// The picture as base64 (JSON would turn the bytes into a long list of numbers).
		templates: templates.map(({ image, ...rest }) => ({
			...rest, imageBase64: Buffer.from(image)
				.toString("base64") 
		})),
		allianceMessages: messages,
		notifications,
		appeals,
		reportsFiled: tickets,
		reportMessages: ticketMessages,
		nameChanges,
		linkRequests,
		pollVotes,
		eventAwards,
		pixels: {
			standing: pixelCount,
			listed: pixels.length,
			note: pixelCount > pixels.length ? `The newest ${pixels.length} of ${pixelCount} pixels are listed.` : undefined,
			rows: pixels.map(p => [p.tileX, p.tileY, p.x, p.y, p.colorId, p.paintedAt.toISOString()]),
			columns: ["tileX", "tileY", "x", "y", "colorId", "paintedAt"]
		}
	};
}
