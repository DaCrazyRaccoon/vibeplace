import { App } from "@tinyhttp/app";
import bcrypt from "bcryptjs";
import multer from "multer";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { handleServiceError, singleUpload } from "../middleware/errorHandler.js";
import { MAX_PICTURE_FILE_BYTES, SuspendedProfileChangeError, UserService } from "../services/user.js";
import * as security from "../services/account-security.js";
import { setChargesFullDm } from "../services/charges-full.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { canonicalEmailTaken, setCanonicalEmail } from "../services/antibot.js";
import { validateUpdateUser } from "../validators/user.js";
import { NotificationService } from "../services/notification.js";
import { isFormLinked } from "../services/link.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { prisma } from "../config/database.js";
import { deleteGraceDays, requestAccountDeletion } from "../services/account-deletion.js";
import { buildDataExport } from "../services/data-export.js";
import { AuthenticatedRequest } from "../types/index.js";

/** The store upgrades that can be bought again and again: max charges (70) and paint charges (80). */
const AUTO_BUY_PRODUCTS: ReadonlySet<unknown> = new Set([70, 80]);
/** The buttons of the map's rail; the player chooses which of them stay in view. */
const RAIL_BUTTONS: ReadonlySet<unknown> = new Set(["leaderboard", "alliance", "archive", "help", "locate", "measure", "templates", "editor"]);

// Security validation functions
function validateImageContent(buffer: Buffer, mimeType: string): boolean {
	// Check magic bytes (file signatures)
	const magicBytes = {
		"image/jpeg": [0xFF, 0xD8, 0xFF],
		"image/png": [0x89, 0x50, 0x4E, 0x47],
		"image/gif": [0x47, 0x49, 0x46],
		"image/webp": [0x52, 0x49, 0x46, 0x46] // RIFF header
	}; // patch malicious payload upload

	const expectedBytes = magicBytes[mimeType as keyof typeof magicBytes];
	if (!expectedBytes) return false;

	// Check if buffer starts with expected magic bytes
	for (const [i, expectedByte] of expectedBytes.entries()) {
		if (buffer[i] !== expectedByte) {
			return false;
		}
	}

	// Additional WebP validation (RIFF...WEBP)
	if (mimeType === "image/webp") {
		const webpSignature = buffer.toString("ascii", 8, 12);
		if (webpSignature !== "WEBP") {
			return false;
		}
	}

	return true;
}

const userService = new UserService(prisma);
const notifications = new NotificationService(prisma);

/**
 * Username, password and account deletion ask for the current password, so a
 * borrowed or stolen session cannot take the account over or remove it.
 * Attempts count per address; wrong passwords also count per account, and
 * that lock holds whatever address the guesses come from.
 */
const SENSITIVE_RATE_LIMIT_ATTEMPTS = 10;
const SENSITIVE_RATE_LIMIT_MS = 15 * 60 * 1000;
const SENSITIVE_FAILURES_PER_ACCOUNT = 5;
const SENSITIVE_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const SENSITIVE_SCOPE = "account-change";
/** A login name can change once in this long: a name is how players and staff know an account. */
export const USERNAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
/** bcrypt reads the first 72 bytes only; a longer password would be cut without a word. */
const MAX_PASSWORD_BYTES = 72;

type Res = Parameters<typeof handleServiceError>[1];

function deny(res: Res, status: number, message: string) {
	return res.status(status)
		.json(createErrorResponse(message, status));
}

/**
 * The current-password gate of a sensitive change. Answers the request and
 * returns null when it may not go on; the account row otherwise.
 */
