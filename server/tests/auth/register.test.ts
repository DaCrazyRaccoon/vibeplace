import { beforeAll, describe, expect, it, vi } from "vitest";

// Must run before any app import: account-security.ts reads the key at load.
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import bcrypt from "bcryptjs";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { decryptEmail, emailCryptoConfigured, hashEmail } from "../../src/services/account-security.js";
import { normalizeRecoveryCode } from "../../src/utils/recovery-code.js";
import { BanReason } from "../../src/types/index.js";
import { RECOVERY_CODE_RE, SESSION_COOKIE_RE, eventually, ipv4ToNumber, uniqueEmail, uniqueIp, withRateLimit } from "./helpers.js";

let n = 0;
function signup(over: Record<string, unknown> = {}) {
	n += 1;
	return {
		username: `reg${n}x${process.pid % 10_000}`,
		password: "password123",
		email: uniqueEmail(),
		rulesAccepted: true, ageConfirmed: true,
		...over
	};
}

async function post(body: unknown, headers: Record<string, string> = {}) {
	const a = await agent();
	let req = a.post("/register");
	for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
	return { agent: a, res: await req.send(body as object) };
}

describe("POST /register (EMAIL_ENCRYPTION_KEY configured)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("sanity: this file runs with email crypto configured", () => {
		expect(emailCryptoConfigured()).toBe(true);
	});

	it("first account on an empty server: created as ADMIN with the starter kit, recovery code returned once, session cookie set", async () => {
		// Only the system users (-1/-2) exist: `count where id >= 0` is 0.
		const body = signup();
		const ip = uniqueIp();
		const { agent: a, res } = await post(body, { "X-Forwarded-For": ip });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, recoveryCode: expect.stringMatching(RECOVERY_CODE_RE) });
		expect(res.headers["set-cookie"]).toHaveLength(1);
		expect(res.headers["set-cookie"]![0]).toMatch(SESSION_COOKIE_RE);

		const user = await prisma.user.findFirstOrThrow({ where: { name: body.username } });
		expect(user).toMatchObject({
			role: "admin",
			nickname: body.username,
			droplets: 1000,
			currentCharges: 20,
			maxCharges: 20,
			chargesCooldownMs: 30_000,
			pixelsPainted: 0,
			level: 1,
			extraColorsBitmap: 0,
			equippedFlag: 0,
			country: "US",
			registrationIP: ip,
			lastIP: ip,
			emailVerified: false,
			banned: false
		});
		expect(await bcrypt.compare(body.password, user.passwordHash)).toBe(true);
		// Recovery code: only a bcrypt hash of the normalised form…
		expect(await bcrypt.compare(normalizeRecoveryCode(res.body.recoveryCode), user.recoveryCodeHash!)).toBe(true);
		// …plus an AES copy that decrypts LOWER-CASED (encryptEmail normalises its input).
		expect(decryptEmail(user.recoveryCodeEnc)).toBe(res.body.recoveryCode.toLowerCase());
		expect(user.email).toMatch(/^enc:v1:/);
		expect(decryptEmail(user.email)).toBe(body.email.toLowerCase());
		expect(user.emailHash).toBe(hashEmail(body.email));
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

		// The cookie is a live session, and /me never repeats the recovery code.
		const me = await a.get("/me");
		expect(me.status).toBe(200);
		expect(me.body.id).toBe(user.id);
		expect(me.body).not.toHaveProperty("recoveryCode");

		// Fire-and-forget verification: a 24 h token plus (no SMTP) an in-app notification carrying the link.
		const token = await eventually(async () => {
			const row = await prisma.emailVerificationToken.findFirst({ where: { userId: user.id } });
			expect(row).not.toBeNull();
			return row!;
		});
		expect(token.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
		expect(token.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
		const note = await eventually(async () => {
			const row = await prisma.notification.findFirst({ where: { userId: user.id, title: "Verify your email address" } });
			expect(row).not.toBeNull();
			return row!;
		});
		expect(note.icon).toBe("info");
		expect(note.sendingUserId).toBe(user.id);
		expect(note.message).toContain(`${process.env["EXTERNAL_URL"]}/verify-email?token=${token.id}`);
	});

	it("every later account is a plain user", async () => {
		const body = signup();
		const { res } = await post(body);
		expect(res.status).toBe(200);
		const user = await prisma.user.findFirstOrThrow({ where: { name: body.username } });
		expect(user.role).toBe("user");
	});

	it("400 when username or password is missing or empty", async () => {
		for (const over of [{ username: "" }, { password: "" }, { username: undefined }, { password: undefined }]) {
			const { res } = await post(signup(over));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username and password required" });
		}
	});

	it("400 unless rulesAccepted is exactly boolean true", async () => {
		for (const rulesAccepted of ["true", 1, undefined, false]) {
			const { res } = await post(signup({ rulesAccepted }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "You must agree to the community rules to create an account" });
		}
	});

	it("400 unless ageConfirmed is exactly boolean true", async () => {
		for (const ageConfirmed of ["true", 1, undefined, false]) {
			const { res } = await post(signup({ ageConfirmed }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "You must be 13 or older to create an account" });
		}
	});

	it("400 when the email is missing or malformed — checked BEFORE the username", async () => {
		for (const email of [undefined, "", "   ", "no-at-sign", "a@b", "a@b.c", "a b@c.de", 42]) {
			// "x" is an invalid username too; the email error wins.
			const { res } = await post(signup({ email, username: "x" }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "A valid email address is required" });
		}
	});

	it("400 for disposable email domains, including subdomains and mixed case", async () => {
		for (const email of ["me@10minutemail.com", "me@mail.10minutemail.com", "ME@10MinuteMail.COM"]) {
			const { res } = await post(signup({ email }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Temporary email services can't be used to sign up" });
		}
	});

	it("400 when the username is not 3-16 [A-Za-z0-9_-] characters", async () => {
		for (const username of ["ab", "a".repeat(17), "has space", "ab@c", "ünïc"]) {
			const { res } = await post(signup({ username }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username must be between 3 and 16 characters and cannot contain special characters." });
		}
		const sixteen = await post(signup({ username: "ok_name-16chars1" }));
		expect(sixteen.res.status).toBe(200);
	});

	it("400 'Username contains offensive words' for a name the obscenity matcher flags; no account is created (Batch 4, B-25, owner decision Q8p)", async () => {
		for (const username of ["fuckface", "FuckFace99", "sh1t_head"]) {
			const body = signup({ username });
			const { res } = await post(body);
			expect(res.status, username).toBe(400);
			expect(res.body, username).toEqual({ error: "Username contains offensive words" });
			expect(res.headers["set-cookie"], username).toBeUndefined();
			expect(await prisma.user.count({ where: { name: username } }), username).toBe(0);
			expect(await prisma.user.count({ where: { emailHash: hashEmail(body.email) } }), username).toBe(0);
		}
		// The format check still comes first.
		const tooLong = await post(signup({ username: `fuckface${"a".repeat(12)}` }));
		expect(tooLong.res.body).toEqual({ error: "Username must be between 3 and 16 characters and cannot contain special characters." });
	});

	it("an offensive name that is already taken gets the offensive-words answer: the name is not looked up", async () => {
		const existing = await createUser({ name: `fuckface${process.pid % 10_000}` });
		const { res } = await post(signup({ username: existing.name }));
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Username contains offensive words" });
	});

	it("400 when the username already exists (the lookup is collation-insensitive, so a different case is taken too)", async () => {
		const existing = await createUser({ name: `Taken${process.pid % 10_000}` });
		const same = await post(signup({ username: existing.name }));
		expect(same.res.status).toBe(400);
		expect(same.res.body).toEqual({ error: "Username already exists" });
		const differentCase = await post(signup({ username: existing.name.toUpperCase() }));
		expect(differentCase.res.status).toBe(400);
		expect(differentCase.res.body).toEqual({ error: "Username already exists" });
	});

	it("409 when the email is already linked (normalised: case and surrounding whitespace ignored)", async () => {
		const first = signup();
		expect((await post(first)).res.status).toBe(200);
		const { res } = await post(signup({ email: `  ${first.email.toUpperCase()}  ` }));
		expect(res.status).toBe(409);
		expect(res.body).toEqual({ error: "This email address is already linked to another account" });
	});

	it("403 with the ban reason when the client IP is on the banned-IP list", async () => {
		const ip = uniqueIp();
		const num = ipv4ToNumber(ip);
		await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: BanReason.Bot } });
		const { res } = await post(signup(), { "X-Forwarded-For": ip });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "You have been banned. Reason: Botting" });
	});

	it("403 with the VPN reminder, not a ban, when the client IP is on the VPN list", async () => {
		const ip = uniqueIp();
		const num = ipv4ToNumber(ip);
		await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: BanReason.IPList } });
		const { res } = await post(signup(), { "X-Forwarded-For": ip });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "VPNs and proxies are not allowed here. Turn yours off to continue.", code: "vpn_blocked", status: 403 });
	});

	it("the banned-IP check runs AFTER the duplicate-name check, so a banned address still learns whether a name is taken", async () => {
		const ip = uniqueIp();
		const num = ipv4ToNumber(ip);
		await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: BanReason.Griefing } });
		const taken = await createUser();
		const { res } = await post(signup({ username: taken.name }), { "X-Forwarded-For": ip });
		// LOCK-IN T-6: name oracle for a banned address (no fix ID yet); if the banned-IP check moves first, this answers 403 with the ban reason
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Username already exists" });
	});
	it("two concurrent registrations of one name: exactly one succeeds, the other answers 400 (Batch 6, D1: unique key on User.name)", async () => {
		const username = signup().username;
		const results = await Promise.all([post(signup({ username })), post(signup({ username }))]);
		expect(results.map(r => r.res.status).sort()).toEqual([200, 400]);
		const failed = results.find(r => r.res.status === 400)!;
		expect(failed.res.body).toEqual({ error: "Username already exists" });
		expect(await prisma.user.count({ where: { name: username } })).toBe(1);
	});

	it("takes the country from cf-ipcountry and falls back to US when the header is absent or malformed", async () => {
		const de = signup();
		await post(de, { "cf-ipcountry": "DE" });
		const bad = signup();
		await post(bad, { "cf-ipcountry": "germany" });
		const none = signup();
		await post(none);
		expect((await prisma.user.findFirstOrThrow({ where: { name: de.username } })).country).toBe("DE");
		expect((await prisma.user.findFirstOrThrow({ where: { name: bad.username } })).country).toBe("US");
		expect((await prisma.user.findFirstOrThrow({ where: { name: none.username } })).country).toBe("US");
	});

	it("requires an 8-character password at signup, like the reset form (Batch 3, B2-32)", async () => {
		const short = await post(signup({ password: "abcdefg" }));
		expect(short.res.status).toBe(400);
		expect(short.res.body).toEqual({ error: "Password must be at least 8 characters long" });
		const { res } = await post(signup({ password: "abcdefgh" }));
		expect(res.status).toBe(200);
	});

	it("accepts a JSON body sent as text/plain (the frontend omits Content-Type)", async () => {
		const a = await agent();
		const res = await a.post("/register")
			.set("Content-Type", "text/plain")
			.send(JSON.stringify(signup()));
		expect(res.status).toBe(200);
		expect(res.body.success).toBe(true);
	});

	it("answers 400 when username or password is not a string (Batch 3, B2-R-6)", async () => {
		const numberName = await post(signup({ username: 123 }));
		expect(numberName.res.status).toBe(400);
		expect(numberName.res.body).toEqual({ error: "Username and password required" });
		const numberPassword = await post(signup({ password: 12_345_678 }));
		expect(numberPassword.res.status).toBe(400);
		expect(numberPassword.res.body).toEqual({ error: "Username and password required" });
	});

	it("signup rate limit (ENABLE_RATE_LIMIT=true): the third attempt from one IP is 429, and successful signups count too (Batch 2, X-8)", async () => {
		await withRateLimit(async () => {
			const ip = uniqueIp();
			const taken = await createUser();
			for (let i = 0; i < 2; i++) {
				const { res } = await post(signup({ username: taken.name }), { "X-Forwarded-For": ip });
				expect(res.status).toBe(400);
			}
			const blocked = await post(signup({ username: taken.name }), { "X-Forwarded-For": ip });
			expect(blocked.res.status).toBe(429);
			expect(blocked.res.body).toEqual({ error: "Too many attempts. Please try again later." });

			// SIGNUP_RATE_LIMIT_ATTEMPTS is 2: two new accounts per hour and address, then 429.
			// (Up to Batch 2 every success was credited back, so successes never blocked.)
			const ip2 = uniqueIp();
			for (let i = 0; i < 2; i++) {
				const { res } = await post(signup(), { "X-Forwarded-For": ip2 });
				expect(res.status).toBe(200);
			}
			const third = signup();
			const refused = await post(third, { "X-Forwarded-For": ip2 });
			expect(refused.res.status).toBe(429);
			expect(refused.res.body).toEqual({ error: "Too many attempts. Please try again later." });
			expect(await prisma.user.count({ where: { name: third.username } })).toBe(0);
		});
	});
});
