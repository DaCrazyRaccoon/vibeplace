import { PrismaClient } from "@prisma/client";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from "node:crypto";
import { NotificationService } from "./notification.js";
import { discordBot } from "../discord/bot.js";
import { logModAction } from "./moderation-log.js";
import { DISPOSABLE_EMAIL_DOMAINS } from "../data/disposable-email-domains.js";
import { brandName, envNumber } from "../config/env.js";
import { isRefreshedDisposableDomain } from "./disposable-domains.js";

/**
 * Account security — encrypted email linking + layered password-reset
 * delivery.
 *
 * Emails are encrypted AT REST with AES-256-GCM (random IV per value) so a
 * database leak exposes no addresses. Because ciphertexts aren't comparable,
 * a deterministic HMAC-SHA256 of the normalised address is stored alongside
 * (`emailHash`, unique) for duplicate checks and lookups. Both keys derive
 * from the EMAIL_ENCRYPTION_KEY env var — set it to a long random secret and
 * NEVER change it once emails exist (old values would become undecryptable).
 */

const RAW_KEY = process.env["EMAIL_ENCRYPTION_KEY"] ?? "";

export function emailCryptoConfigured(): boolean {
	return RAW_KEY.length >= 16;
}

/**
 * EMAIL_ENABLED=false: a server without email. Signup asks for no address, an
 * account is not linked by email and no mail goes out. Unset = on.
 */
export function emailEnabled(): boolean {
	return process.env["EMAIL_ENABLED"]?.trim()
		.toLowerCase() !== "false";
}

/** Signup asks for an address: email is on and can be stored. */
export function signupEmailRequired(): boolean {
	return emailEnabled() && emailCryptoConfigured();
}

let cachedKeys: { enc: Buffer; mac: Buffer } | null = null;

function keys(): { enc: Buffer; mac: Buffer } {
	// scrypt stretches the env secret into independent cipher + MAC keys.
	// RAW_KEY is fixed for the process lifetime, so derive once: each
	// derivation costs ~50 ms of blocked event loop (audit P4).
	if (cachedKeys) return cachedKeys;
	const enc = scryptSync(RAW_KEY, "openplace-email-enc", 32);
	const mac = scryptSync(RAW_KEY, "openplace-email-mac", 32);
	cachedKeys = { enc, mac };
	return cachedKeys;
}

export function normalizeEmail(email: string): string {
	return email.trim()
		.toLowerCase();
}

export function isValidEmail(email: string): boolean {
	// Length first (audit X-6): the regex backtracks on long dotted input
	// (about 0.3 s per MB), so it only ever sees at most 320 characters.
	return typeof email === "string" && email.length <= 320 && /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email);
}

/**
 * True for temp-mail.org-style throwaway providers: the bundled blocklist
 * plus the weekly refreshed one (services/disposable-domains.ts).
 * Subdomains of a blocked domain are blocked too.
 */
export function isDisposableEmail(email: string): boolean {
	const domain = normalizeEmail(email)
		.split("@")[1] ?? "";
	const parts = domain.split(".");
	for (let i = 0; i < parts.length - 1; i++) {
		const name = parts.slice(i)
			.join(".");
		if (DISPOSABLE_EMAIL_DOMAINS.has(name) || isRefreshedDisposableDomain(name)) return true;
	}
	return false;
}