async function confirmPassword(req: AuthenticatedRequest, res: Res, password: unknown) {
	const limit = rateLimiter.checkRateLimit(req.ip!, SENSITIVE_RATE_LIMIT_ATTEMPTS, SENSITIVE_RATE_LIMIT_MS, SENSITIVE_SCOPE);
	const failureKey = `user:${req.user!.id}`;
	if (!limit.allowed || rateLimiter.isLocked(failureKey, SENSITIVE_FAILURES_PER_ACCOUNT, SENSITIVE_SCOPE)) {
		deny(res, 429, "Too many attempts. Please try again later.");
		return null;
	}
	if (typeof password !== "string" || !password) {
		deny(res, HTTP_STATUS.BAD_REQUEST, "Your current password is required");
		return null;
	}
	const user = await prisma.user.findUnique({
		where: { id: req.user!.id },
		select: {
			id: true, name: true, passwordHash: true, banned: true, timeoutUntil: true,
			emailVerified: true, discordUserId: true, usernameChangedAt: true
		}
	});
	if (!user) {
		deny(res, HTTP_STATUS.NOT_FOUND, "User not found");
		return null;
	}
	if (!await bcrypt.compare(password, user.passwordHash ?? "")) {
		rateLimiter.recordAttempt(req.ip!, false, SENSITIVE_SCOPE);
		rateLimiter.recordFailure(failureKey, SENSITIVE_FAILURE_WINDOW_MS, SENSITIVE_SCOPE);
		deny(res, HTTP_STATUS.FORBIDDEN, "Your current password is not correct");
		return null;
	}
	return user;
}

/** Username and password changes need a verified email or a linked Discord account. */
function isVerifiedAccount(user: { emailVerified: boolean; discordUserId: string | null }): boolean {
	return user.emailVerified || user.discordUserId !== null;
}

const NOT_VERIFIED = "Verify your email or link Discord first";

/** The 413 text for a picture over MAX_PICTURE_FILE_BYTES (audit B-33). */
const PICTURE_TOO_LARGE = `Image file too large (max ${Math.floor(MAX_PICTURE_FILE_BYTES / 1024)} KB)`;

const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		// The stored data URL has a cap (UserService); a bigger file used to
		// upload in full (up to 2 MB) and then fail (audit B-33).
		fileSize: MAX_PICTURE_FILE_BYTES,
		// busboy defaults are unlimited fields of 1 MB each, held in memory.
		files: 1,
		fields: 10,
		fieldSize: 16 * 1024,
		parts: 11
	},
	fileFilter: (_req, file, cb) => {
		// Validate MIME type (primary validation)
		const allowedMimeTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];

		if (!allowedMimeTypes.includes(file.mimetype)) {
			cb(new Error("Only image files (JPG, PNG, GIF, WebP) are allowed"));
			return;
		}

		// Validate file extension (secondary validation - optional for blob files)
		const allowedExtensions = [".jpg", ".jpeg", ".png", ".gif", ".webp"];
		const lastDotIndex = file.originalname.lastIndexOf(".");

		// If file has extension, validate it
		if (lastDotIndex !== -1) {
			const fileExtension = file.originalname.toLowerCase()
				.slice(Math.max(0, lastDotIndex));
			if (!allowedExtensions.includes(fileExtension)) {
				cb(new Error("Invalid file extension"));
				return;
			}
		}
		cb(null, true);
	}
});

/** Upload errors answer JSON 400, or 413 for a file that is too large (audit B-19). */
const pictureUpload = singleUpload(upload, "image", PICTURE_TOO_LARGE);

const RESEND_VERIFICATION_COOLDOWN_MS = 60 * 1000;

/**
 * Email link attempts per account (audit X-14): every attempt counts, because
 * the 409 answer tells whether an address belongs to another account.
 */
const EMAIL_LINK_RATE_LIMIT_ATTEMPTS = 5;
const EMAIL_LINK_RATE_LIMIT_MS = 60 * 60 * 1000;

/** 403 for a banned account's name or picture change (audit X-18); the shared mapping otherwise. */
function handleProfileError(error: Error, res: Parameters<typeof handleServiceError>[1]) {
	if (error instanceof SuspendedProfileChangeError) {
		return res.status(HTTP_STATUS.FORBIDDEN)
			.json(createErrorResponse(error.message, HTTP_STATUS.FORBIDDEN));
	}
	return handleServiceError(error, res);
}

function answerDeliveryUnavailable(res: Parameters<typeof handleServiceError>[1], message: string) {
	return res.status(503)
		.json({ error: message, status: 503 });
}

