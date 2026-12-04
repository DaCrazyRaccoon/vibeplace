import { createServer, type AddressInfo } from "node:net";
import { format } from "node:util";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import {
	EMAIL_DELIVERY_UNAVAILABLE,
	EmailDeliveryUnavailableError,
	emailDeliveryAvailable,
	encryptEmail,
	hashEmail,
	sendEmailVerification,
	sendPasswordReset,
	sendSelfServeReset
} from "../../src/services/account-security.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { agent } from "../helpers/app.js";
import { discordBot } from "../../src/discord/bot.js";
import { UserRole } from "../../src/types/index.js";
import { loggedIn, uniqueDiscordId, uniqueEmail } from "./helpers.js";

/**
 * Batch 2, X-14 (owner decision Q8h): in production without SMTP no
 * verification or reset token goes through the in-app notification fallback,
 * an SMTP send failure in production does not fall back either, and no token
 * URL reaches the log. NODE_ENV is read on every call, so each test switches
 * it around the action only (the session cookie is issued outside production).
 */

const UNAVAILABLE = { error: "Email delivery is not available", status: 503 };

async function inProduction<T>(fn: () => Promise<T>): Promise<T> {
	const previous = process.env["NODE_ENV"];
	process.env["NODE_ENV"] = "production";
	try {
		return await fn();
	} finally {
		process.env["NODE_ENV"] = previous;
	}
}

/** Every console line written while `fn` runs. */
async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
	const lines: string[] = [];
	const spies = (["log", "info", "warn", "error", "debug"] as const).map(level =>
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			lines.push(format(...args));
		}));
	try {
		const result = await fn();
		return { result, lines };
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
}

/** Notifications that carry a token link (the login nudge "Verify your email" carries none). */
async function tokenNotifications(userId: number): Promise<number> {
	return prisma.notification.count({ where: { userId, message: { contains: "token=" } } });
}

function expectNoTokenUrl(lines: string[]): void {
	for (const line of lines) {
		expect(line).not.toContain("token=");
		expect(line).not.toContain("/verify-email");
		expect(line).not.toContain("/set-password");
	}
}

async function userWithEmail(verified: boolean) {
	const user = await createUser();
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: verified }
	});
	return { user, email };
}