/** AES-256-GCM, format enc:v1:<iv>:<tag>:<ciphertext> (base64 parts). */
export function encryptEmail(email: string): string {
	const { enc } = keys();
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", enc, iv);
	const ciphertext = Buffer.concat([cipher.update(normalizeEmail(email), "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptEmail(stored: string | null): string | null {
	if (!stored) return null;
	if (!stored.startsWith("enc:v1:")) return stored; // legacy plaintext
	try {
		// The two leading parts are the "enc:v1:" marker.
		const [ivB64, tagB64, dataB64] = stored.split(":")
			.slice(2);
		const { enc } = keys();
		const decipher = createDecipheriv("aes-256-gcm", enc, Buffer.from(ivB64!, "base64"));
		decipher.setAuthTag(Buffer.from(tagB64!, "base64"));
		return Buffer.concat([decipher.update(Buffer.from(dataB64!, "base64")), decipher.final()])
			.toString("utf8");
	} catch (error) {
		console.error("[AccountSecurity] email decrypt failed:", error);
		return null;
	}
}

/** Deterministic lookup hash of the normalised address. */
export function hashEmail(email: string): string {
	const { mac } = keys();
	return createHmac("sha256", mac)
		.update(normalizeEmail(email))
		.digest("hex");
}

/**
 * The same cipher as encryptEmail, without the normalisation: the sweep keeps
 * the exact text an upstream email had (LegacyEmailOriginal) for the way back
 * to upstream (scripts/return-to-upstream.ts, audit D-4). decryptEmail reads it.
 */
function encryptExactText(text: string): string {
	const { enc } = keys();
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", enc, iv);
	const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

function isUniqueViolation(error: unknown): boolean {
	return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

export interface LegacyEmailSweepResult {
	/** Rows that now hold ciphertext and a lookup hash. */
	encrypted: number;
	/** Ids of the rows left as they were (still plaintext), each logged. */
	skipped: number[];
}

/**
 * One-time boot sweep: encrypt any legacy plaintext emails in place so a
 * fresh deploy of this patch leaves no readable addresses behind.
 *
 * It never throws, so the server always starts (audit D-6): a row that
 * cannot take its hash stays as it is, its user id goes to the log, and the
 * sweep continues. The usual case is P2002 on User_emailHash_key: upstream
 * kept `Alice@example.com` and ` alice@example.com` apart, but both
 * normalise to one address. The next start tries such a row again.
 *
 * When the stored text differs from the normalised address, its exact text
 * goes to LegacyEmailOriginal (encrypted), in the same transaction.
 */
export async function encryptLegacyEmails(prisma: PrismaClient, log: Pick<Console, "error"> = console): Promise<LegacyEmailSweepResult> {
	const result: LegacyEmailSweepResult = { encrypted: 0, skipped: [] };
	if (!emailCryptoConfigured()) return result;
	let rows: { id: number; email: string | null; updatedAt: Date }[];
	try {
		rows = await prisma.user.findMany({
			where: { email: { not: null } },
			select: { id: true, email: true, updatedAt: true }
		});
	} catch (error) {
		log.error("[AccountSecurity] legacy email sweep skipped: the accounts could not be read:", error);
		return result;
	}
	for (const row of rows) {
		if (!row.email || row.email.startsWith("enc:v1:")) continue;
		const original = row.email;
		try {
			await prisma.$transaction([
				prisma.user.update({
					where: { id: row.id },
					// A change of storage format, not of the account: updatedAt keeps its value.
					data: { email: encryptEmail(original), emailHash: hashEmail(original), updatedAt: row.updatedAt }
				}),
				...(original === normalizeEmail(original)
					? []
					: [prisma.legacyEmailOriginal.upsert({
							where: { userId: row.id },
							create: { userId: row.id, email: encryptExactText(original) },
							update: { email: encryptExactText(original) }
						})])
			]);
			result.encrypted++;
		} catch (error) {
			result.skipped.push(row.id);
			if (isUniqueViolation(error)) {
				log.error(`[AccountSecurity] legacy email of user ${row.id} left as plaintext: its normalised address belongs to another account already (P2002)`);
			} else {
				log.error(`[AccountSecurity] legacy email of user ${row.id} left as plaintext:`, error);
			}
		}
	}
	if (result.encrypted > 0) console.log(`[AccountSecurity] encrypted ${result.encrypted} legacy plaintext email(s)`);
	return result;
}

/* ------------------------------------------------------------------ */
/* Password reset delivery                                            */
/* ------------------------------------------------------------------ */

export type ResetDelivery = "email" | "discord" | "notification" | "manual";

async function issueResetToken(prisma: PrismaClient, userId: number): Promise<string> {
	await prisma.passwordResetToken.deleteMany({ where: { userId } });
	const token = await prisma.passwordResetToken.create({
		data: { userId, expiresAt: new Date(Date.now() + 60 * 60 * 1000) }
	});
	return `${process.env["EXTERNAL_URL"] ?? ""}/login/set-password?token=${token.id}`;
}

/** The one gate of every mail: SMTP is set up and email is not turned off. */
export function smtpConfigured(): boolean {
	return emailEnabled() && Boolean(process.env["SMTP_HOST"]);
}

/** Read on every call, so a test can switch it (audit X-14). */
function isProduction(): boolean {
	return process.env["NODE_ENV"] === "production";
}

/**
 * True when a verification or reset link can reach its owner. Production
 * without SMTP has no such channel: the in-app and log fallbacks cannot prove
 * inbox ownership and put takeover links in the wrong places (audit X-14,
 * owner decision Q8h). Dev and test keep the fallbacks.
 */
export function emailDeliveryAvailable(): boolean {
	return emailEnabled() && (smtpConfigured() || !isProduction());
}

export const EMAIL_DELIVERY_UNAVAILABLE = "Email delivery is not available";

/** Production could not send a token by email and uses no fallback (audit X-14). Routes answer 503. */
export class EmailDeliveryUnavailableError extends Error {
	constructor() {
		super(EMAIL_DELIVERY_UNAVAILABLE);
		this.name = "EmailDeliveryUnavailableError";
	}
}

/** Dev/test only: production never writes a token URL to the log (audit X-14). */
function logDevLink(message: string): void {
	if (!isProduction()) {
		console.log(message);
	}
}

/** The account fields the reset channels need. */
interface ResetRecipient {
	/** Login name: the reset mail states it, which is how a forgotten username is recovered. */
	name: string;
	email: string | null;
	emailVerified: boolean;
	discordUserId: string | null;
}

/**
 * Sends a reset link by Discord DM. True only when the DM went out (audit
 * BUG-25). The DM text holds the link, so a failure logs the error text only
 * (audit X-14).
 */
async function sendResetDM(discordUserId: string, message: string): Promise<boolean> {
	try {
		return await discordBot.sendDM(discordUserId, message);
	} catch (error) {
		console.error("[AccountSecurity] reset DM failed:", error instanceof Error ? error.message : "unknown error");
		return false;
	}
}

/**
 * The direct channels of a reset link, in order: the VERIFIED email (when
 * SMTP is set up), then a DM to the linked Discord account. Returns the
 * channel that took the link, or null. Shared by the admin-initiated and the
 * self-service reset (audit B-12). A reset link never goes to an unverified
 * inbox: it may be mistyped or not the player's.
 */
async function deliverResetLink(user: ResetRecipient, url: string, discordMessage: string): Promise<"email" | "discord" | null> {
	const email = user.emailVerified ? decryptEmail(user.email) : null;
	if (smtpConfigured() && email && (await sendResetEmail(email, url, user.name))) {
		return "email";
	}
	if (user.discordUserId && (await sendResetDM(user.discordUserId, discordMessage))) {
		return "discord";
	}
	return null;
}

/** The DM of a self-service reset (the upstream text, plus the expiry). */
function selfServeResetDM(url: string): string {
	return `### Password Reset Requested\n\nA password reset was requested for your ${brandName()} account. If you requested this, click this link to reset your password:\n\n[Reset your password](${url})\n\n*The link expires in 1 hour. Wasn't you? You can safely ignore this message.*`;
}

/**
 * Self-service "forgot password" (owner decision Q8n, audit B-12). The link
 * goes to the account's VERIFIED email, or else by DM to the linked Discord
 * account (the upstream channel). Returns true when a channel took the link.
 *
 * No token is issued when the account has no usable channel: no verified
 * address that email can reach and no linked Discord with a running bot.
 * Production without SMTP has no email channel (audit X-14), but a Discord DM
 * is still allowed there: it is not an email. The link never goes to the log
 * in production; dev without SMTP logs the link of a verified address.
 * A token whose send failed stays: it keeps the ten-minute cooldown, and
 * nobody has it.
 */
export async function sendSelfServeReset(prisma: PrismaClient, userId: number): Promise<boolean> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { name: true, email: true, emailVerified: true, discordUserId: true }
	});
	if (!user) return false;
	const hasEmail = user.emailVerified && decryptEmail(user.email) !== null && emailDeliveryAvailable();
	const hasDiscord = user.discordUserId !== null && discordBot.isConfigured;
	if (!hasEmail && !hasDiscord) return false;

	const url = await issueResetToken(prisma, userId);
	if (await deliverResetLink(user, url, selfServeResetDM(url))) {
		return true;
	}
	if (hasEmail && !smtpConfigured()) {
		// Dev fallback — the player is locked out, so an in-app notification
		// would be useless; production must set SMTP_HOST.
		logDevLink(`[AccountSecurity] SMTP not configured — reset link for user ${userId}: ${url}`);
		return true;
	}
	return false;
}

interface Mailer {
	sendMail(options: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

let mailer: Promise<Mailer> | null = null;

/**
 * One nodemailer transport per process (audit S12: three copies of the
 * setup, a new transport per email). nodemailer is loaded on first use, so
 * a server without SMTP never imports it. A failed load or setup is not
 * kept: the next send tries again (audit B-36; before, email stayed off
 * until a restart).
 */
function getMailer(): Promise<Mailer> {
	if (!mailer) {
		const attempt = import("nodemailer").then(nodemailer => nodemailer.createTransport({
			host: process.env["SMTP_HOST"],
			port: envNumber("SMTP_PORT", 587, 1),
			secure: process.env["SMTP_SECURE"] === "1",
			...(process.env["SMTP_USER"]
				? { auth: { user: process.env["SMTP_USER"], pass: process.env["SMTP_PASS"] ?? "" } }
				: {})
		}) as Mailer);
		mailer = attempt;
		attempt.catch(() => {
			if (mailer === attempt) {
				mailer = null;
			}
		});
	}
	return mailer;
}

async function sendResetEmail(to: string, url: string, name: string): Promise<boolean> {
	try {
		const transport = await getMailer();
		await transport.sendMail({
			from: process.env["SMTP_FROM"] ?? "openplace <no-reply@openplace.live>",
			to,
			subject: `Reset your ${brandName()} password`,
			text: `A password reset was requested for your ${brandName()} account.\n\nUsername: ${name}\n\nReset your password: ${url}\n\nThe link expires in 1 hour. If this wasn't you, you can safely ignore this message.`
		});
		return true;
	} catch (error) {
		console.error("[AccountSecurity] reset email send failed:", error);
		return false;
	}
}

/**
 * Admin-initiated password reset. Delivery tries, in order: the verified
 * email (when SMTP is configured), a DM to the linked Discord account, an
 * in-app notification carrying the link (dev and test only; never in
 * production, audit X-14), and finally hands the link back to the admin to
 * share manually.
 */
export async function sendPasswordReset(
	prisma: PrismaClient,
	userId: number,
	actorId: number
): Promise<{ delivery: ResetDelivery; url?: string }> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { id: true, name: true, email: true, emailVerified: true, discordUserId: true }
	});
	if (!user) throw new Error("User not found");

	const url = await issueResetToken(prisma, userId);
	// Reset links only go to VERIFIED addresses — an unverified (possibly
	// mistyped or unowned) inbox must never receive account-takeover links.
	// "discord" only when the DM went out (audit BUG-25).
	let delivery: ResetDelivery = await deliverResetLink(
		user,
		url,
		`### Password Reset\n\nAn administrator sent you a password reset link for your ${brandName()} account:\n\n[Reset your password](${url})\n\n*The link expires in 1 hour.*`
	) ?? "manual";
	// Production never puts the link in an in-app notification, with or
	// without SMTP (audit X-14): the admin gets it back to pass on instead.
	if (delivery === "manual" && !isProduction()) {
		try {
			const notifications = new NotificationService(prisma);
			await notifications.create(
				userId,
				"moderation",
				"Password reset link",
				`An administrator issued a password reset link for your account. Open it while signed in on this device: ${url} (expires in 1 hour).`,
				actorId
			);
			delivery = "notification";
		} catch (error) {
			console.error("[AccountSecurity] reset notification failed:", error);
		}
	}

	void logModAction(prisma, {
		actorId,
		action: "password-reset",
		targetUserId: userId,
		details: { delivery }
	});
	// The manual link is only surfaced to the admin when no channel worked.
	return delivery === "manual" ? { delivery, url } : { delivery };
}

/* ------------------------------------------------------------------ */
/* Email verification                                                 */
/* ------------------------------------------------------------------ */

export type VerificationDelivery = "email" | "notification";

async function sendVerificationMail(to: string, url: string): Promise<boolean> {
	try {
		const transport = await getMailer();
		await transport.sendMail({
			from: process.env["SMTP_FROM"] ?? "openplace <no-reply@openplace.live>",
			to,
			subject: `Verify your ${brandName()} email address`,
			text: `This address was linked to a ${brandName()} account.\n\nConfirm it belongs to you: ${url}\n\nThe link expires in 24 hours. If this wasn't you, ignore this message and the address will stay unverified.`
		});
		return true;
	} catch (error) {
		console.error("[AccountSecurity] verification email send failed:", error);
		return false;
	}
}

/**
 * Send (or resend) the email-verification link for the user's stored
 * address. With SMTP configured the link goes to the ADDRESS (proving
 * ownership); without SMTP (dev) it falls back to an in-app notification.
 * Production has no fallback (audit X-14): without SMTP it issues no token,
 * and after a failed send it delivers nothing; both throw
 * EmailDeliveryUnavailableError.
 */
export async function sendEmailVerification(
	prisma: PrismaClient,
	userId: number
): Promise<{ delivery: VerificationDelivery }> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { id: true, email: true, emailVerified: true }
	});
	if (!user || !user.email) throw new Error("No email to verify");
	if (user.emailVerified) return { delivery: "email" };
	if (!emailDeliveryAvailable()) throw new EmailDeliveryUnavailableError();

	await prisma.emailVerificationToken.deleteMany({ where: { userId } });
	const token = await prisma.emailVerificationToken.create({
		data: { userId, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) }
	});
	const url = `${process.env["EXTERNAL_URL"] ?? ""}/verify-email?token=${token.id}`;

	const email = decryptEmail(user.email);
	if (smtpConfigured() && email && (await sendVerificationMail(email, url))) {
		return { delivery: "email" };
	}
	// The unsent token stays: it keeps the resend cooldown, and nobody has it.
	if (isProduction()) throw new EmailDeliveryUnavailableError();
	// Dev fallback — SMTP missing. This cannot prove inbox ownership, so
	// production must set SMTP_HOST; see DEPLOYMENT.md (frontend repository).
	logDevLink(`[AccountSecurity] SMTP not configured — verification link for user ${userId}: ${url}`);
	const notifications = new NotificationService(prisma);
	await notifications.create(
		userId,
		"info",
		"Verify your email address",
		`Email delivery is not configured on this server, so here is your verification link: ${url} (expires in 24 hours).`,
		userId
	);
	return { delivery: "notification" };
}

