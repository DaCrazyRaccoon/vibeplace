import { App } from "@tinyhttp/app";
import { SESSION_COOKIE } from "../config/session-cookie.js";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { JWT_SECRET } from "../config/auth.js";
import { envNumber } from "../config/env.js";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import jwt from "jsonwebtoken";
import { COOLDOWN_MS, OFFENSIVE_USERNAME, UserService } from "../services/user.js";
import { AuthenticatedRequest, BanReason, UserRole } from "../types/index.js";
import { VPN_BLOCKED_CODE, VPN_BLOCKED_MESSAGE } from "../utils/response.js";
import { cancelAccountDeletion } from "../services/account-deletion.js";
import { AuthService, AuthToken } from "../services/auth.js";
import { rateLimiter, rateLimitKey } from "../services/rate-limiter.js";
import { generateRecoveryCode, normalizeRecoveryCode } from "../utils/recovery-code.js";
import { isBlockedRole } from "../utils/roles.js";
import {
	antibotEnabled,
	canonicalEmailTaken,
	ensureDeviceId,
	HUMAN_CHECK_FAILED,
	ipv6Prefix48,
	markVerified,
	recordSignup,
	turnstileConfigured,
	verifyTurnstile
} from "../services/antibot.js";
import {
	emailCryptoConfigured,
	emailDeliveryAvailable,
	encryptEmail,
	hashEmail,
	isDisposableEmail,
	isValidEmail,
	maybeSendSecurityNudge,
	sendEmailVerification,
	sendSelfServeReset,
	signupEmailRequired
} from "../services/account-security.js";

// Minimum 1: "0" keeps meaning the default, as with the old parseInt(x) || default (audit R-54).
const LOGIN_RATE_LIMIT_ATTEMPTS = envNumber("LOGIN_RATE_LIMIT_ATTEMPTS", 5, 1);
const LOGIN_RATE_LIMIT_MS = envNumber("LOGIN_RATE_LIMIT_MS", 300_000, 1);
const SIGNUP_RATE_LIMIT_ATTEMPTS = envNumber("SIGNUP_RATE_LIMIT_ATTEMPTS", 2, 1);
const SIGNUP_RATE_LIMIT_MS = envNumber("SIGNUP_RATE_LIMIT_MS", 3_600_000, 1);
const PASSWORD_RESET_RATE_LIMIT_ATTEMPTS = envNumber("PASSWORD_RESET_RATE_LIMIT_ATTEMPTS", 3, 1);
const PASSWORD_RESET_RATE_LIMIT_MS = envNumber("PASSWORD_RESET_RATE_LIMIT_MS", 600_000, 1);
/** Anti-bot: signups per IPv6 /48 in the signup window. */
const SIGNUP_48_ATTEMPTS = envNumber("ANTIBOT_SIGNUP_48_ATTEMPTS", 6, 1);

/**
 * Longest name /login and the reset request look up (audit X-6). Signup
 * allows 16 characters; the Batch 6 dedupe gave some old accounts a numbered
 * suffix ("name_2"). 32 keeps every stored name; a longer one is answered
 * without a database lookup.
 */
const MAX_LOGIN_NAME_LENGTH = 32;

/** Per-account login lock (audit X-9): 10 failed sign-ins in 15 minutes answer 429. */
const LOGIN_FAILURES_PER_ACCOUNT = 10;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_SCOPE = "login-account";

const TOO_MANY_ATTEMPTS = "Too many attempts. Please try again later.";
const INVALID_CREDENTIALS = "Invalid username or password";

const userService = new UserService(prisma);
const authService = new AuthService(prisma);

// TODO: Refactor into service

/**
 * Session cookie. `Secure` is added in production only so plain-http dev
 * and preview setups keep working (audit B2-37).
 */
function sessionCookie(token: string): string {
	const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : "";
	return `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; Max-Age=${30 * 24 * 60 * 60}; SameSite=Lax${secure}`;
}

/** The 403 text for an account that cannot sign in (audit X-1: "disabled" acts like "deleted"). */
function blockedRoleMessage(role: string): string {
	return role === UserRole.Disabled
		? "Your account has been disabled. If you believe this is a mistake, please contact the admin for assistance."
		: "Your account has been deleted. If you believe this is a mistake, please contact the admin for assistance.";
}

/**
 * Key of the per-account failure counter: the account id when the name
 * exists, else the name folded roughly like the case- and accent-insensitive
 * column collation. Unknown names lock too, with the same answer, so the lock
 * does not tell a known name from an unknown one.
 */
