import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import {
	decryptEmail,
	emailCryptoConfigured,
	encryptEmail,
	encryptLegacyEmails,
	hashEmail,
	isDisposableEmail,
	isValidEmail,
	maybeSendSecurityNudge,
	normalizeEmail,
	sendEmailVerification,
	sendPasswordReset,
	sendRecoveryCodeCopy,
	sendSelfServeReset,
	verifyEmailToken
} from "../../src/services/account-security.js";
import { discordBot } from "../../src/discord/bot.js";
import { eventually, uniqueDiscordId, uniqueEmail } from "./helpers.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function userWithEmail(verified: boolean) {
	const user = await createUser();
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: verified }
	});
	return { user, email };
}

describe("normalizeEmail / isValidEmail / isDisposableEmail", () => {
	it("normalizeEmail trims and lower-cases", () => {
		expect(normalizeEmail("  Foo@Example.COM ")).toBe("foo@example.com");
	});

	it("isValidEmail wants local@domain.tld with a 2+ char TLD, a 64-char local part, a 255-char domain and 320 chars overall", () => {
		expect(isValidEmail("a@b.co")).toBe(true);
		expect(isValidEmail(`${"x".repeat(64)}@b.co`)).toBe(true);
		expect(isValidEmail(`a@${"x".repeat(255)}.co`)).toBe(true);
		for (const bad of ["a@b.c", "a@b", "a b@c.de", "@b.cd", "a@.cd", "", `${"x".repeat(65)}@b.co`, `a@${"x".repeat(256)}.co`, `a@b.${"x".repeat(320)}`]) {
			expect(isValidEmail(bad)).toBe(false);
		}
	});

	it("isValidEmail checks the length before the regex: a 10 MB dotted string is refused at once (Batch 2, X-6)", () => {
		// The regex backtracks on this shape (about 0.3 s per MB before the fix).
		const hostile = `a@${".".repeat(10 * 1024 * 1024)} `;
		const started = performance.now();
		expect(isValidEmail(hostile)).toBe(false);
		expect(performance.now() - started).toBeLessThan(50);
		expect(isValidEmail(`${"x".repeat(64)}@${"y".repeat(252)}.co`)).toBe(true); // 320 characters
		expect(isValidEmail(`${"x".repeat(64)}@${"y".repeat(253)}.co`)).toBe(false); // 321 characters
		expect(isValidEmail(5 as unknown as string)).toBe(false);
		expect(isValidEmail(["a@b.co"] as unknown as string)).toBe(false);
	});

	it("isDisposableEmail matches the bundled blocklist, its subdomains and any letter case; non-addresses are not disposable", () => {
		expect(isDisposableEmail("a@10minutemail.com")).toBe(true);
		expect(isDisposableEmail("a@sub.10minutemail.com")).toBe(true);
		expect(isDisposableEmail("A@10MinuteMail.COM")).toBe(true);
		expect(isDisposableEmail("a@gmail.com")).toBe(false);
		expect(isDisposableEmail("no-domain")).toBe(false);
	});

	it("emailCryptoConfigured is true with a 16+ character key", () => {
		expect(emailCryptoConfigured()).toBe(true);
	});
});