/** Redeem a verification token. Returns true when the email became verified. */
export async function verifyEmailToken(prisma: PrismaClient, tokenId: string): Promise<boolean> {
	const token = await prisma.emailVerificationToken.findUnique({ where: { id: tokenId } });
	if (!token || token.expiresAt < new Date()) return false;
	await prisma.user.update({ where: { id: token.userId }, data: { emailVerified: true } });
	await prisma.emailVerificationToken.deleteMany({ where: { userId: token.userId } });
	// A verified inbox is a safe place for a backup of the account-recovery
	// code — send one in the background (never blocks verification).
	void sendRecoveryCodeCopy(prisma, token.userId)
		.catch(error =>
			console.error("[AccountSecurity] recovery-code copy failed:", error));
	return true;
}

const recoveryMailWarning = () =>
	"Keep this code somewhere safe and NEVER share it with anyone. " +
	`${brandName()} staff may ask you for it in a support ticket to verify that the account is yours — ` +
	"but never in public channels.";

async function sendRecoveryCodeMail(to: string, code: string): Promise<boolean> {
	try {
		const transport = await getMailer();
		await transport.sendMail({
			from: process.env["SMTP_FROM"] ?? "openplace <no-reply@openplace.live>",
			to,
			subject: `Your ${brandName()} account recovery code`,
			text: `You verified this address for your ${brandName()} account, so here is a backup copy of your account recovery code:\n\n${code}\n\n${recoveryMailWarning()}`
		});
		return true;
	} catch (error) {
		console.error("[AccountSecurity] recovery-code email send failed:", error);
		return false;
	}
}

