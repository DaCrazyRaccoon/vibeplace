import { PrismaClient } from "@prisma/client";
import { badgeFields, topPainterId } from "./badges.js";
import { liveStreakDays, meSocialFields } from "./streak.js";
import { deleteLinkRows, meLinkFields } from "./link.js";
import { deletePlayerMessages } from "./ticket-message.js";
import { envNumber } from "../config/env.js";
import { calculateChargeRecharge } from "../utils/charges.js";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";
import { BanReason } from "../types/index.js";
import { isAdminRole } from "../utils/roles.js";
import { AuthService } from "./auth.js";
import { ValidationError } from "../utils/error.js";
import { escapeHtmlAndTrim } from "../utils/html.js";
import { decryptEmail } from "./account-security.js";
import { accountCooldownMs, currentQuietFactor, STREAK_BOOST_MAX_DAYS, STREAK_BOOST_PERCENT, streakFactorFor, verifiedCooldownCapMs } from "../config/cooldown.js";
import { effectiveCooldownMs } from "./game-event.js";
import { settleCharges } from "./charge-freeze.js";
import { emitToUser } from "./live.js";
import { logModAction } from "./moderation-log.js";
import { enqueueBackgroundOp, restoreUserPixels, wipeUserPixels } from "./pixel-moderation.js";

// Minimum 1: "0" keeps meaning the default (audit R-54).
export const COOLDOWN_MS = envNumber("COOLDOWN_MS", 30_000, 1);
export const ACTIVE_COOLDOWN_MS = envNumber("ACTIVE_COOLDOWN_MS", 15_000, 1);
export const BOOSTER_COOLDOWN_MS = envNumber("BOOSTER_COOLDOWN_MS", 10_000, 1);
export const SPECIAL_COOLDOWN_MS = envNumber("SPECIAL_COOLDOWN_MS", 5000, 1);
export const COOLDOWN_OVERRIDE_FOR_SPECIAL = (process.env["COOLDOWN_OVERRIDE_FOR_SPECIAL"] ?? "false") === "true";
export const COOLDOWN_APPLY_TO_ALL = (process.env["COOLDOWN_APPLY_TO_ALL"] ?? "false") === "true";

/**
 * COOLDOWN_MS is stored on an account when it registers, so a change of it
 * reaches only new accounts. With COOLDOWN_APPLY_TO_ALL=true the server calls
 * this at start: every account gets the current COOLDOWN_MS, except those on
 * a Discord role interval. Returns how many accounts changed.
 */
export async function applyBaseCooldown(prisma: PrismaClient, baseMs = COOLDOWN_MS): Promise<number> {
	const result = await prisma.user.updateMany({
		where: { chargesCooldownMs: { notIn: [baseMs, ACTIVE_COOLDOWN_MS, BOOSTER_COOLDOWN_MS, SPECIAL_COOLDOWN_MS] } },
		data: { chargesCooldownMs: baseMs }
	});
	return result.count;
}

export const MAX_FAVORITE_LOCATIONS = 10;

/**
 * The level shown in the app's account ring is derived from pixels painted
 * ((pixels / 30) ** 0.65 + 1 — app/src/game/levels.ts), NOT the stored
 * User.level column, which follows a different progression. The favourite
 * cap must track the level players actually see.
 */
function displayLevelFor(pixelsPainted: number): number {
	return (Math.max(0, pixelsPainted) / 30) ** 0.65 + 1;
}

/** Favourite-location cap: 10 base slots + 1 for every 10 (displayed) levels. */
export function maxFavoriteLocationsFor(pixelsPainted: number): number {
	return MAX_FAVORITE_LOCATIONS + Math.floor(Math.floor(displayLevelFor(pixelsPainted)) / 10);
}

export interface UpdateUserInput {
	nickname?: string;
	showLastPixel?: boolean;
	discord?: string;
}

const config = {
	maxFavoriteLocations: MAX_FAVORITE_LOCATIONS,
	experiments: {
		"2025-09_pawtect": {
			variant: "disabled"
		},
		"2025-09_discord_linking": {
			enabled: false
		}
	}
};

/**
 * A banned account tried to change its name or picture (audit X-18, owner
 * decision Q7). Routes answer 403 with the message.
 */
export class SuspendedProfileChangeError extends Error {
	constructor(what: "name" | "picture") {
		super(`Suspended accounts cannot change their ${what}`);
		this.name = "SuspendedProfileChangeError";
	}
}