describe("encryptEmail / decryptEmail / hashEmail", () => {
	it("produces enc:v1:<iv>:<tag>:<ciphertext> with a 12-byte IV and a 16-byte tag, and decrypts to the NORMALISED input", () => {
		const stored = encryptEmail("  Foo@Example.COM ");
		const parts = stored.split(":");
		expect(parts).toHaveLength(5);
		expect(parts.slice(0, 2)).toEqual(["enc", "v1"]);
		expect(Buffer.from(parts[2]!, "base64")).toHaveLength(12);
		expect(Buffer.from(parts[3]!, "base64")).toHaveLength(16);
		expect(decryptEmail(stored)).toBe("foo@example.com");
	});

	it("uses a fresh IV every time: two encryptions of one address differ but both decrypt", () => {
		const a = encryptEmail("same@example.com");
		const b = encryptEmail("same@example.com");
		expect(a).not.toBe(b);
		expect(a.split(":")[2]).not.toBe(b.split(":")[2]);
		expect(decryptEmail(a)).toBe("same@example.com");
		expect(decryptEmail(b)).toBe("same@example.com");
	});

	it("detects tampering with the ciphertext, the tag or the IV: returns null and logs", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const stored = encryptEmail("victim@example.com");
			const parts = stored.split(":");
			const flip = (index: number) => {
				const copy = [...parts];
				const value = copy[index]!;
				copy[index] = (value.startsWith("A") ? "B" : "A") + value.slice(1);
				return copy.join(":");
			};
			expect(decryptEmail(flip(4))).toBeNull();
			expect(decryptEmail(flip(3))).toBeNull();
			expect(decryptEmail(flip(2))).toBeNull();
			expect(decryptEmail("enc:v1:garbage")).toBeNull();
			expect(spy).toHaveBeenCalledTimes(4);
		} finally {
			spy.mockRestore();
		}
	});

	it("passes legacy plaintext through untouched and maps null/empty to null", () => {
		expect(decryptEmail("legacy@example.com")).toBe("legacy@example.com");
		expect(decryptEmail(null)).toBeNull();
		expect(decryptEmail("")).toBeNull();
	});

	it("hashEmail is a deterministic 64-hex HMAC of the normalised address", () => {
		expect(hashEmail("A@b.c")).toMatch(/^[0-9a-f]{64}$/);
		expect(hashEmail("A@b.c")).toBe(hashEmail(" a@B.C "));
		expect(hashEmail("a@b.c")).not.toBe(hashEmail("a@b.d"));
	});


	it("a blank address round-trips to an empty string (not null); a ciphertext missing its data part decrypts to null", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const stored = encryptEmail("   ");
			expect(stored).toMatch(/^enc:v1:[^:]+:[^:]+:$/);
			expect(decryptEmail(stored)).toBe("");
			expect(decryptEmail("enc:v1:aGVsbG8=:d29ybGQ=")).toBeNull();
			expect(spy).toHaveBeenCalledTimes(1);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("sendSelfServeReset", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("returns false and issues nothing for an unknown user, no email, or an unverified email", async () => {
		expect(await sendSelfServeReset(prisma, 99_999_999)).toBe(false);
		const bare = await createUser();
		expect(await sendSelfServeReset(prisma, bare.id)).toBe(false);
		const { user } = await userWithEmail(false);
		expect(await sendSelfServeReset(prisma, user.id)).toBe(false);
		expect(await prisma.passwordResetToken.count()).toBe(0);
	});

	it("returns true and issues a one-hour token for a verified email; a repeat replaces the earlier token", async () => {
		const { user } = await userWithEmail(true);
		expect(await sendSelfServeReset(prisma, user.id)).toBe(true);
		const first = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(first.expiresAt.getTime() - Date.now()).toBeGreaterThan(HOUR - 5000);
		expect(first.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(HOUR);
		expect(await sendSelfServeReset(prisma, user.id)).toBe(true);
		const tokens = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.id).not.toBe(first.id);
	});

	it("without SMTP the reset link goes to the server log only — no notification, no email", async () => {
		const { user } = await userWithEmail(true);
		const spy = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			expect(await sendSelfServeReset(prisma, user.id)).toBe(true);
			const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
			expect(spy).toHaveBeenCalledWith(
				`[AccountSecurity] SMTP not configured — reset link for user ${user.id}: ${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id}`
			);
		} finally {
			spy.mockRestore();
		}
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});
});

describe("sendSelfServeReset by Discord DM (Batch 4, B-12, owner decision Q8n)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function discordOnlyUser() {
		const user = await createUser();
		const discordUserId = uniqueDiscordId();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId } });
		return { user, discordUserId };
	}

	it("no verified email but a linked Discord and a running bot: the link goes by DM, true", async () => {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		const sendDM = vi.spyOn(discordBot, "sendDM").mockResolvedValue(true);
		const { user, discordUserId } = await discordOnlyUser();
		expect(await sendSelfServeReset(prisma, user.id)).toBe(true);
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(sendDM).toHaveBeenCalledWith(discordUserId, expect.stringContaining(`[Reset your password](${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id})`));
		expect(sendDM.mock.calls[0]![1]).toContain("The link expires in 1 hour.");
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a linked Discord without a running bot is no channel: false and no token", async () => {
		const sendDM = vi.spyOn(discordBot, "sendDM");
		const { user } = await discordOnlyUser();
		expect(await sendSelfServeReset(prisma, user.id)).toBe(false);
		expect(sendDM).not.toHaveBeenCalled();
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a failed DM returns false; the unsent token stays for the cooldown", async () => {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		vi.spyOn(discordBot, "sendDM").mockResolvedValue(false);
		const { user } = await discordOnlyUser();
		expect(await sendSelfServeReset(prisma, user.id)).toBe(false);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("the admin-initiated reset still reports delivery 'discord' through the shared channel code", async () => {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		const sendDM = vi.spyOn(discordBot, "sendDM").mockResolvedValue(true);
		const { user } = await discordOnlyUser();
		expect(await sendPasswordReset(prisma, user.id, 1)).toEqual({ delivery: "discord" });
		expect(sendDM.mock.calls[0]![1]).toContain("An administrator sent you a password reset link");
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Password reset link" } })).toBe(0);
	});
});