function loginFailureKey(username: string, userId: number | undefined): string {
	if (userId !== undefined) {
		return `id:${userId}`;
	}
	return `name:${username.normalize("NFKD")
		.replaceAll(/\p{M}/gu, "")
		.toLowerCase()
		.trimEnd()}`;
}

/**
 * Networks (rateLimitKey: the address, or the /64 for IPv6) that recently
 * signed in to each account. The per-account lock does not apply to them, so
 * strangers failing on purpose cannot lock the owner out (audit 2026-12 #4);
 * guesses from other networks stay locked. In memory: a restart forgets it,
 * which only means the lock applies again until the next successful login.
 */
/** bcrypt hash of a random string, compared against for unknown names. */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(Math.random()
	.toString(36), 10);

const TRUSTED_NETWORKS_PER_ACCOUNT = 5;
const TRUSTED_ACCOUNTS_MAX = 50_000;
const trustedLoginNetworks = new Map<number, string[]>();

function rememberLoginNetwork(userId: number, ip: string): void {
	const network = rateLimitKey(ip);
	const known = (trustedLoginNetworks.get(userId) ?? []).filter(n => n !== network);
	known.push(network);
	trustedLoginNetworks.delete(userId); // re-insert: Map order = least recently used first
	trustedLoginNetworks.set(userId, known.slice(-TRUSTED_NETWORKS_PER_ACCOUNT));
	if (trustedLoginNetworks.size > TRUSTED_ACCOUNTS_MAX) {
		const oldest = trustedLoginNetworks.keys()
			.next().value;
		if (oldest !== undefined) trustedLoginNetworks.delete(oldest);
	}
}

function isTrustedLoginNetwork(user: { id: number; lastIP: string | null } | null, ip: string): boolean {
	if (!user) return false;
	const network = rateLimitKey(ip);
	if (user.lastIP && rateLimitKey(user.lastIP) === network) return true;
	return trustedLoginNetworks.get(user.id)
		?.includes(network) ?? false;
}

/** Youngest age allowed to hold an account. */
export const MINIMUM_AGE = 13;

