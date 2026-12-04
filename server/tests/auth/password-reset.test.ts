import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import bcrypt from "bcryptjs";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { encryptEmail, hashEmail, sendPasswordReset } from "../../src/services/account-security.js";
import { discordBot } from "../../src/discord/bot.js";
import { UserRole } from "../../src/types/index.js";
import { uniqueDiscordId, uniqueEmail, uniqueIp, withRateLimit } from "./helpers.js";

async function userWithEmail(verified: boolean, extra: TestUserInput = {}) {
	const user = await createUser(extra);
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: verified }
	});
	return { user, email };
}

async function requestReset(body: object, ip?: string) {
	let req = (await agent()).post("/auth/request-password-reset");
	if (ip) req = req.set("X-Forwarded-For", ip);
	return req.send(body);
}

async function resetPassword(body: object, ip?: string) {
	let req = (await agent()).post("/auth/reset-password");
	if (ip) req = req.set("X-Forwarded-For", ip);
	return req.send(body);
}

const ONE_HOUR = 60 * 60 * 1000;

describe("POST /auth/request-password-reset", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("400 when the email is missing, blank or not a string", async () => {
		for (const body of [{}, { email: "" }, { email: "   " }, { email: 5 }]) {
			const res = await requestReset(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Email address required" });
		}
	});

	it("unknown address: {success:true} and nothing issued", async () => {
		const res = await requestReset({ email: "nobody@example.com" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count()).toBe(0);
	});

	it("disabled account: {success:true}, nothing issued (audit X-1: disabled acts like deleted)", async () => {
		const { user, email } = await userWithEmail(true, { role: UserRole.Disabled });
		const res = await requestReset({ email });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("deleted account: {success:true}, nothing issued", async () => {
		const { user, email } = await userWithEmail(true, { role: UserRole.Deleted });
		const res = await requestReset({ email });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("linked but UNVERIFIED address: {success:true}, no token issued", async () => {
		const { user, email } = await userWithEmail(false);
		const res = await requestReset({ email });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("verified address: {success:true} and a one-hour token; the lookup ignores case and surrounding whitespace", async () => {
		const { user, email } = await userWithEmail(true);
		const before = Date.now();
		const res = await requestReset({ email: `  ${email.toUpperCase()}  ` });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const tokens = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + ONE_HOUR - 1000);
		expect(tokens[0]!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + ONE_HOUR + 1000);
	});

	it("banned accounts may still request a reset (signing in is how they appeal)", async () => {
		const { user, email } = await userWithEmail(true, { banned: true });
		expect((await requestReset({ email })).status).toBe(200);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("a second request within ten minutes answers the uniform success and issues no new token (Batch 3, B2-33)", async () => {
		const { user, email } = await userWithEmail(true);
		expect((await requestReset({ email })).status).toBe(200);
		const again = await requestReset({ email });
		expect(again.status).toBe(200);
		expect(again.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("an admin-issued reset counts as a recent request too: self-serve within ten minutes issues nothing new", async () => {
		const { user, email } = await userWithEmail(true);
		expect(await sendPasswordReset(prisma, user.id, 1)).toEqual({ delivery: "notification" });
		const res = await requestReset({ email });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("once the previous token is older than ten minutes a fresh one replaces it (older rows are deleted first)", async () => {
		const { user, email } = await userWithEmail(true);
		expect((await requestReset({ email })).status).toBe(200);
		const old = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		await prisma.passwordResetToken.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
		expect((await requestReset({ email })).status).toBe(200);
		const tokens = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.id).not.toBe(old.id);
	});

	it("rate limit: the fourth request from one IP inside the window is 429 (Batch 3, BUG-7)", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			// PASSWORD_RESET_RATE_LIMIT_ATTEMPTS is 3.
			for (let i = 0; i < 3; i++) {
				const res = await requestReset({ email: "nobody@example.com" }, ip);
				expect(res.status).toBe(200);
				expect(res.body).toEqual({ success: true });
			}
			const blocked = await requestReset({ email: "nobody@example.com" }, ip);
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many password reset attempts. Please try again later." });
		});
	});
});

describe("POST /auth/request-password-reset by username, and by Discord DM (Batch 4, B-12, owner decision Q8n)", () => {
	/** A running Discord bot whose DMs succeed (or fail); returns the DM spy. */
	function discordUp(delivered = true) {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		return vi.spyOn(discordBot, "sendDM").mockResolvedValue(delivered);
	}

	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function discordUser(extra: TestUserInput = {}) {
		const user = await createUser(extra);
		const discordUserId = uniqueDiscordId();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId } });
		return { user, discordUserId };
	}

	it("400 'Username required' when the username is empty or not a string; the email text stays for a body without either", async () => {
		for (const body of [{ username: "" }, { username: 5 }, { email: "", username: "" }]) {
			const res = await requestReset(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username required" });
		}
		expect((await requestReset({})).body).toEqual({ error: "Email address required" });
	});

	it("a Discord-linked account without an email: {success:true}, a one-hour token, and the link by DM", async () => {
		const sendDM = discordUp();
		const { user, discordUserId } = await discordUser();
		const res = await requestReset({ username: user.name });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(token.expiresAt.getTime() - Date.now()).toBeGreaterThan(ONE_HOUR - 5000);
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(sendDM.mock.calls[0]![0]).toBe(discordUserId);
		expect(sendDM.mock.calls[0]![1]).toContain(`(${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id})`);
		// The DM link redeems like an emailed one.
		expect((await resetPassword({ token: token.id, password: "brand-new-pass" })).status).toBe(200);
	});

	it("the name lookup ignores case, like /login", async () => {
		const sendDM = discordUp();
		const { user } = await discordUser();
		expect((await requestReset({ username: user.name.toUpperCase() })).body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
		expect(sendDM).toHaveBeenCalledTimes(1);
	});

	it("an UNVERIFIED address does not block the DM: the link goes to Discord, never to that inbox", async () => {
		const sendDM = discordUp();
		const { user, discordUserId } = await discordUser();
		const email = uniqueEmail();
		await prisma.user.update({ where: { id: user.id }, data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: false } });
		expect((await requestReset({ email })).body).toEqual({ success: true });
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(sendDM.mock.calls[0]![0]).toBe(discordUserId);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("a verified address and a Discord link without SMTP: the DM carries the link (email wins only when SMTP can send it)", async () => {
		const sendDM = discordUp();
		const { user, discordUserId } = await discordUser();
		const email = uniqueEmail();
		await prisma.user.update({ where: { id: user.id }, data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: true } });
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(sendDM.mock.calls[0]![0]).toBe(discordUserId);
		expect(log.mock.calls.flat().join("\n")).not.toContain("/login/set-password");
	});

	it("dev without SMTP: when the DM fails, the link of a verified address still goes to the dev log", async () => {
		discordUp(false);
		const { user } = await discordUser();
		const email = uniqueEmail();
		await prisma.user.update({ where: { id: user.id }, data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: true } });
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect((await requestReset({ email })).body).toEqual({ success: true });
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(log).toHaveBeenCalledWith(`[AccountSecurity] SMTP not configured — reset link for user ${user.id}: ${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id}`);
	});

	it("without a running Discord bot a Discord-only account gets nothing: {success:true}, no token", async () => {
		const sendDM = vi.spyOn(discordBot, "sendDM");
		const { user } = await discordUser();
		expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
		expect(sendDM).not.toHaveBeenCalled();
	});

	it("a DM that fails still answers {success:true}; the unsent token keeps the ten-minute cooldown", async () => {
		const sendDM = discordUp(false);
		const { user } = await discordUser();
		expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
		expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		expect(sendDM).toHaveBeenCalledTimes(1);
	});

	it("a second request within ten minutes sends no second DM", async () => {
		const sendDM = discordUp();
		const { user } = await discordUser();
		for (let i = 0; i < 2; i++) {
			expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		}
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("unknown, over-long, disabled and deleted names: {success:true}, no token, no DM", async () => {
		const sendDM = discordUp();
		const disabled = await discordUser({ role: UserRole.Disabled });
		const deleted = await discordUser({ role: UserRole.Deleted });
		for (const username of ["no_such_player", "x".repeat(33), disabled.user.name, deleted.user.name]) {
			const res = await requestReset({ username });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true });
		}
		expect(await prisma.passwordResetToken.count({ where: { userId: { in: [disabled.user.id, deleted.user.id] } } })).toBe(0);
		expect(sendDM).not.toHaveBeenCalled();
	});

	it("a banned account may request by name too (it signs in to appeal)", async () => {
		const sendDM = discordUp();
		const { user } = await discordUser({ banned: true });
		expect((await requestReset({ username: user.name })).body).toEqual({ success: true });
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
	});

	it("when both are sent the email decides: the name is ignored", async () => {
		const sendDM = discordUp();
		const { user } = await discordUser();
		expect((await requestReset({ email: "nobody@example.com", username: user.name })).body).toEqual({ success: true });
		expect(sendDM).not.toHaveBeenCalled();
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("rate limit: name requests count against the same per-IP limit (the fourth is 429)", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			for (let i = 0; i < 3; i++) {
				expect((await requestReset({ username: "no_such_player" }, ip)).status).toBe(200);
			}
			const blocked = await requestReset({ username: "no_such_player" }, ip);
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many password reset attempts. Please try again later." });
		});
	});
});

describe("POST /auth/reset-password", () => {
	async function issuedToken(userInput: TestUserInput = {}, expiresAt = new Date(Date.now() + ONE_HOUR)) {
		const { user } = await userWithEmail(true, userInput);
		const token = await prisma.passwordResetToken.create({ data: { userId: user.id, expiresAt } });
		return { user, token };
	}

	it("400 when token or password is missing", async () => {
		for (const body of [{}, { token: "x" }, { password: "longenough" }, { token: "", password: "longenough" }]) {
			const res = await resetPassword(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Token and password required" });
		}
	});

	it("400 when the password is shorter than 8 characters", async () => {
		const res = await resetPassword({ token: "whatever", password: "1234567" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Password must be at least 8 characters long" });
	});

	it("400 'Invalid or expired reset token' for an unknown token", async () => {
		const res = await resetPassword({ token: "00000000-0000-4000-8000-000000000000", password: "longenough" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid or expired reset token" });
	});

	it("400 for an expired token — the row is left in place", async () => {
		const { token } = await issuedToken({}, new Date(Date.now() - 1000));
		const res = await resetPassword({ token: token.id, password: "longenough" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid or expired reset token" });
		expect(await prisma.passwordResetToken.count({ where: { id: token.id } })).toBe(1);
	});

	it("400 'User not found' when the token points at a vanished account", async () => {
		const token = await prisma.passwordResetToken.create({ data: { userId: 99_999_999, expiresAt: new Date(Date.now() + ONE_HOUR) } });
		const res = await resetPassword({ token: token.id, password: "longenough" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "User not found" });
	});

	it("403 for a disabled account, with its own text (audit X-1)", async () => {
		const { token } = await issuedToken({ role: UserRole.Disabled });
		const res = await resetPassword({ token: token.id, password: "longenough" });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({
			error: "Your account has been disabled. If you believe this is a mistake, please contact the admin for assistance."
		});
	});

	it("403 for a deleted account", async () => {
		const { token } = await issuedToken({ role: UserRole.Deleted });
		const res = await resetPassword({ token: token.id, password: "longenough" });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({
			error: "Your account has been deleted. If you believe this is a mistake, please contact the admin for assistance."
		});
	});

	it("a banned account redeems its token: it may sign in and appeal (Batch 4, B-12, owner decision Q8n; it was 403 'You have been banned.')", async () => {
		const { user, token } = await issuedToken({ banned: true });
		await prisma.user.update({ where: { id: user.id }, data: { suspensionReason: "griefing" } });
		const res = await resetPassword({ token: token.id, password: "brand-new-pass" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count({ where: { id: token.id } })).toBe(0);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(await bcrypt.compare("brand-new-pass", row.passwordHash)).toBe(true);
		// The ban itself stays.
		expect(row).toMatchObject({ banned: true, suspensionReason: "griefing" });
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: "brand-new-pass" })).status).toBe(200);
	});

	it("success: password replaced, token consumed, every existing session revoked", async () => {
		const { user, email } = await userWithEmail(true);
		const a = await agent();
		await login(a, user.name, user.password);
		expect((await requestReset({ email })).status).toBe(200);
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });

		const res = await resetPassword({ token: token.id, password: "brand-new-pass" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });

		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
		expect((await a.get("/me")).status).toBe(401);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: user.password })).status).toBe(401);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: "brand-new-pass" })).status).toBe(200);
		// The consumed token cannot be replayed.
		expect((await resetPassword({ token: token.id, password: "another-pass" })).status).toBe(400);
	});

	it("rate limit (ENABLE_RATE_LIMIT=true): invalid tokens count, so the fourth attempt from one IP is 429", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			for (let i = 0; i < 3; i++) {
				const res = await resetPassword({ token: "00000000-0000-4000-8000-00000000000" + i, password: "longenough" }, ip);
				expect(res.status).toBe(400);
			}
			const blocked = await resetPassword({ token: "00000000-0000-4000-8000-000000000009", password: "longenough" }, ip);
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many password reset attempts. Please try again later." });
		});
	});

	it("the password-length check runs BEFORE the limiter, so short passwords never count against the IP", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			for (let i = 0; i < 6; i++) {
				expect((await resetPassword({ token: "whatever", password: "short" }, ip)).status).toBe(400);
			}
			const res = await resetPassword({ token: "00000000-0000-4000-8000-000000000000", password: "longenough" }, ip);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid or expired reset token" });
		});
	});

	it("a successful reset credits one attempt back to the IP", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			const { token } = await issuedToken();
			for (let i = 0; i < 2; i++) {
				expect((await resetPassword({ token: "00000000-0000-4000-8000-00000000000" + i, password: "longenough" }, ip)).status).toBe(400);
			}
			expect((await resetPassword({ token: token.id, password: "brand-new-pass" }, ip)).status).toBe(200); // 3rd check, credited back
			expect((await resetPassword({ token: "00000000-0000-4000-8000-000000000008", password: "longenough" }, ip)).status).toBe(400); // 3rd counted
			expect((await resetPassword({ token: "00000000-0000-4000-8000-000000000009", password: "longenough" }, ip)).status).toBe(429); // 4th
		});
	});
});