describe("sendPasswordReset (admin-initiated)", () => {
	it("throws for an unknown user", async () => {
		await expect(sendPasswordReset(prisma, 99_999_999, 1)).rejects.toThrow("User not found");
	});

	it("with no channel it falls back to a moderation notification carrying the link (delivery 'notification', no url) and logs the action", async () => {
		const actor = await createUser();
		const { user } = await userWithEmail(true); // verified but SMTP is not configured
		const result = await sendPasswordReset(prisma, user.id, actor.id);
		expect(result).toEqual({ delivery: "notification" });
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		const note = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Password reset link" } });
		expect(note.icon).toBe("moderation");
		expect(note.sendingUserId).toBe(actor.id);
		expect(note.message).toContain(`${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id}`);
		const log = await eventually(async () => {
			const row = await prisma.moderationLog.findFirst({ where: { action: "password-reset", targetUserId: user.id } });
			expect(row).not.toBeNull();
			return row!;
		});
		expect(log.actorId).toBe(actor.id);
		expect(JSON.parse(log.details)).toEqual({ delivery: "notification" });
	});

	it("with a linked Discord account but no configured bot it falls back to the in-app notification (Batch 3, BUG-25)", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: uniqueDiscordId() } });
		const result = await sendPasswordReset(prisma, user.id, 1);
		expect(result).toEqual({ delivery: "notification" });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Password reset link" } })).toBe(1);
	});
});

describe("sendEmailVerification / verifyEmailToken", () => {
	it("throws 'No email to verify' for an unknown user or an account without an address", async () => {
		await expect(sendEmailVerification(prisma, 99_999_999)).rejects.toThrow("No email to verify");
		const bare = await createUser();
		await expect(sendEmailVerification(prisma, bare.id)).rejects.toThrow("No email to verify");
	});

	it("reports delivery 'email' and issues nothing when the address is already verified", async () => {
		const { user } = await userWithEmail(true);
		expect(await sendEmailVerification(prisma, user.id)).toEqual({ delivery: "email" });
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("issues a 24 h token (replacing older ones) and, without SMTP, an info notification with the link", async () => {
		const { user } = await userWithEmail(false);
		const stale = await prisma.emailVerificationToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + DAY) } });
		expect(await sendEmailVerification(prisma, user.id)).toEqual({ delivery: "notification" });
		const tokens = await prisma.emailVerificationToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.id).not.toBe(stale.id);
		expect(tokens[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(DAY - 5000);
		const note = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Verify your email address" } });
		expect(note.icon).toBe("info");
		expect(note.message).toContain(`/verify-email?token=${tokens[0]!.id}`);
	});

	it("without SMTP the verification link is also written to the server log", async () => {
		const { user } = await userWithEmail(false);
		const spy = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			await sendEmailVerification(prisma, user.id);
			const token = await prisma.emailVerificationToken.findFirstOrThrow({ where: { userId: user.id } });
			expect(spy).toHaveBeenCalledWith(
				`[AccountSecurity] SMTP not configured — verification link for user ${user.id}: ${process.env["EXTERNAL_URL"]}/verify-email?token=${token.id}`
			);
		} finally {
			spy.mockRestore();
		}
	});

	it("verifyEmailToken: false for unknown or expired tokens; true flips emailVerified and clears the user's tokens", async () => {
		expect(await verifyEmailToken(prisma, "00000000-0000-4000-8000-000000000000")).toBe(false);
		const { user } = await userWithEmail(false);
		const expired = await prisma.emailVerificationToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() - 1) } });
		expect(await verifyEmailToken(prisma, expired.id)).toBe(false);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified).toBe(false);
		const live = await prisma.emailVerificationToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + DAY) } });
		expect(await verifyEmailToken(prisma, live.id)).toBe(true);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified).toBe(true);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
	});
});