export default function (app: App) {
	app.post("/login", async (req, res) => {
		try {
			const { username, password } = req.body ?? {};

			if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
				return res.status(400)
					.json({ error: "Username and password required" });
			}

			// Rate limiting
			const rateLimit = rateLimiter.checkRateLimit(req.ip!, LOGIN_RATE_LIMIT_ATTEMPTS, LOGIN_RATE_LIMIT_MS, "login");
			if (!rateLimit.allowed) {
				const timestamp = new Date()
					.toISOString();
				console.log(`[${timestamp}] Rate limit exceeded for IP ${req.ip}`);
				return res.status(429)
					.json({ error: TOO_MANY_ATTEMPTS });
			}

			// Human check (Turnstile, when configured), before any lookup or
			// bcrypt. Cloudflare not answering lets the login through (logged):
			// an outage must not lock every player out.
			let humanChecked = false;
			if (turnstileConfigured()) {
				const check = await verifyTurnstile(req.body?.turnstileToken, req.ip);
				humanChecked = check === "ok";
				if (check === "invalid") {
					return res.status(400)
						.json({ error: HUMAN_CHECK_FAILED, code: "turnstile" });
				}
				if (check === "unavailable") {
					console.warn(`[antibot] login from ${req.ip} passed without Cloudflare (siteverify unavailable)`);
				}
			}

			// No stored name is this long: the wrong-password answer, without a
			// lookup (audit X-6).
			if (username.length > MAX_LOGIN_NAME_LENGTH) {
				return res.status(401)
					.json({ error: INVALID_CREDENTIALS });
			}

			// No offensive-name check here (audit B-25, owner decision Q8p): it
			// runs at /register. At login it locked existing accounts out.

			const user = await prisma.user.findUnique({
				where: { name: username }
			});

			// Per-account lock, checked before bcrypt and with the IP limiter's
			// answer; the right password is refused too while it holds (audit X-9).
			// Networks the owner used before are exempt (see trustedLoginNetworks).
			const failureKey = loginFailureKey(username, user?.id);
			if (!isTrustedLoginNetwork(user, req.ip!)
				&& rateLimiter.isLocked(failureKey, LOGIN_FAILURES_PER_ACCOUNT, LOGIN_FAILURE_SCOPE)) {
				console.log(`[${new Date()
					.toISOString()}] Login lock for ${failureKey} (request from ${req.ip})`);
				return res.status(429)
					.json({ error: TOO_MANY_ATTEMPTS });
			}

			if (!user) {
				// Same bcrypt cost as a known name, so timing does not tell
				// which login names exist (audit 2026-12 #5).
				await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
				rateLimiter.recordAttempt(req.ip!, false, "login");
				rateLimiter.recordFailure(failureKey, LOGIN_FAILURE_WINDOW_MS, LOGIN_FAILURE_SCOPE);
				return res.status(401)
					.json({ error: INVALID_CREDENTIALS });
			}

			const passwordValid = await bcrypt.compare(password, user.passwordHash ?? "");
			if (!passwordValid) {
				rateLimiter.recordAttempt(req.ip!, false, "login");
				rateLimiter.recordFailure(failureKey, LOGIN_FAILURE_WINDOW_MS, LOGIN_FAILURE_SCOPE);
				return res.status(401)
					.json({ error: INVALID_CREDENTIALS });
			}

			if (isBlockedRole(user.role)) {
				return res.status(403)
					.json({ error: blockedRoleMessage(user.role) });
			}

			// Banned users MAY sign in: they see their suspension state and can
			// appeal on the website (/appeal).

			// Signing in during the grace period keeps the account.
			await cancelAccountDeletion(prisma, user.id);

			const session = await prisma.session.create({
				data: {
					userId: user.id,
					expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
				}
			});

			// Read the account again AFTER the session exists (audit X-1). The
			// row above was read before bcrypt (tens of ms), and an account
			// deletion or a password reset removes only the sessions that exist
			// when it runs. A change that runs after the insert removes the new
			// session itself; a change that ran before it shows here, and the
			// new session is dropped.
			const current = await prisma.user.findUnique({
				where: { id: user.id },
				select: { role: true, passwordHash: true }
			});
			if (!current || isBlockedRole(current.role) || current.passwordHash !== user.passwordHash) {
				await prisma.session.deleteMany({ where: { id: session.id } });
				return current && isBlockedRole(current.role)
					? res.status(403)
						.json({ error: blockedRoleMessage(current.role) })
					: res.status(401)
						.json({ error: INVALID_CREDENTIALS });
			}

			rateLimiter.clearFailures(failureKey, LOGIN_FAILURE_SCOPE);
			if (req.ip) {
				rememberLoginNetwork(user.id, req.ip);
				await userService.setLastIP(user.id, req.ip);
			}

			// One-time nudge: accounts without a recovery channel are told to
			// link an email or Discord (fire-and-forget).
			void maybeSendSecurityNudge(prisma, user.id)
				.catch(() => {
					// Fire and forget: a failed nudge must not block the login.
				});

			const authToken: AuthToken = {
				userId: user.id,
				sessionId: session.id,
				role: current.role as UserRole,
				iss: "openplace",
				exp: Math.floor(session.expiresAt.getTime() / 1000),
				iat: Math.floor(Date.now() / 1000)
			};
			const token = jwt.sign(authToken, JWT_SECRET!);

			ensureDeviceId(req, res, [sessionCookie(token)]);
			// Only a real pass counts for the paint step-up (not an outage pass).
			if (humanChecked) markVerified(user.id);
			rateLimiter.recordAttempt(req.ip!, true, "login");
			const date = new Date();
			console.log(`[${date.toISOString()}] [${req.ip}] ${user.name}#${user.id} logged in`);
			return res.json({ success: true });
		} catch (error) {
			console.error("Login error:", error);
			return res.status(500)
				.json({ error: "Internal Server Error" });
		}
	});

	app.post("/register", async (req, res) => {
		try {
			const { username, password } = req.body ?? {};
			const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";

			if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
				return res.status(400)
					.json({ error: "Username and password required" });
			}

			// Same floor as /auth/reset-password (audit B2-32).
			if (password.length < 8) {
				return res.status(400)
					.json({ error: "Password must be at least 8 characters long" });
			}

			// Creating an account means agreeing to the community rules —
			// enforced server-side, not just a frontend checkbox.
			if (req.body?.rulesAccepted !== true) {
				return res.status(400)
					.json({ error: "You must agree to the community rules to create an account" });
			}

			// The minimum age is confirmed by the person signing up, and checked
			// here too so no other client can skip it. No birth date is stored.
			if (req.body?.ageConfirmed !== true) {
				return res.status(400)
					.json({ error: `You must be ${MINIMUM_AGE} or older to create an account` });
			}

			// A valid email is part of signup now (verification + password
			// resets + the recovery-code backup all ride on it). Servers
			// without EMAIL_ENCRYPTION_KEY can't store addresses — they skip
			// the requirement rather than brick registration entirely.
			if (signupEmailRequired()) {
				if (email === "" || !isValidEmail(email)) {
					return res.status(400)
						.json({ error: "A valid email address is required" });
				}
				if (isDisposableEmail(email)) {
					return res.status(400)
						.json({ error: "Temporary email services can't be used to sign up" });
				}
			}

			// Rate limiting
			const rateLimit = rateLimiter.checkRateLimit(req.ip!, SIGNUP_RATE_LIMIT_ATTEMPTS, SIGNUP_RATE_LIMIT_MS, "signup");
			if (!rateLimit.allowed) {
				const timestamp = new Date()
					.toISOString();
				console.log(`[${timestamp}] Rate limit exceeded for IP ${req.ip}`);
				return res.status(429)
					.json({ error: "Too many attempts. Please try again later." });
			}
			// Anti-bot: an IPv6 customer often holds a /48 (65,536 /64s), so the
			// /64 limit above alone lets one person rotate addresses.
			const prefix48 = antibotEnabled() ? ipv6Prefix48(req.ip!) : null;
			if (prefix48 && !rateLimiter.checkRateLimit(prefix48, SIGNUP_48_ATTEMPTS, SIGNUP_RATE_LIMIT_MS, "signup48").allowed) {
				console.log(`[${new Date()
					.toISOString()}] Signup limit exceeded for ${prefix48}`);
				return res.status(429)
					.json({ error: "Too many attempts. Please try again later." });
			}

			if (!UserService.isValidUsername(username)) {
				return res.status(400)
					.json({ error: "Username must be between 3 and 16 characters and cannot contain special characters." });
			}

			// The offensive-name check (the matcher /login used before, audit
			// B-25, owner decision Q8p), before the account exists.
			if (!UserService.isAcceptableUsername(username)) {
				return res.status(400)
					.json({ error: OFFENSIVE_USERNAME });
			}

			const existingUser = await prisma.user.findUnique({
				where: { name: username }
			});

			if (existingUser) {
				return res.status(400)
					.json({ error: "Username already exists" });
			}

			const emailHash = signupEmailRequired() ? hashEmail(email) : null;
			if (emailHash) {
				const emailTaken = await prisma.user.findFirst({
					where: { emailHash },
					select: { id: true }
				});
				// The same inbox under another spelling (Gmail dots, +tags) is
				// the same address (anti-bot on only).
				if (emailTaken || await canonicalEmailTaken(prisma, email)) {
					return res.status(409)
						.json({ error: "This email address is already linked to another account" });
				}
			}

			let country = req.get("cf-ipcountry") as string ?? null;
			if (!(/^[A-Z]{2}$/).test(country)) {
				country = "US";
			}

			const ban = await authService.getBan({ ip: req.ip!, country });
			if (ban) {
				console.log(`Banned IP ${req.ip} attempted to register as ${username}`);
				if (ban.reason === BanReason.IPList) {
					return res.status(403)
						.json({ error: VPN_BLOCKED_MESSAGE, code: VPN_BLOCKED_CODE, status: 403 });
				}
				const reason = authService.messageForBanReason(ban.reason);
				return res.status(403)
					.json({ error: `You have been banned. Reason: ${reason}` });
			}

			// Human check (Turnstile, when configured), after the cheap checks so
			// a typo does not spend the one-use token. Signup FAILS CLOSED: if
			// Cloudflare does not answer, no account is made.
			if (turnstileConfigured()) {
				const check = await verifyTurnstile(req.body?.turnstileToken, req.ip);
				if (check !== "ok") {
					return res.status(check === "invalid" ? 400 : 503)
						.json({
							error: check === "invalid" ? HUMAN_CHECK_FAILED : "The human check is not available right now. Please try again in a few minutes.",
							code: "turnstile"
						});
				}
			}

			const passwordHash = await bcrypt.hash(password, 10);
			// Account-recovery secret: shown to the player exactly ONCE in the
			// registration response; only the bcrypt hash is stored. Admins
			// later verify a supplied code to prove account ownership.
			const recoveryCode = generateRecoveryCode();
			const recoveryCodeHash = await bcrypt.hash(normalizeRecoveryCode(recoveryCode), 10);
			// Encrypted copy (same AES scheme as linked emails) so a backup
			// can be mailed once the player verifies their address.
			const recoveryCodeEnc = emailCryptoConfigured() ? encryptEmail(recoveryCode) : null;
			// One index read instead of counting every account (audit P-49).
			const firstUser = (await prisma.user.findFirst({
				where: {
					id: { gte: 0 }
				},
				select: { id: true }
			})) === null;

			const user = await prisma.user.create({
				data: {
					name: username,
					nickname: username,
					passwordHash,
					recoveryCodeHash,
					recoveryCodeEnc,
					...(emailHash ? { email: encryptEmail(email), emailHash } : {}),
					registrationIP: req.ip!,
					lastIP: req.ip!,
					country,
					role: firstUser ? "admin" : "user",
					droplets: 1000,
					currentCharges: 20,
					maxCharges: 20,
					chargesCooldownMs: COOLDOWN_MS,
					pixelsPainted: 0,
					level: 1,
					extraColorsBitmap: 0,
					equippedFlag: 0,
					chargesLastUpdatedAt: new Date()
				}
			})
				.catch((error: unknown) => {
				// Two registrations of one name in the same instant: the unique
				// key on User.name decides (audit D1); the loser gets the same
				// answer as the pre-check above.
					if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
					throw error;
				});
			if (!user) {
				return res.status(400)
					.json({ error: "Username already exists" });
			}

			const session = await prisma.session.create({
				data: {
					userId: user.id,
					expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
				}
			});

			const authToken: AuthToken = {
				userId: user.id,
				sessionId: session.id,
				role: user.role as UserRole,
				iss: "openplace",
				exp: Math.floor(session.expiresAt.getTime() / 1000),
				iat: Math.floor(Date.now() / 1000)
			};
			const token = jwt.sign(authToken, JWT_SECRET!);

			const deviceId = ensureDeviceId(req, res, [sessionCookie(token)]);
			await recordSignup(prisma, { userId: user.id, ip: req.ip, deviceId, email: emailHash ? email : null });
			if (turnstileConfigured()) markVerified(user.id);
			// Kick off click-link verification for the signup address — once
			// verified it unlocks password resets and the recovery-code backup.
			// Production without SMTP sends nothing (audit X-14).
			if (emailHash && emailDeliveryAvailable()) {
				void sendEmailVerification(prisma, user.id)
					.catch(error =>
						console.error("Signup verification email failed:", error));
			}

			// A new account keeps its attempt (audit X-8): the old success
			// credit made SIGNUP_RATE_LIMIT_ATTEMPTS unreachable for successful
			// signups, as BUG-7 found for the reset request.
			const date = new Date();
			console.log(`[${date.toISOString()}] [${req.ip}] registered with ${user.name}#${user.id}!`);
			return res.json({ success: true, recoveryCode });
		} catch (error) {
			console.error("Registration error:", error);
			return res.status(500)
				.json({ error: "Internal Server Error" });
		}
	});

	app.post("/auth/logout", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			// deleteMany: a parallel logout of the same session may have removed
			// the row already; that is a success, not a P2025 500 (audit B-19).
			if (req.user?.sessionId) {
				await prisma.session.deleteMany({
					where: { id: req.user.sessionId }
				});
			}

			res.setHeader("Set-Cookie", [
				`${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`
			]);
			const name = await userService.getUserName(req.user!.id) ?? `user:${req.user!.id}`;
			const date = new Date();
			console.log(`[${date.toISOString()}] [${req.ip}] ${name}#${req.user!.id} logged out`);
			return res.json({ success: true });
		} catch (error) {
			console.error("Logout error:", error);
			return res.status(500)
				.json({ error: "Internal Server Error" });
		}
	});

	app.post("/auth/request-password-reset", async (req, res) => {
		try {
			const body: Record<string, unknown> = typeof req.body === "object" && req.body !== null ? req.body : {};
			const email = typeof body["email"] === "string" ? body["email"].trim() : "";
			// The legacy request names the account (upstream and frontend2,
			// audit B-12/B-13, owner decision Q8n). The address wins when both
			// are sent.
			const username = email === "" && typeof body["username"] === "string" ? body["username"] : "";

			if (email === "" && username === "") {
				return res.status(400)
					.json({ error: body["username"] === undefined ? "Email address required" : "Username required" });
			}

			// Counted, never credited back (audit BUG-7): the old success credit
			// right after the check made the limit unreachable.
			const rateLimit = rateLimiter.checkRateLimit(req.ip!, PASSWORD_RESET_RATE_LIMIT_ATTEMPTS, PASSWORD_RESET_RATE_LIMIT_MS, "reset-request");
			if (!rateLimit.allowed) {
				return res.status(429)
					.json({ error: "Too many password reset attempts. Please try again later." });
			}

			// Lookup by EMAIL (deterministic hash) or by login name. Every
			// outcome below answers {success:true} so the form can't be used to
			// probe which addresses or names have accounts, or which channel
			// they have.
			let user: { id: number; name: string; role: string } | null = null;
			const select = { id: true, name: true, role: true } as const;
			if (email !== "") {
				if (!emailCryptoConfigured()) {
					return res.json({ success: true });
				}
				user = await prisma.user.findFirst({
					where: { emailHash: hashEmail(email) },
					select
				});
			} else if (username.length <= MAX_LOGIN_NAME_LENGTH) {
				user = await prisma.user.findUnique({
					where: { name: username },
					select
				});
			}
			// Banned users may still reset — signing in is how they appeal.
			if (!user || isBlockedRole(user.role)) {
				return res.json({ success: true });
			}

			const recentToken = await prisma.passwordResetToken.findFirst({
				where: {
					userId: user.id,
					createdAt: {
						gte: new Date(Date.now() - 10 * 60 * 1000)
					}
				}
			});
			// Same uniform answer as an unknown address (audit B2-33): a 429 here
			// told the caller that the address has an account.
			if (recentToken) {
				return res.json({ success: true });
			}

			// A VERIFIED address, else a DM to the linked Discord account; an
			// account with neither silently gets nothing.
			await sendSelfServeReset(prisma, user.id);
			console.log(`[${new Date()
				.toISOString()}] [${req.ip}] Password reset requested for ${user.name}#${user.id}`);

			return res.json({ success: true });
		} catch (error) {
			console.error("Password reset request error:", error);
			return res.status(500)
				.json({ error: "Internal Server Error" });
		}
	});

	app.post("/auth/reset-password", async (req, res) => {
		try {
			const { token, password } = req.body ?? {};

			if (typeof token !== "string" || typeof password !== "string" || !token || !password) {
				return res.status(400)
					.json({ error: "Token and password required" });
			}

			if (password.length < 8) {
				return res.status(400)
					.json({ error: "Password must be at least 8 characters long" });
			}

			const rateLimit = rateLimiter.checkRateLimit(req.ip!, PASSWORD_RESET_RATE_LIMIT_ATTEMPTS, PASSWORD_RESET_RATE_LIMIT_MS, "reset");
			if (!rateLimit.allowed) {
				return res.status(429)
					.json({ error: "Too many password reset attempts. Please try again later." });
			}

			const resetToken = await prisma.passwordResetToken.findUnique({
				where: { id: token }
			});

			if (!resetToken || resetToken.expiresAt < new Date()) {
				rateLimiter.recordAttempt(req.ip!, false, "reset");
				return res.status(400)
					.json({ error: "Invalid or expired reset token" });
			}

			const user = await prisma.user.findUnique({
				where: { id: resetToken.userId },
				select: {
					id: true,
					name: true,
					role: true
				}
			});

			if (!user) {
				return res.status(400)
					.json({ error: "User not found" });
			}

			if (isBlockedRole(user.role)) {
				return res.status(403)
					.json({ error: blockedRoleMessage(user.role) });
			}

			// A banned account may reset its password (audit B-12, owner
			// decision Q8n): it may sign in and appeal (see /login).

			const passwordHash = await bcrypt.hash(password, 10);

			await prisma.$transaction([
				prisma.user.update({
					where: { id: user.id },
					data: { passwordHash }
				}),
				prisma.passwordResetToken.delete({
					where: { id: token }
				}),
				prisma.session.deleteMany({
					where: { userId: user.id }
				})
			]);

			rateLimiter.recordAttempt(req.ip!, true, "reset");
			console.log(`[${new Date()
				.toISOString()}] [${req.ip}] Password reset completed for ${user.name}#${user.id}`);

			return res.json({ success: true });
		} catch (error) {
			console.error("Password reset error:", error);
			return res.status(500)
				.json({ error: "Internal Server Error" });
		}
	});
}
