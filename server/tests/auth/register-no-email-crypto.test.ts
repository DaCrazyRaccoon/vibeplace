import { beforeAll, describe, expect, it, vi } from "vitest";

// A key shorter than 16 chars means emailCryptoConfigured() === false. Not ""
// on purpose: dotenv would then load the real key from .env.
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "short";
});

import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { decryptEmail, emailCryptoConfigured, encryptEmail, encryptLegacyEmails, hashEmail } from "../../src/services/account-security.js";
import { RECOVERY_CODE_RE, loggedIn } from "./helpers.js";

let n = 0;
function signup(over: Record<string, unknown> = {}) {
	n += 1;
	return { username: `nokey${n}x${process.pid % 10_000}`, password: "password123", rulesAccepted: true, ageConfirmed: true, ...over };
}

describe("accounts without EMAIL_ENCRYPTION_KEY", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		// Seed one account so registrations below are ordinary users, not the first-user admin.
		await createUser();
	});

	it("sanity: email crypto is NOT configured in this file", () => {
		expect(emailCryptoConfigured()).toBe(false);
	});

	it("POST /register: no email is required; the account stores no email, hash or encrypted recovery copy but still hashes the recovery code", async () => {
		const body = signup();
		const res = await (await agent()).post("/register")
			.send(body);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, recoveryCode: expect.stringMatching(RECOVERY_CODE_RE) });
		const user = await prisma.user.findFirstOrThrow({ where: { name: body.username } });
		expect(user.role).toBe("user");
		expect(user.email).toBeNull();
		expect(user.emailHash).toBeNull();
		expect(user.recoveryCodeEnc).toBeNull();
		expect(user.recoveryCodeHash).toEqual(expect.any(String));
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("POST /register: a supplied email — even a malformed or disposable one — is ignored", async () => {
		for (const email of ["not-an-email", "me@10minutemail.com", "fine@example.com"]) {
			const body = signup({ email });
			const res = await (await agent()).post("/register")
				.send(body);
			expect(res.status).toBe(200);
			const user = await prisma.user.findFirstOrThrow({ where: { name: body.username } });
			expect(user.email).toBeNull();
			expect(user.emailHash).toBeNull();
		}
	});

	it("GET /me reports email null", async () => {
		const { agent: a } = await loggedIn();
		const me = await a.get("/me");
		expect(me.status).toBe(200);
		expect(me.body.email).toBeNull();
		expect(me.body.emailVerified).toBe(false);
	});

	it("POST /me/email answers 503", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/email")
			.send({ email: "fine@example.com" });
		expect(res.status).toBe(503);
		expect(res.body).toEqual({
			error: "Email linking is not configured on this server (EMAIL_ENCRYPTION_KEY missing)",
			status: 503
		});
	});

	it("POST /auth/request-password-reset answers {success:true} for any non-empty email and issues nothing", async () => {
		const res = await (await agent()).post("/auth/request-password-reset")
			.send({ email: "whoever@example.com" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.passwordResetToken.count()).toBe(0);
	});

	it("POST /auth/request-password-reset still requires a non-empty email", async () => {
		const res = await (await agent()).post("/auth/request-password-reset")
			.send({ email: "" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Email address required" });
	});

	it("encryptEmail/hashEmail still run — they derive keys from the short secret rather than refusing (the routes gate on emailCryptoConfigured)", () => {
		const stored = encryptEmail("Someone@Example.com");
		expect(stored).toMatch(/^enc:v1:/);
		expect(decryptEmail(stored)).toBe("someone@example.com");
		expect(hashEmail("someone@example.com")).toMatch(/^[0-9a-f]{64}$/);
	});

	it("encryptLegacyEmails is a no-op: a plaintext address stays readable in its row", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { email: "legacy@example.com" } });
		await encryptLegacyEmails(prisma);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBe("legacy@example.com");
	});
});