/** Longest stored profile picture: a data URL of at most this many characters. */
export const MAX_PICTURE_URL_LENGTH = 100_000;

/**
 * Largest uploaded picture file whose data URL still fits
 * MAX_PICTURE_URL_LENGTH (audit B-33): base64 makes 4 characters of every 3
 * bytes, after the longest prefix "data:image/jpeg;base64," (23 characters).
 * That is 74,982 bytes; the upload limit uses it, so a bigger file is refused
 * before it is read in full.
 */
export const MAX_PICTURE_FILE_BYTES = Math.floor((MAX_PICTURE_URL_LENGTH - "data:image/jpeg;base64,".length) / 4) * 3;

/**
 * The one name pattern: login names and display names are 3 to 16 letters,
 * digits, _ or - (owner decision: display names follow the username rules).
 */
export const usernameRegex = /^[\w-]{3,16}$/i;

export const DISPLAY_NAME_RULE = "The display name must be 3 to 16 letters, digits, _ or -";
export const OFFENSIVE_USERNAME = "Username contains offensive words";
export const OFFENSIVE_DISPLAY_NAME = "The display name contains offensive words";

const usernameMatcher = new RegExpMatcher({
	...englishDataset.build(),
	...englishRecommendedTransformers
});

export class UserService {
	private readonly authService: AuthService;

	constructor(private prisma: PrismaClient) {
		this.authService = new AuthService(prisma, this);
	}

	static isValidUsername(username: string): boolean {
		return usernameRegex.test(username);
	}

	static isAcceptableUsername(username: string): boolean {
		return !usernameMatcher.hasMatch(username);
	}

	/**
	 * Why a NEW display name is refused, or null: the username pattern and
	 * the username word filter. Not unique: players may share a display
	 * name. Stored names from before this rule stay; callers check only a
	 * name that changes.
	 */
	static displayNameError(name: string): string | null {
		if (!usernameRegex.test(name)) {
			return DISPLAY_NAME_RULE;
		}
		if (!UserService.isAcceptableUsername(name)) {
			return OFFENSIVE_DISPLAY_NAME;
		}
		return null;
	}