/** A local port with nothing listening: every SMTP connection is refused. */
async function closedPort(): Promise<number> {
	const server = createServer();
	await new Promise<void>(resolve => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	await new Promise<void>(resolve => {
		server.close(() => {
			resolve();
		});
	});
	return port;
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

afterEach(() => {
	delete process.env["SMTP_HOST"];
	delete process.env["SMTP_PORT"];
});

describe("emailDeliveryAvailable", () => {
	it("is false only in production without SMTP", async () => {
		expect(emailDeliveryAvailable()).toBe(true);
		expect(await inProduction(async () => emailDeliveryAvailable())).toBe(false);
		process.env["SMTP_HOST"] = "127.0.0.1";
		expect(await inProduction(async () => emailDeliveryAvailable())).toBe(true);
		expect(EMAIL_DELIVERY_UNAVAILABLE).toBe(UNAVAILABLE.error);
	});
});

describe("production without SMTP (Batch 2, X-14)", () => {
	it("sendEmailVerification issues no token and no notification, logs no link, and throws EmailDeliveryUnavailableError", async () => {
		const { user } = await userWithEmail(false);
		const { lines } = await captureConsole(async () => {
			await inProduction(async () => {
				await expect(sendEmailVerification(prisma, user.id)).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
			});
		});
		expectNoTokenUrl(lines);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("sendSelfServeReset issues no token, logs no link and returns false", async () => {
		const { user } = await userWithEmail(true);
		const { result, lines } = await captureConsole(async () => inProduction(async () => sendSelfServeReset(prisma, user.id)));
		expect(result).toBe(false);
		expectNoTokenUrl(lines);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("the admin-initiated reset puts no link in a notification: the admin gets it back (delivery 'manual')", async () => {
		const actor = await createUser();
		const { user } = await userWithEmail(true);
		const { result, lines } = await captureConsole(async () => inProduction(async () => sendPasswordReset(prisma, user.id, actor.id)));
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(result).toEqual({ delivery: "manual", url: `${process.env["EXTERNAL_URL"]}/login/set-password?token=${token.id}` });
		expectNoTokenUrl(lines);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("POST /me/email answers 503 before it stores the address; no token, no notification, no link in the log", async () => {
		const { user, agent: a } = await loggedIn();
		const { result: res, lines } = await captureConsole(async () => inProduction(async () => a.post("/me/email")
			.send({ email: uniqueEmail() })));
		expect(res.status).toBe(503);
		expect(res.body).toEqual(UNAVAILABLE);
		expectNoTokenUrl(lines);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ email: null, emailHash: null, emailVerified: false });
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("POST /me/email/resend-verification answers 503 and issues nothing", async () => {
		const { user, agent: a } = await loggedIn();
		const email = uniqueEmail();
		await prisma.user.update({ where: { id: user.id }, data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: false } });
		const { result: res, lines } = await captureConsole(async () => inProduction(async () => a.post("/me/email/resend-verification")));
		expect(res.status).toBe(503);
		expect(res.body).toEqual(UNAVAILABLE);
		expectNoTokenUrl(lines);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("outside production the same request keeps the dev fallback (in-app notification)", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/email")
			.send({ email: uniqueEmail() });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, delivery: "notification" });
	});
});

describe("production without SMTP: the self-service reset by Discord DM (Batch 4, B-12, owner decision Q8n)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function discordOnlyUser() {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: uniqueDiscordId() } });
		return user;
	}

	it("a DM is not an email: the link goes out by DM, and no line of the log carries it", async () => {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		const sendDM = vi.spyOn(discordBot, "sendDM").mockResolvedValue(true);
		const user = await discordOnlyUser();
		const { result: res, lines } = await captureConsole(async () => inProduction(async () => (await agent()).post("/auth/request-password-reset")
			.send({ username: user.name })));
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(sendDM).toHaveBeenCalledTimes(1);
		expect(sendDM.mock.calls[0]![1]).toContain(`/login/set-password?token=${token.id}`);
		expectNoTokenUrl(lines);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("a verified address and a linked Discord: without SMTP the DM carries the link", async () => {
		vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		const sendDM = vi.spyOn(discordBot, "sendDM").mockResolvedValue(true);
		const { user } = await userWithEmail(true);
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: uniqueDiscordId() } });
		const { result, lines } = await captureConsole(async () => inProduction(async () => sendSelfServeReset(prisma, user.id)));
		expect(result).toBe(true);
		expect(sendDM).toHaveBeenCalledTimes(1);
		expectNoTokenUrl(lines);
	});

	it("a DM that Discord refuses logs the error text only, never the link it carried (the API error holds the request body)", async () => {
		const user = await discordOnlyUser();
		const bot = discordBot as unknown as Record<string, unknown>;
		const saved = { botToken: bot["botToken"], serverId: bot["serverId"], client: bot["client"] };
		// A discord.js-like refusal: the error carries the request body, as DiscordAPIError does.
		const fakeClient = {
			users: {
				fetch: async () => ({
					send: async (payload: { embeds: { data: { description?: string } }[] }) => {
						throw Object.assign(new Error("Cannot send messages to this user"), {
							code: 50_007,
							requestBody: { json: { embeds: payload.embeds.map(embed => ({ description: embed.data.description })) } }
						});
					}
				})
			}
		};
		Object.assign(bot, { botToken: "test-bot-token", serverId: "1", client: fakeClient });
		try {
			const { result: res, lines } = await captureConsole(async () => inProduction(async () => (await agent()).post("/auth/request-password-reset")
				.send({ username: user.name })));
			expect(res.body).toEqual({ success: true });
			expect(lines.some(line => line.includes("Cannot send messages to this user") && line.includes("50007"))).toBe(true);
			expectNoTokenUrl(lines);
			// The token was issued (and stays for the cooldown); only its link stayed out of the log.
			expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
		} finally {
			Object.assign(bot, saved);
		}
	});
});

describe("production with a failing SMTP server (Batch 2, X-14)", () => {
	let port: number;

	beforeAll(async () => {
		port = await closedPort();
	});

	function failingSmtp(): void {
		process.env["SMTP_HOST"] = "127.0.0.1";
		process.env["SMTP_PORT"] = String(port);
	}

	it("sendEmailVerification does not fall back to a notification and throws EmailDeliveryUnavailableError", async () => {
		failingSmtp();
		const { user } = await userWithEmail(false);
		const { lines } = await captureConsole(async () => {
			await inProduction(async () => {
				await expect(sendEmailVerification(prisma, user.id)).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
			});
		});
		expectNoTokenUrl(lines);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("POST /me/email answers 503 and undoes the link (address, hash and token gone)", async () => {
		failingSmtp();
		const { user, agent: a } = await loggedIn();
		const { result: res, lines } = await captureConsole(async () => inProduction(async () => a.post("/me/email")
			.send({ email: uniqueEmail() })));
		expect(res.status).toBe(503);
		expect(res.body).toEqual(UNAVAILABLE);
		expectNoTokenUrl(lines);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ email: null, emailHash: null, emailVerified: false });
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await tokenNotifications(user.id)).toBe(0);
	});

	it("the admin-initiated reset skips the notification after the failed send (delivery 'manual')", async () => {
		failingSmtp();
		const { user } = await userWithEmail(true);
		const { result, lines } = await captureConsole(async () => inProduction(async () => sendPasswordReset(prisma, user.id, 1)));
		expect(result.delivery).toBe("manual");
		expectNoTokenUrl(lines);
		expect(await tokenNotifications(user.id)).toBe(0);
	});
});

describe("admin set-email in production (Batch 2 follow-up, X-14)", () => {
	it("without SMTP: 503 before anything is stored; the account keeps its old address", async () => {
		const { agent: admin } = await loggedIn({ role: UserRole.Admin });
		const { user } = await userWithEmail(true);
		const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { email: true, emailHash: true, emailVerified: true } });
		const { result: res, lines } = await captureConsole(async () =>
			inProduction(async () => admin.post("/admin/users/set-email").send({ userId: user.id, email: uniqueEmail() })));
		expect(res.status).toBe(503);
		expect(res.body).toEqual(UNAVAILABLE);
		expectNoTokenUrl(lines);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { email: true, emailHash: true, emailVerified: true } })).toEqual(before);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
	});

	it("with a failing SMTP server: 503, the previous address comes back and no token stays", async () => {
		const { agent: admin } = await loggedIn({ role: UserRole.Admin });
		const { user } = await userWithEmail(true);
		const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { email: true, emailHash: true, emailVerified: true } });
		process.env["SMTP_HOST"] = "127.0.0.1";
		process.env["SMTP_PORT"] = String(await closedPort());
		const res = await inProduction(async () => admin.post("/admin/users/set-email").send({ userId: user.id, email: uniqueEmail() }));
		expect(res.status).toBe(503);
		expect(res.body).toEqual(UNAVAILABLE);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { email: true, emailHash: true, emailVerified: true } })).toEqual(before);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
	});
});