/**
 * Mail the player a backup copy of their recovery code (stored encrypted
 * at registration). Runs after email verification; without SMTP (dev) it
 * falls back to an in-app notification.
 */
export async function sendRecoveryCodeCopy(prisma: PrismaClient, userId: number): Promise<void> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { email: true, emailVerified: true, recoveryCodeEnc: true }
	});
	if (!user?.emailVerified || !user.recoveryCodeEnc) return;
	// encryptEmail lowercases its input (address normalization) — the code
	// alphabet is all-uppercase, so uppercasing restores it exactly.
	const code = decryptEmail(user.recoveryCodeEnc)
		?.toUpperCase();
	if (!code) return;
	const email = decryptEmail(user.email);
	if (smtpConfigured() && email && (await sendRecoveryCodeMail(email, code))) return;
	// Without SMTP the code is NOT copied into a notification (audit BUG-11):
	// Notification.message is plaintext, which defeated hash-only storage.
	const notifications = new NotificationService(prisma);
	await notifications.create(
		userId,
		"info",
		"Your account recovery code",
		"Email delivery is not configured on this server, so no backup copy of your recovery code was sent. " +
		"Keep the code you were shown at signup somewhere safe and NEVER share it with anyone.",
		userId
	);
}

/* ------------------------------------------------------------------ */
/* Security nudge                                                     */
/* ------------------------------------------------------------------ */

export const NUDGE_TITLE = "Verify your email";
export const NUDGE_MESSAGE = "Add and verify an email in Account settings. It is the only way to reset a forgotten password yourself.";

/**
 * One-time login nudge for accounts without a VERIFIED email (none, or one
 * never confirmed): only a verified address can take a reset link. Deduped
 * by notification title.
 */
export async function maybeSendSecurityNudge(prisma: PrismaClient, userId: number): Promise<void> {
	try {
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: { emailVerified: true }
		});
		if (!user || user.emailVerified) return;
		const existing = await prisma.notification.findFirst({
			where: { userId, title: NUDGE_TITLE },
			select: { id: true }
		});
		if (existing) return;
		const notifications = new NotificationService(prisma);
		await notifications.create(
			userId,
			"warning",
			NUDGE_TITLE,
			NUDGE_MESSAGE,
			userId
		);
	} catch (error) {
		console.error("[AccountSecurity] security nudge failed:", error);
	}
}