export default function (app: App) {
	app.get("/me", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await userService.getUserProfile(req.user!.id);
			// Holds the charge count of this moment: a tab the browser restores must not get a kept copy.
			res.setHeader("Cache-Control", "private, no-store");
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	/**
	 * Link the account email — ONE-TIME for players (staff change it after
	 * that). Stored encrypted at rest; a verification link goes to the
	 * address and must be clicked before the email counts for recovery.
	 */
	app.post("/me/email", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { email: rawEmail } = req.body ?? {};
			// Checked as it will be stored (audit B-19): the address is
			// normalised (trimmed) before it is encrypted and hashed.
			const email: unknown = typeof rawEmail === "string" ? rawEmail.trim() : rawEmail;
			if (!security.emailCryptoConfigured()) {
				return res.status(503)
					.json({ error: "Email linking is not configured on this server (EMAIL_ENCRYPTION_KEY missing)", status: 503 });
			}
			// Production without SMTP cannot send the verification link (audit
			// X-14): refuse before the address is stored.
			if (!security.emailDeliveryAvailable()) {
				return answerDeliveryUnavailable(res, security.EMAIL_DELIVERY_UNAVAILABLE);
			}
			const limit = rateLimiter.checkRateLimit(String(req.user!.id), EMAIL_LINK_RATE_LIMIT_ATTEMPTS, EMAIL_LINK_RATE_LIMIT_MS, "me-email");
			if (!limit.allowed) {
				return res.status(429)
					.json({ error: "Too many attempts. Please try again later.", status: 429 });
			}
			const current = await prisma.user.findUnique({
				where: { id: req.user!.id },
				select: { email: true }
			});
			if (current?.email) {
				return res.status(403)
					.json({ error: "Your email can only be changed by staff — open a ticket or contact the team", status: 403 });
			}
			if (typeof email !== "string" || !security.isValidEmail(email)) {
				return res.status(400)
					.json({ error: "Invalid email address", status: 400 });
			}
			// Recovery must survive — throwaway inboxes defeat the purpose
			// (and enable ban-evasion account churn).
			if (security.isDisposableEmail(email)) {
				return res.status(400)
					.json({ error: "Temporary email services can't be linked — please use a permanent address", status: 400 });
			}
			const emailHash = security.hashEmail(email);
			const taken = await prisma.user.findFirst({
				where: { emailHash, id: { not: req.user!.id } },
				select: { id: true }
			});
			// The same inbox under another spelling (Gmail dots, +tags) counts
			// as taken too (anti-bot on only).
			if (taken || await canonicalEmailTaken(prisma, email, req.user!.id)) {
				return res.status(409)
					.json({ error: "This email is already linked to another account", status: 409 });
			}
			await prisma.user.update({
				where: { id: req.user!.id },
				data: { email: security.encryptEmail(email), emailHash, emailVerified: false }
			});
			try {
				const { delivery } = await security.sendEmailVerification(prisma, req.user!.id);
				await setCanonicalEmail(prisma, req.user!.id, email);
				return res.json({ success: true, delivery });
			} catch (error) {
				if (!(error instanceof security.EmailDeliveryUnavailableError)) throw error;
				// The send failed in production (audit X-14): undo the link, so the
				// player can try again and the address is not held unverified.
				await prisma.emailVerificationToken.deleteMany({ where: { userId: req.user!.id } });
				await prisma.user.update({
					where: { id: req.user!.id },
					data: { email: null, emailHash: null, emailVerified: false }
				});
				return answerDeliveryUnavailable(res, error.message);
			}
		} catch (error) {
			console.error("Error linking email:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Players cannot unlink/change their email themselves — staff only. */
	app.post("/me/email/unlink", authMiddleware, async (_req: AuthenticatedRequest, res) => {
		return res.status(403)
			.json({ error: "Your email can only be changed by staff — open a ticket or contact the team", status: 403 });
	});

	/** Redeem a verification link (no auth — the token is the secret). */
	app.post("/me/email/verify", async (req, res) => {
		try {
			const token = req.body?.token;
			if (typeof token !== "string" || token.length === 0 || token.length > 64) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const ok = await security.verifyEmailToken(prisma, token);
			if (!ok) {
				return res.status(400)
					.json({ error: "This verification link is invalid or has expired", status: 400 });
			}
			return res.json({ success: true });
		} catch (error) {
			console.error("Error verifying email:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Resend the verification link for the stored (unverified) address. */
	app.post("/me/email/resend-verification", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const user = await prisma.user.findUnique({
				where: { id: req.user!.id },
				select: { email: true, emailVerified: true }
			});
			if (!user?.email) {
				return res.status(400)
					.json({ error: "No email linked", status: 400 });
			}
			if (user.emailVerified) {
				return res.status(400)
					.json({ error: "Your email is already verified", status: 400 });
			}
			// One mail per minute per account (audit BUG-8a): a signed-in account
			// could otherwise mail-bomb any address through the server's SMTP.
			const recent = await prisma.emailVerificationToken.findFirst({
				where: { userId: req.user!.id, createdAt: { gte: new Date(Date.now() - RESEND_VERIFICATION_COOLDOWN_MS) } },
				select: { id: true }
			});
			if (recent) {
				return res.status(429)
					.json({ error: "Please wait a minute before requesting another verification email", status: 429 });
			}
			try {
				const { delivery } = await security.sendEmailVerification(prisma, req.user!.id);
				return res.json({ success: true, delivery });
			} catch (error) {
				// Production without SMTP, or a failed send there (audit X-14).
				if (error instanceof security.EmailDeliveryUnavailableError) {
					return answerDeliveryUnavailable(res, error.message);
				}
				throw error;
			}
		} catch (error) {
			console.error("Error resending verification:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/me/update", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { name, showLastPixel, discord } = req.body ?? {};

			if (name !== undefined && typeof name !== "string") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid name type", HTTP_STATUS.BAD_REQUEST));
			}

			if (showLastPixel !== undefined && typeof showLastPixel !== "boolean") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid showLastPixel type", HTTP_STATUS.BAD_REQUEST));
			}

			if (discord !== undefined && typeof discord !== "string") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid discord type", HTTP_STATUS.BAD_REQUEST));
			}

			const validationError = validateUpdateUser({
				nickname: name,
				discord
			});
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}

			const result = await userService.updateUser(req.user!.id, {
				nickname: name,
				showLastPixel,
				discord
			});
			return res.json(result);
		} catch (error) {
			return handleProfileError(error as Error, res);
		}
	});

	/** The opt-in "charges are full" Discord DM (services/charges-full.ts). */
	app.post("/me/charges-full-dm", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const enabled: unknown = req.body?.enabled;
			if (typeof enabled !== "boolean") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const result = await setChargesFullDm(req.user!.id, enabled);
			if (result === "not-configured") {
				return res.status(503)
					.json({ error: "Discord linking is not configured", status: 503 });
			}
			if (result === "not-linked") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Link your Discord account first", HTTP_STATUS.BAD_REQUEST));
			}
			return res.json({ success: true, chargesFullDm: enabled });
		} catch (error) {
			console.error("Error switching the charges-full DM:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Auto buy (the app's lib/auto-buy.ts): which store upgrade the player
	 * wants bought as soon as the droplets are there. The choice only; the
	 * purchases still go through POST /purchase from the open game.
	 */
	app.post("/me/rail-buttons", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pinned: unknown = req.body?.pinned;
			const valid = pinned === null || (Array.isArray(pinned)
				&& pinned.every(id => RAIL_BUTTONS.has(id))
				&& new Set(pinned).size === pinned.length);
			if (!valid) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const railButtons = pinned as string[] | null;
			await prisma.user.update({ where: { id: req.user!.id }, data: { railButtons: railButtons === null ? null : railButtons.join(",") } });
			return res.json({ success: true, railButtons });
		} catch (error) {
			console.error("Error saving the rail buttons:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/me/auto-buy", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const product: unknown = req.body?.product;
			if (product !== null && !AUTO_BUY_PRODUCTS.has(product)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			await prisma.user.update({ where: { id: req.user!.id }, data: { autoBuyProduct: product as number | null } });
			return res.json({ success: true, autoBuyProduct: product });
		} catch (error) {
			console.error("Error saving the auto buy choice:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// The lock comes after the upload: an answer before the file is read can drop the connection.
	app.post("/me/profile-picture", authMiddleware, pictureUpload, linkedForSocial, async (req: AuthenticatedRequest, res) => {
		try {
			// Check user droplets before processing
			const user = await prisma.user.findUnique({
				where: { id: req.user!.id },
				select: { droplets: true, banned: true }
			});

			if (!user) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse("User not found", HTTP_STATUS.NOT_FOUND));
			}

			// Banned accounts keep their picture (audit X-18, owner decision Q7).
			if (user.banned) {
				const error = new SuspendedProfileChangeError("picture");
				return res.status(HTTP_STATUS.FORBIDDEN)
					.json(createErrorResponse(error.message, HTTP_STATUS.FORBIDDEN));
			}

			if (user.droplets < 20_000) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("You do not have enough droplets.", HTTP_STATUS.BAD_REQUEST));
			}

			// Handle file upload
			if (req.file) {
				const file = req.file;

				// Additional file size check (redundant but safe): the same
				// limit and answer as the upload middleware.
				if (file.size > MAX_PICTURE_FILE_BYTES) {
					return res.status(413)
						.json(createErrorResponse(PICTURE_TOO_LARGE, 413));
				}

				// Validate file content - check magic bytes
				const buffer = file.buffer;
				const isValidImage = validateImageContent(buffer, file.mimetype);
				if (!isValidImage) {
					return res.status(HTTP_STATUS.BAD_REQUEST)
						.json(createErrorResponse("Invalid image file content", HTTP_STATUS.BAD_REQUEST));
				}

				// Buffer.toString("base64") is always valid and padded (audit S18).
				const pictureUrl = `data:${file.mimetype};base64,${buffer.toString("base64")}`;

				const result = await userService.updateProfilePicture(req.user!.id, pictureUrl);

				return res.json({
					...result,
					pictureUrl
				});
			} else {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Image file is required", HTTP_STATUS.BAD_REQUEST));
			}
		} catch (error) {
			return handleProfileError(error as Error, res);
		}
	});

	app.get("/me/profile-pictures", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pictures = await userService.getProfilePictures(req.user!.id);
			return res.json(pictures);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/me/profile-picture/change", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { pictureId } = req.body ?? {};

			// If no pictureId provided (empty payload {}), set empty profile picture
			if (pictureId === undefined || pictureId === null) {
				const result = await userService.changeProfilePicture(req.user!.id, null);
				return res.json(result);
			}

			// Validate pictureId if provided
			if (typeof pictureId !== "number" || pictureId <= 0) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid picture ID", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await userService.changeProfilePicture(req.user!.id, pictureId);
			return res.json(result);
		} catch (error) {
			return handleProfileError(error as Error, res);
		}
	});

	/** Change the login name. Body: { username, password }. */
	app.post("/me/username", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { username, password } = req.body ?? {};
			if (typeof username !== "string") {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "Username required");
			}
			const user = await confirmPassword(req, res, password);
			if (!user) {
				return;
			}
			if (!isVerifiedAccount(user) && !await isFormLinked(prisma, user.id)) {
				return deny(res, HTTP_STATUS.FORBIDDEN, NOT_VERIFIED);
			}
			// A suspended account keeps the name it was suspended under (audit X-18).
			if (req.user!.suspended) {
				return deny(res, HTTP_STATUS.FORBIDDEN, new SuspendedProfileChangeError("name").message);
			}
			if (!UserService.isValidUsername(username)) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "Username must be between 3 and 16 characters and cannot contain special characters.");
			}
			if (!UserService.isAcceptableUsername(username)) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "This username is not allowed");
			}
			if (username === user.name) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "That is already your username");
			}
			const nextChange = user.usernameChangedAt ? user.usernameChangedAt.getTime() + USERNAME_CHANGE_COOLDOWN_MS : 0;
			if (nextChange > Date.now()) {
				return res.status(429)
					.json({
						...createErrorResponse("You changed your username recently", 429), nextChangeAt: new Date(nextChange)
							.toISOString() 
					});
			}
			// The column is unique under a case-insensitive collation: a new
			// spelling of the own name finds the own row and is fine.
			const taken = await prisma.user.findFirst({ where: { name: username, id: { not: user.id } }, select: { id: true } });
			if (taken) {
				return deny(res, 409, "Username already exists");
			}
			try {
				await prisma.user.update({ where: { id: user.id }, data: { name: username, usernameChangedAt: new Date() } });
			} catch (error) {
				// Two requests for one free name: the unique index decides.
				if ((error as { code?: string }).code === "P2002") {
					return deny(res, 409, "Username already exists");
				}
				throw error;
			}
			rateLimiter.recordAttempt(req.ip!, true, SENSITIVE_SCOPE);
			console.log(`[${new Date()
				.toISOString()}] [${req.ip}] Username changed: ${user.name} -> ${username} (#${user.id})`);
			await notifications.create(user.id, "🔑", "Username changed", `Your username is now ${username}. You sign in with it from now on. If this was not you, change your password and contact staff.`)
				.catch((error: unknown) => console.error("Account change notice failed:", error instanceof Error ? error.message : error));
			return res.json({ success: true, username });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	/** Change the password. Body: { currentPassword, newPassword }. Every other device is signed out. */
	app.post("/me/password", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { currentPassword, newPassword } = req.body ?? {};
			if (typeof newPassword !== "string" || newPassword.length < 8) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "Password must be at least 8 characters long");
			}
			if (Buffer.byteLength(newPassword, "utf8") > MAX_PASSWORD_BYTES) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "Password is too long");
			}
			const user = await confirmPassword(req, res, currentPassword);
			if (!user) {
				return;
			}
			if (!isVerifiedAccount(user) && !await isFormLinked(prisma, user.id)) {
				return deny(res, HTTP_STATUS.FORBIDDEN, NOT_VERIFIED);
			}
			if (newPassword === currentPassword) {
				return deny(res, HTTP_STATUS.BAD_REQUEST, "The new password is the same as the current one");
			}
			const passwordHash = await bcrypt.hash(newPassword, 10);
			await prisma.$transaction([
				prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
				// A reset link asked for before the change must not undo it.
				prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
				// This device stays signed in; every other session ends.
				prisma.session.deleteMany({ where: { userId: user.id, id: { not: req.user!.sessionId } } })
			]);
			rateLimiter.recordAttempt(req.ip!, true, SENSITIVE_SCOPE);
			console.log(`[${new Date()
				.toISOString()}] [${req.ip}] Password changed for ${user.name}#${user.id}`);
			await notifications.create(user.id, "🔑", "Password changed", "Your password was changed and your other devices were signed out. If this was not you, reset your password and contact staff.")
				.catch((error: unknown) => console.error("Account change notice failed:", error instanceof Error ? error.message : error));
			return res.json({ success: true });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.delete("/me/sessions", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await userService.logoutFromAllDevices(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	// Everything the account holds about its owner, as a JSON download.
	// Three tries a day, wrong passwords included, then the password as for deletion.
	app.post("/me/export", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const limit = rateLimiter.checkRateLimit(String(req.user!.id), 3, 24 * 60 * 60 * 1000, "me-export");
			if (!limit.allowed) {
				return res.status(429)
					.json(createErrorResponse("You can download your data three times a day. Try again tomorrow.", 429));
			}
			if (!await confirmPassword(req, res, req.body?.password)) return;
			const data = await buildDataExport(prisma, req.user!.id);
			res.setHeader("Cache-Control", "no-store");
			res.setHeader("Content-Disposition", `attachment; filename="account-${req.user!.id}.json"`);
			return res.json(data);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.delete("/me", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { confirmText, password } = req.body ?? {};
			// The password first: a stolen session must not remove the account.
			if (!await confirmPassword(req, res, password)) {
				return;
			}
			const currentNickname = await userService.getNickname(req.user!.id);
			// An account that never set a nickname confirms with its login name;
			// before this it could not delete itself at all (audit, unlisted).
			if (!currentNickname || confirmText !== currentNickname) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid confirm text", HTTP_STATUS.BAD_REQUEST));
			}
			if (deleteGraceDays() > 0) {
				const deletesAt = await requestAccountDeletion(prisma, req.user!.id);
				return res.json({ success: true, deletesAt: deletesAt.toISOString() });
			}
			const result = await userService.deleteAccount(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});
}
