import { PrismaClient } from "@prisma/client";
import markdownit from "markdown-it";
import { emitToAll, emitToUser } from "./live.js";

interface NotificationItem {
	id: number;
	read: boolean;
	createdAt: Date;
	type: string;
	icon: string;
	title: string;
	message: string;
	sendingUser: {
		id: number;
		name: string;
	};
	isSystem?: boolean;
	/** Event attachment: a map location players can jump to. */
	location?: { lat: number; lng: number; zoom: number } | null;
	/** Event attachment: a 10-character template share code. */
	templateCode?: string | null;
	/** The game event this broadcast announces. */
	eventId?: number | null;
	/** What changed, on a broadcast edited after it was sent. */
	updateNote?: string | null;
}

export interface EventAttachments {
	location?: { lat: number; lng: number; zoom: number } | null;
	templateCode?: string | null;
	eventId?: number | null;
}

function attachmentColumns(attachments?: EventAttachments) {
	return {
		locationLat: attachments?.location?.lat ?? null,
		locationLng: attachments?.location?.lng ?? null,
		locationZoom: attachments?.location?.zoom ?? null,
		templateCode: attachments?.templateCode ?? null,
		eventId: attachments?.eventId ?? null
	};
}

function readLocation(row: { locationLat: number | null; locationLng: number | null; locationZoom: number | null }) {
	return row.locationLat != null && row.locationLng != null
		? { lat: row.locationLat, lng: row.locationLng, zoom: row.locationZoom ?? 13 }
		: null;
}

interface NotificationPage {
	notifications: NotificationItem[];
	nextCursor?: number;
}

/** A friend request (services/friends.ts): the one notice that names its sender, so it can be answered. */
const FRIEND_REQUEST_TITLE = "Friend request";
function isFriendRequest(item: { icon: string; title: string }): boolean {
	return item.icon === "friend" && item.title === FRIEND_REQUEST_TITLE;
}

export class NotificationService {
	private readonly prisma: PrismaClient;
	private readonly md = markdownit();

	constructor(prisma: PrismaClient) {
		this.prisma = prisma;
	}

	async create(userId: number, icon: string, title: string, message: string, sendingUserId?: number): Promise<void> {
		await this.prisma.notification.create({
			data: {
				userId,
				icon,
				title,
				message,
				// The schema's -1 sentinel has no matching User row on fresh
				// databases (FK violation) — fall back to the recipient.
				sendingUserId: sendingUserId ?? userId
			}
		});
		// Live push: the recipient's open tabs refresh without a reload.
		emitToUser(userId, "notification");
	}

	/**
	 * Personal notifications for many users in one INSERT, then one live push
	 * per recipient (audit P-41: one INSERT per event participant). When the
	 * batch fails, each notification is tried on its own, so one bad row
	 * (a deleted account) does not cost the others theirs. Returns the users
	 * whose notification could not be written.
	 */
	async createMany(items: { userId: number; icon: string; title: string; message: string; sendingUserId?: number }[]): Promise<number[]> {
		if (items.length === 0) return [];
		const rows = items.map(item => ({
			userId: item.userId,
			icon: item.icon,
			title: item.title,
			message: item.message,
			sendingUserId: item.sendingUserId ?? item.userId
		}));
		try {
			await this.prisma.notification.createMany({ data: rows });
		} catch (error) {
			console.error("[Notification] batch insert failed, writing one by one:", error);
			const failed: number[] = [];
			for (const item of items) {
				try {
					await this.create(item.userId, item.icon, item.title, item.message, item.sendingUserId);
				} catch (itemError) {
					console.error(`[Notification] notification for user ${item.userId} failed:`, itemError);
					failed.push(item.userId);
				}
			}
			return failed;
		}
		for (const userId of new Set(items.map(item => item.userId))) {
			emitToUser(userId, "notification");
		}
		return [];
	}

	async createSystemNotification(
		icon: string,
		title: string,
		message: string,
		options?: { hideFromUserIds?: number[] } & EventAttachments
	): Promise<{ id: number; createdAt: Date }> {
		const row = await this.prisma.systemNotification.create({
			data: {
				icon,
				title,
				message,
				...attachmentColumns(options)
			}
		});
		// Users who already received a personalized version of this broadcast
		// (e.g. event participants with their payout) never see the generic
		// copy — hidden BEFORE the emit so their refetch can't race it.
		if (options?.hideFromUserIds?.length) {
			await this.prisma.systemNotificationHidden.createMany({
				data: options.hideFromUserIds.map(userId => ({ systemNotificationId: row.id, userId })),
				skipDuplicates: true
			});
		}
		emitToAll("notification");
		return { id: row.id, createdAt: row.createdAt };
	}

	async getUnreadCount(userId: number): Promise<number> {
		const [user, system] = await Promise.all([
			this.prisma.notification.count({
				where: {
					userId,
					read: false
				}
			}),

			// Broadcasts the user has neither read nor hidden.
			this.prisma.systemNotification.count({
				where: {
					readBy: {
						none: {
							userId
						}
					},
					hiddenBy: { none: { userId } }
				}
			})
		]);

		return user + system;
	}

