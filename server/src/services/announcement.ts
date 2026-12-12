import { PrismaClient } from "@prisma/client";
import { logModAction } from "./moderation-log.js";
import { NotificationService } from "./notification.js";

/**
 * Site announcements: a notification for every player ("Send notification",
 * target "all", on the admin page). POST /admin/notifications and the Discord
 * bot's POST /bot/announcements share these checks and this write.
 */

/** Icon presets the frontend renders. */
export const ANNOUNCEMENT_ICONS: ReadonlySet<string> = new Set(["info", "warning", "maintenance", "moderation", "gift"]);
export const ANNOUNCEMENT_TITLE_MAX = 120;
/** The message is Markdown (markdown-it defaults: no raw HTML). */
export const ANNOUNCEMENT_MESSAGE_MAX = 4000;

export interface AnnouncementInput {
	icon: string;
	title: string;
	message: string;
}

/** The checked fields of an announcement, or null when one is missing or too long. */
export function readAnnouncement(icon: unknown, title: unknown, message: unknown): AnnouncementInput | null {
	if (
		typeof icon !== "string" || !ANNOUNCEMENT_ICONS.has(icon) ||
		typeof title !== "string" || title.trim().length === 0 || title.length > ANNOUNCEMENT_TITLE_MAX ||
		typeof message !== "string" || message.trim().length === 0 || message.length > ANNOUNCEMENT_MESSAGE_MAX
	) {
		return null;
	}
	return { icon, title: title.trim(), message: message.trim() };
}

/** Writes the announcement and its "notify" log row in the name of `actorId`. */
export async function createAnnouncement(
	prisma: PrismaClient,
	notifications: NotificationService,
	actorId: number,
	input: AnnouncementInput,
	logDetails: Record<string, unknown> = {}
): Promise<{ id: number; icon: string; title: string; message: string; createdAt: string }> {
	const row = await notifications.createSystemNotification(input.icon, input.title, input.message);
	void logModAction(prisma, {
		actorId,
		action: "notify",
		details: { target: "all", icon: input.icon, title: input.title, ...logDetails }
	});
	return { id: row.id, icon: input.icon, title: input.title, message: input.message, createdAt: row.createdAt.toISOString() };
}