describe("sendRecoveryCodeCopy", () => {
	it("does nothing without a verified email or without a stored code", async () => {
		const { user: unverified } = await userWithEmail(false);
		await prisma.user.update({ where: { id: unverified.id }, data: { recoveryCodeEnc: encryptEmail("ABCD-EFGH-JKMN-PQRS") } });
		await sendRecoveryCodeCopy(prisma, unverified.id);
		const { user: noCode } = await userWithEmail(true);
		await sendRecoveryCodeCopy(prisma, noCode.id);
		await sendRecoveryCodeCopy(prisma, 99_999_999);
		expect(await prisma.notification.count({ where: { userId: { in: [unverified.id, noCode.id] } } })).toBe(0);
	});

	it("without SMTP it sends a notification WITHOUT the code (Batch 3, BUG-11)", async () => {
		const { user } = await userWithEmail(true);
		await prisma.user.update({ where: { id: user.id }, data: { recoveryCodeEnc: encryptEmail("ABCD-EFGH-JKMN-PQRS") } });
		await sendRecoveryCodeCopy(prisma, user.id);
		const note = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Your account recovery code" } });
		expect(note.icon).toBe("info");
		expect(note.sendingUserId).toBe(user.id);
		expect(note.message).not.toContain("ABCD-EFGH-JKMN-PQRS");
		expect(note.message).not.toContain("abcd-efgh-jkmn-pqrs");
		expect(note.message).toContain("NEVER share it with anyone");
	});
});

describe("maybeSendSecurityNudge", () => {
	it("warns an account without a verified email exactly once", async () => {
		const user = await createUser();
		await maybeSendSecurityNudge(prisma, user.id);
		await maybeSendSecurityNudge(prisma, user.id);
		const notes = await prisma.notification.findMany({ where: { userId: user.id } });
		expect(notes).toHaveLength(1);
		expect(notes[0]).toMatchObject({ icon: "warning", title: "Verify your email", sendingUserId: user.id });
	});

	it("also warns an account whose email is not verified, or that only has Discord", async () => {
		const { user: unverified } = await userWithEmail(false);
		await maybeSendSecurityNudge(prisma, unverified.id);
		const withDiscord = await createUser();
		await prisma.user.update({ where: { id: withDiscord.id }, data: { discordUserId: uniqueDiscordId() } });
		await maybeSendSecurityNudge(prisma, withDiscord.id);
		expect(await prisma.notification.count({ where: { userId: { in: [unverified.id, withDiscord.id] }, title: "Verify your email" } })).toBe(2);
	});

	it("skips accounts with a verified email, and unknown users", async () => {
		const { user: verified } = await userWithEmail(true);
		await maybeSendSecurityNudge(prisma, verified.id);
		await maybeSendSecurityNudge(prisma, 99_999_999);
		expect(await prisma.notification.count({ where: { userId: verified.id } })).toBe(0);
	});
});

describe("encryptLegacyEmails", () => {
	it("encrypts plaintext rows in place (adding the hash) and leaves encrypted and empty rows alone", async () => {
		const legacy = await createUser();
		await prisma.user.update({ where: { id: legacy.id }, data: { email: "Legacy@Example.com" } });
		const { user: modern } = await userWithEmail(true);
		const modernBefore = await prisma.user.findUniqueOrThrow({ where: { id: modern.id } });
		const bare = await createUser();

		await encryptLegacyEmails(prisma);

		const migrated = await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } });
		expect(migrated.email).toMatch(/^enc:v1:/);
		expect(decryptEmail(migrated.email)).toBe("legacy@example.com");
		expect(migrated.emailHash).toBe(hashEmail("Legacy@Example.com"));
		const modernAfter = await prisma.user.findUniqueOrThrow({ where: { id: modern.id } });
		expect(modernAfter.email).toBe(modernBefore.email);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: bare.id } })).email).toBeNull();
	});
});