	async getPage(userId: number, limit = 10): Promise<NotificationPage> {
		const [user, system] = await Promise.all([
			this.prisma.notification.findMany({
				where: {
					userId
				},
				orderBy: {
					createdAt: "desc"
				},
				// The sender is shown only on a friend request (the player who
				// asked); every other notice names the team (audit P-49).
				select: {
					id: true,
					read: true,
					createdAt: true,
					icon: true,
					title: true,
					message: true,
					sendingUserId: true
				},
				take: limit
			}),

			// Broadcasts the user hasn't dismissed.
			this.prisma.systemNotification.findMany({
				where: {
					hiddenBy: {
						none: {
							userId
						}
					}
				},
				orderBy: {
					createdAt: "desc"
				},
				include: {
					readBy: {
						where: {
							userId
						},
						select: {
							userId: true
						}
					}
				},
				take: limit
			})
		]);

		// A friend request names the player who asked, so it can be answered from the notice.
		const askerIds = [...new Set(user.filter(item => isFriendRequest(item) && item.sendingUserId > 0)
			.map(item => item.sendingUserId))];
		const askers = askerIds.length === 0
			? new Map<number, string>()
			: new Map((await this.prisma.user.findMany({ where: { id: { in: askerIds } }, select: { id: true, name: true, nickname: true } }))
				.map(asker => [asker.id, asker.nickname || asker.name]));

		const allNotifications: NotificationItem[] = [
			...user.map(item => ({
				id: item.id,
				read: item.read,
				createdAt: item.createdAt,
				type: "report_feedback",
				icon: item.icon,
				title: item.title,
				message: this.md.render(item.message),
				// Never reveal WHICH staff member sent a notification — the
				// sender stays the team, not a person to retaliate against.
				// A friend request is the exception: its sender is the asker.
				sendingUser: isFriendRequest(item) && askers.has(item.sendingUserId)
					? { id: item.sendingUserId, name: askers.get(item.sendingUserId)! }
					: { id: 0, name: "Admin team" },
				isSystem: false
			})),

			...system.map(item => ({
				id: -item.id,
				read: item.readBy.length > 0,
				createdAt: item.createdAt,
				type: "report_feedback",
				icon: item.icon,
				title: item.title,
				message: this.md.render(item.message),
				sendingUser: {
					id: -1,
					name: "System"
				},
				isSystem: true,
				// Event broadcasts carry a jump-to location and template code
				// (the panel renders a map button + template preview from them).
				location: readLocation(item),
				templateCode: item.templateCode,
				eventId: item.eventId,
				updateNote: item.updateNote
			}))
		];

		allNotifications.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

		return {
			notifications: allNotifications.slice(0, limit)
			// nextCursor: null
		};
	}

	async markAsRead(userId: number, notificationIds: number[]): Promise<void> {
		const userNotificationIds: number[] = [];
		const systemNotificationIds: number[] = [];

		for (const id of notificationIds) {
			if (id < 0) {
				systemNotificationIds.push(-id);
			} else {
				userNotificationIds.push(id);
			}
		}

		if (userNotificationIds.length > 0) {
			await this.prisma.notification.updateMany({
				where: {
					id: {
						in: userNotificationIds
					},
					userId,
					read: false
				},
				data: {
					read: true
				}
			});
		}

		if (systemNotificationIds.length > 0) {
			await this.prisma.systemNotificationRead.createMany({
				data: systemNotificationIds.map(systemNotificationId => ({
					systemNotificationId,
					userId
				})),
				skipDuplicates: true
			});
		}
	}

	async markAllAsRead(userId: number): Promise<void> {
		await this.prisma.notification.updateMany({
			where: {
				userId,
				read: false
			},
			data: {
				read: true
			}
		});

		// Only broadcasts the user can actually see (audit BUG-34b): hidden
		// ones and ended events used to get a read row too, one per broadcast
		// ever created.
		const unreadSystemNotifications = await this.prisma.systemNotification.findMany({
			where: {
				readBy: {
					none: {
						userId
					}
				},
				hiddenBy: { none: { userId } }
			},
			select: {
				id: true
			}
		});

		await this.prisma.systemNotificationRead.createMany({
			data: unreadSystemNotifications.map(notif => ({
				systemNotificationId: notif.id,
				userId
			})),
			skipDuplicates: true
		});
	}

	/**
	 * Delete notifications for one user. Personal rows are removed outright;
	 * broadcasts are hidden per-user (the row is shared).
	 */
	async deleteNotifications(userId: number, notificationIds: number[]): Promise<void> {
		const userNotificationIds: number[] = [];
		const systemNotificationIds: number[] = [];

		for (const id of notificationIds) {
			if (id < 0) {
				systemNotificationIds.push(-id);
			} else {
				userNotificationIds.push(id);
			}
		}

		if (userNotificationIds.length > 0) {
			await this.prisma.notification.deleteMany({
				where: {
					id: {
						in: userNotificationIds
					},
					userId
				}
			});
		}

		if (systemNotificationIds.length > 0) {
			const dismissible = await this.prisma.systemNotification.findMany({
				where: {
					id: {
						in: systemNotificationIds
					}
				},
				select: {
					id: true
				}
			});
			if (dismissible.length > 0) {
				await this.prisma.systemNotificationHidden.createMany({
					data: dismissible.map(({ id }) => ({
						systemNotificationId: id,
						userId
					})),
					skipDuplicates: true
				});
			}
		}
	}

	/**
	 * Empty the inbox of one user: every personal notification goes, and every
	 * broadcast is hidden except those of an event that has not ended (their
	 * notice is the way back to the event's place and template).
	 */
	async deleteAll(userId: number): Promise<void> {
		const running = (await this.prisma.gameEvent.findMany({ where: { endedAt: null }, select: { id: true } })).map(event => event.id);
		const broadcasts = await this.prisma.systemNotification.findMany({
			where: { hiddenBy: { none: { userId } }, OR: [{ eventId: null }, { eventId: { notIn: running } }] },
			select: { id: true }
		});
		await this.prisma.$transaction([
			this.prisma.notification.deleteMany({ where: { userId } }),
			this.prisma.systemNotificationHidden.createMany({
				data: broadcasts.map(({ id }) => ({ systemNotificationId: id, userId })),
				skipDuplicates: true
			})
		]);
	}
}