	async getUserProfile(userId: number) {
		// Only the columns the profile shows (audit P-49): the alliance row was
		// read and never used, and the hashes and addresses are not needed.
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: {
				id: true,
				email: true,
				emailVerified: true,
				name: true,
				usernameChangedAt: true,
				nickname: true,
				discord: true,
				discordUserId: true,
				country: true,
				banned: true,
				verified: true,
				suspensionReason: true,
				timeoutUntil: true,
				chargesCooldownMs: true,
				currentCharges: true,
				maxCharges: true,
				chargesLastUpdatedAt: true,
				droplets: true,
				equippedFlag: true,
				extraColorsBitmap: true,
				flagsBitmap: true,
				role: true,
				isCustomer: true,
				level: true,
				needsPhoneVerification: true,
				picture: true,
				pixelsPainted: true,
				showLastPixel: true,
				chargesFullDm: true,
				autoBuyProduct: true,
				railButtons: true,
				allianceId: true,
				allianceRole: true,
				favoriteLocations: true
			}
		});

		if (!user) {
			throw new Error("User not found");
		}

		const ownedColors = await this.prisma.userColor.findMany({ where: { userId: user.id }, select: { colorId: true }, orderBy: { colorId: "asc" } });
		// Folders of the favourite locations (routes/favorite-folders.ts).
		const favoriteFolders = await this.prisma.favoriteFolder.findMany({ where: { userId: user.id }, select: { id: true, name: true, position: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });

		// Lower-cooldown events drop everyone's effective recharge to 2s.
		// Linking (services/link.ts): an approved form recharges like a verified email.
		const link = await meLinkFields(this.prisma, user);
		const streakDays = await liveStreakDays(this.prisma, user.id);
		const plainCooldownMs = Math.min(user.chargesCooldownMs, verifiedCooldownCapMs(user.emailVerified || link.linkMethods.form, user.discordUserId != null));
		const cooldownMs = await effectiveCooldownMs(this.prisma, accountCooldownMs(user.chargesCooldownMs, user.emailVerified || link.linkMethods.form, user.discordUserId != null, streakDays));
		const updatedCharges = calculateChargeRecharge(
			user.currentCharges,
			user.maxCharges,
			user.chargesLastUpdatedAt,
			cooldownMs,
			user
		);

		// Report the recharged value without persisting it: the paint and
		// store paths recompute charges from chargesLastUpdatedAt themselves,
		// and the unlocked write raced the paint transaction (audit P26/D24,
		// TBENCH-1: concurrent /me calls failed with "record has changed").
		user.currentCharges = updatedCharges;

		const flagsBitmap = Buffer.from(user.flagsBitmap ?? [0])
			.toString("base64");

		let cooldownBoost: string | null = null;
		switch (user.chargesCooldownMs) {
		case ACTIVE_COOLDOWN_MS:
			cooldownBoost = "active";
			break;
		case BOOSTER_COOLDOWN_MS:
			cooldownBoost = "booster";
			break;
		case SPECIAL_COOLDOWN_MS:
			cooldownBoost = "special";
			break;
		}

		return {
			...config,
			maxFavoriteLocations: maxFavoriteLocationsFor(user.pixelsPainted),
			id: user.id,
			email: decryptEmail(user.email),
			emailVerified: user.emailVerified,
			name: user.nickname || user.name,
			/** The login name; `name` is what other players see. */
			username: user.name,
			usernameChangedAt: user.usernameChangedAt,
			discord: user.discord ?? "",
			discordUserId: user.discordUserId,
			country: user.country,
			banned: user.banned,
			verified: user.verified,
			suspensionReason: user.suspensionReason,
			timeoutUntil: user.timeoutUntil.toISOString(),
			charges: {
				cooldownMs,
				count: user.currentCharges,
				max: user.maxCharges,
				boost: cooldownBoost,
				/** Why the interval is shorter than the account's own (config/cooldown.ts); percent off, 0 = none. */
				boosts: {
					baseMs: plainCooldownMs,
					quietPercent: Math.round((1 - currentQuietFactor()) * 100),
					streakPercent: Math.round((1 - streakFactorFor(streakDays)) * 100),
					streakDays,
					/** The streak rule, for the hint: percent off per day and the days that count; 0 = no streak boost. */
					streakStepPercent: STREAK_BOOST_PERCENT,
					streakMaxDays: STREAK_BOOST_MAX_DAYS
				}
			},
			droplets: user.droplets,
			equippedFlag: user.equippedFlag,
			extraColorsBitmap: user.extraColorsBitmap,
			/** Premium colours owned outside the bitmap (ids outside 32 to 63), ascending. */
			ownedColors: ownedColors.map(row => row.colorId),
			favoriteLocations: user.favoriteLocations.map(loc => ({
				id: loc.id,
				name: loc.name,
				latitude: loc.latitude,
				longitude: loc.longitude,
				// A folder that is gone counts as no folder.
				folderId: favoriteFolders.some(folder => folder.id === loc.folderId) ? loc.folderId : null
			})),
			favoriteFolders,
			maxFavoriteFolders: 20,
			flagsBitmap,
			role: user.role,
			isCustomer: user.isCustomer,
			level: user.level,
			needsPhoneVerification: user.needsPhoneVerification,
			picture: user.picture ?? "",
			pixelsPainted: user.pixelsPainted,
			...badgeFields(user.id, user.pixelsPainted, await topPainterId()),
			// Daily streak and friends list switches (services/streak.ts).
			...(await meSocialFields(this.prisma, user.id)),
			// linked, linkMethods, linkForm, paintRequiresLink (services/link.ts).
			...link,
			showLastPixel: user.showLastPixel,
			chargesFullDm: user.chargesFullDm,
			autoBuyProduct: user.autoBuyProduct,
			railButtons: user.railButtons?.split(",")
				.filter(Boolean) ?? null,
			allianceId: user.allianceId,
			allianceRole: user.allianceRole
		};
	}

	async updateUser(userId: number, input: UpdateUserInput) {
		const { nickname, showLastPixel, discord } = input;

		const updateData: {
			nickname?: string;
			showLastPixel?: boolean;
			discord?: string | null;
		} = {};

		if (nickname !== undefined) {
			// Stored as typed, trimmed. Sending the unchanged name back (a full
			// settings form) is no change: a name stored before the display
			// name rule stays valid until the player picks a new one.
			const trimmed = nickname.trim();
			const current = await this.prisma.user.findUnique({
				where: { id: userId },
				select: { banned: true, nickname: true, name: true }
			});
			if (trimmed !== (current?.nickname || current?.name)) {
				// Banned accounts keep their name (audit X-18, owner decision Q7).
				if (current?.banned) {
					throw new SuspendedProfileChangeError("name");
				}
				const refused = UserService.displayNameError(trimmed);
				if (refused) {
					throw new ValidationError(refused);
				}
				updateData.nickname = trimmed;
			}
		}
		if (showLastPixel !== undefined) {
			updateData.showLastPixel = showLastPixel;
		}
		if (discord !== undefined) {
			// Check if Discord account is linked - prevent editing if linked
			const user = await this.prisma.user.findUnique({
				where: { id: userId },
				select: {
					discord: true,
					discordUserId: true
				}
			});

			if (user?.discordUserId && discord !== user?.discord) {
				throw new Error("Can’t change Discord username while account is linked.");
			}

			const sanitized = escapeHtmlAndTrim(discord);
			updateData.discord = sanitized.length > 0 ? sanitized : null;
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: updateData
		});

		return { success: true };
	}


	async deleteAccount(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { id: true, name: true, allianceId: true, allianceRole: true }
		});
		if (!user) {
			throw new Error("User not found");
		}
		// Leave the alliance with the one shared, race-safe rule (Batch 4,
		// B-22 / S-13): the longest-standing member inherits the admin seat and
		// an empty alliance is removed. Dynamic import: alliance.ts imports this file.
		const { detachFromAlliance } = await import("./alliance.js");
		const left = await this.prisma.$transaction(async (tx) => {
			const detached = await detachFromAlliance(tx, userId);
			// Alliance chat messages and open join requests of the account.
			await (await import("./alliance-social.js")).deleteAccountSocial(tx, userId);
			// Pixels and stats stay (the history is the canvas); everything
			// personal goes so the address can be reused (audit BUG-24).
			await tx.profilePicture.deleteMany({ where: { userId } });
			await tx.userTemplate.deleteMany({ where: { userId } });
			await (await import("./friends.js")).deleteSocialRows(tx, userId);
			await deleteLinkRows(tx, userId);
			await deletePlayerMessages(tx, userId);
			await tx.eventPollVote.deleteMany({ where: { userId } });
			await tx.favoriteFolder.deleteMany({ where: { userId } });
			await (await import("./template-gallery.js")).deleteGalleryOfUser(tx, userId);
			await tx.session.deleteMany({ where: { userId } });
			await tx.passwordResetToken.deleteMany({ where: { userId } });
			await tx.emailVerificationToken.deleteMany({ where: { userId } });
			await tx.user.update({
				where: { id: userId },
				data: {
					nickname: "Deleted Account",
					discord: null,
					discordUserId: null,
					chargesFullDm: false,
					email: null,
					emailHash: null,
					emailVerified: false,
					recoveryCodeHash: null,
					recoveryCodeEnc: null,
					lastIP: null,
					registrationIP: null,
					picture: null,
					allianceId: null,
					allianceRole: "member",
					allianceJoinedAt: null,
					role: "deleted"
				}
			});
			return detached;
		}, { isolationLevel: "ReadCommitted" });
		if (left) {
			const { pixelService } = await import("./pixel.js");
			await pixelService.updateUserRegionStatsForAllianceChange(userId, left.allianceId, null);
		}
		return { success: true };
	}

	async getUserName(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { name: true, nickname: true }
		});

		return (user?.nickname || user?.name) ?? null;
	}

	/**
	 * The name the account confirms a deletion with: its nickname, or the
	 * login name when it never set one (audit, unlisted: those accounts could
	 * not delete themselves at all).
	 */
	async getNickname(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { nickname: true, name: true }
		});

		return user?.nickname || user?.name || null;
	}

	async setLastIP(userId: number, ip: string) {
		// A primary-key update is atomic on its own; the previous
		// SELECT ... FOR UPDATE transaction and retry loop only added a row lock
		// and two round trips to every paint (audit B4-5). Unchanged IPs write
		// nothing.
		await this.prisma.user.updateMany({
			// lastIP is NULL for accounts that never painted: NOT { lastIP } would
			// skip them (SQL NULL <> x is NULL), so accept NULL explicitly.
			where: { id: userId, OR: [{ lastIP: null }, { NOT: { lastIP: ip } }] },
			data: { lastIP: ip }
		});
	}

	async ban(userId: number, state: boolean, reason: BanReason | null, isRecursive = false, actorId = 0, opId?: string) {
		const target = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { banned: true, role: true }
		});
		const wasBanned = target?.banned ?? false;

		// Administrators are unbannable — a hard rule enforced at the service
		// so EVERY path (staff tools, ticket resolutions, banned-IP paints,
		// same-IP cascades) hits it. Silent no-op rather than a throw: cascades
		// and auto-bans sweep many users and must not abort mid-run. Routes
		// that want a friendly error pre-check the role themselves.
		// The reason is required for a ban: without it the row was flagged and
		// the BannedIP insert then failed, leaving a half-applied ban (audit, unlisted).
		if (state && !reason) {
			throw new ValidationError("A ban needs a reason");
		}

		if (state && isAdminRole(target?.role)) {
			console.log(`[Ban] Refusing to ban user ${userId}: administrators cannot be banned`);
			return;
		}

		// No charges are gained while banned: keep what was earned, restart the clock.
		if (target && state !== wasBanned) {
			await settleCharges(this.prisma, userId);
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				banned: state,
				suspensionReason: state ? reason : null,
				// An unban, or an explicit staff ban, ends any cascade provenance
				// (audit BUG-13); the cascade itself stamps it after this call.
				...(isRecursive ? {} : { bannedViaUserId: null }),
				// Appeals are one per suspension — mark when THIS one began.
				// Only on the false→true edge so re-bans of an already-banned
				// user don't move the marker.
				...(state && !wasBanned ? { suspendedAt: new Date() } : {})
			}
		});

		if (!isRecursive) {
			await this.authService.banUser(userId, state, reason);
		}

		// The banned/unbanned player's open tabs learn immediately (SSE):
		// clients refetch /me, so the suspension gate appears — or lifts,
		// e.g. the instant an appeal is approved — without a reload.
		if (state !== wasBanned) {
			emitToUser(userId, "suspension");
		}

		if (state !== wasBanned) {
			try {
				await logModAction(this.prisma, {
					actorId,
					action: state ? "ban" : "unban",
					targetUserId: userId,
					details: { reason, viaIpCascade: isRecursive }
				});
			} catch (error) {
				console.error(`[ModerationLog] ban logging failed for user ${userId}:`, error);
			}
		}

		// Appeal-window pixel handling: banning moves the user's pixels to the
		// recycle bin; lifting the ban restores whatever hasn't expired or been
		// painted over. Only ban-caused batches restore automatically — manual
		// staff wipes stay deleted. pixel-moderation.ts loads pixel.ts (which
		// imports this module) only when it redraws tiles.
		// Runs in the BACKGROUND: wiping a prolific painter takes seconds and
		// must not hold up the ban response (the staff confirm dialog would
		// sit spinning until the whole wipe finished).
		if (state !== wasBanned) {
			// Serialized with every other background pixel operation (audit D33).
			void enqueueBackgroundOp(`${state ? "ban-wipe" : "unban-restore"} user ${userId}`, () => state
				? wipeUserPixels(this.prisma, { userId, deletedBy: actorId, cause: "ban", ...(opId ? { opId } : {}) })
				: restoreUserPixels(this.prisma, { userId, causes: ["ban"], actorId, ...(opId ? { opId } : {}) }));
		}
	}

	async timeout(userId: number, state: boolean) {
		let freshSuspension = false;
		if (state) {
			const target = await this.prisma.user.findUnique({
				where: { id: userId },
				select: { role: true, banned: true, timeoutUntil: true }
			});
			// Administrators cannot be timed out either (same rule as bans).
			if (isAdminRole(target?.role)) {
				console.log(`[Timeout] Refusing to time out user ${userId}: administrators cannot be suspended`);
				return;
			}
			// Appeals are one per suspension: stamp the start only when this
			// timeout BEGINS a suspension (extending one keeps the marker).
			freshSuspension = target !== null && !target.banned
				&& !(target.timeoutUntil && target.timeoutUntil.getTime() > Date.now());
		}

		// No charges are gained while timed out: keep what was earned, restart the clock.
		await settleCharges(this.prisma, userId);

		const timeoutUntil = new Date();

		if (state) {
			// 3 day timeout
			timeoutUntil.setDate(timeoutUntil.getDate() + 3);
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				timeoutUntil,
				...(freshSuspension ? { suspendedAt: new Date() } : {})
			}
		});

		// Open tabs pick the timeout (or its lifting) up without a reload.
		emitToUser(userId, "suspension");
	}

	/** Banned accounts keep their picture: no upload, select or clear (audit X-18, owner decision Q7). */
	private async assertMayChangePicture(userId: number): Promise<void> {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { banned: true }
		});
		if (user?.banned) {
			throw new SuspendedProfileChangeError("picture");
		}
	}

	async updateProfilePicture(userId: number, pictureUrl: string) {
		await this.assertMayChangePicture(userId);

		if (!pictureUrl || typeof pictureUrl !== "string") {
			throw new ValidationError("Invalid picture URL");
		}

		// Validate URL length (prevent extremely long URLs)
		if (pictureUrl.length > MAX_PICTURE_URL_LENGTH) {
			throw new ValidationError("Picture URL too long");
		}

		// Validate URL format - support both HTTP URLs and data URLs
		try {
			// Check if it's a data URL
			if (pictureUrl.startsWith("data:")) {
				// Validate data URL format: data:[<mediatype>][;base64],<data>
				if (!pictureUrl.includes(",") || pictureUrl.length < 10) {
					throw new ValidationError("Invalid data URL format");
				}

				// Check if data URL is complete (not truncated)
				const parts = pictureUrl.split(",");
				if (parts.length !== 2) {
					throw new ValidationError("Invalid data URL format - missing data part");
				}

				// Validate MIME type in data URL
				const header = parts[0];
				if (!header) {
					throw new ValidationError("Invalid data URL format - missing header");
				}
				const allowedMimeTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
				const hasValidMimeType = allowedMimeTypes.some(mimeType => header.includes(mimeType));
				if (!hasValidMimeType) {
					throw new ValidationError("Invalid image type in data URL");
				}

				// Check if base64 data is valid
				const base64Data = parts[1];
				if (!base64Data || base64Data.length === 0) {
					throw new ValidationError("Invalid data URL format - empty data");
				}

				// Validate base64 content
				const base64Regex = /^[\d+/A-Za-z]*={0,2}$/;
				if (!base64Regex.test(base64Data)) {
					throw new ValidationError("Invalid base64 data in URL");
				}
			} else {
				// Validate HTTP/HTTPS URL
				const url = new URL(pictureUrl);
				if (!["http:", "https:"].includes(url.protocol)) {
					throw new ValidationError("Only HTTP/HTTPS URLs are allowed");
				}

				// Basic domain validation (optional - can be enhanced)
				if (url.hostname.includes("localhost") || url.hostname.includes("127.0.0.1")) {
					throw new ValidationError("Local URLs are not allowed");
				}
			}
		} catch (error) {
			if (error instanceof ValidationError) {
				throw error;
			}
			throw new ValidationError("Invalid URL format");
		}

		// One conditional statement checks and charges (audit BUG-34a):
		// concurrent uploads used to pass a separate check and both decrement.
		const result = await this.prisma.$transaction(async (tx) => {
			const charged = await tx.user.updateMany({
				where: { id: userId, droplets: { gte: 20_000 } },
				data: {
					picture: pictureUrl,
					droplets: {
						decrement: 20_000
					}
				}
			});
			if (charged.count === 0) {
				throw new ValidationError("You do not have enough droplets.");
			}
			// Create profile picture
			const profilePicture = await tx.profilePicture.create({
				data: {
					userId,
					url: pictureUrl
				}
			});

			return { success: true, pictureId: profilePicture.id };
		});

		return result;
	}

	async changeProfilePicture(userId: number, pictureId: number | null) {
		await this.assertMayChangePicture(userId);

		if (pictureId === null) {
			// Set empty profile picture
			await this.prisma.user.update({
				where: { id: userId },
				data: {
					picture: null
				}
			});
			return { success: true };
		}

		const profilePicture = await this.prisma.profilePicture.findFirst({
			where: {
				id: pictureId,
				userId,
				deletedAt: null
			}
		});

		if (!profilePicture) {
			throw new ValidationError("Profile picture not found or access denied");
		}

		await this.prisma.user.update({
			where: { id: userId },
			data: {
				picture: profilePicture.url
			}
		});

		return { success: true };
	}

	async getProfilePictures(userId: number) {
		const pictures = await this.prisma.profilePicture.findMany({
			where: { userId, deletedAt: null },
			orderBy: { id: "desc" },
			select: {
				id: true,
				url: true
			}
		});

		return pictures;
	}

	async logoutFromAllDevices(userId: number) {
		await this.prisma.session.deleteMany({
			where: { userId }
		});

		return { success: true };
	}
}
