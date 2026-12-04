import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { decryptEmail, encryptEmail, hashEmail } from "../../src/services/account-security.js";
import { eventually, loggedIn, uniqueEmail, withRateLimit } from "./helpers.js";

const STAFF_ONLY = { error: "Your email can only be changed by staff — open a ticket or contact the team", status: 403 };
const DAY = 24 * 60 * 60 * 1000;

async function linkedUser(verified = false) {
	const { user, agent: a } = await loggedIn();
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: verified }
	});
	return { user, agent: a, email };
}

describe("POST /me/email", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/email")
			.send({ email: "a@b.co" })).status).toBe(401);
	});

	it("400 'Invalid email address' for non-strings, blank and malformed addresses", async () => {
		const { agent: a } = await loggedIn();
		for (const body of [{}, { email: 5 }, { email: "a@b" }, { email: "a b@c.de" }, { email: "" }, { email: "   " }, { email: "  a@b  " }]) {
			const res = await a.post("/me/email")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid email address", status: 400 });
		}
	});

	it("validates the trimmed address, like /register: a whitespace-padded address links (Batch 4, B-19; it was a 400)", async () => {
		const { user, agent: a } = await loggedIn();
		const email = uniqueEmail();
		const res = await a.post("/me/email")
			.send({ email: `  ${email}\t ` });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, delivery: "notification" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(decryptEmail(row.email)).toBe(email);
		expect(row.emailHash).toBe(hashEmail(email));
	});

	it("400 for disposable domains", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/email")
			.send({ email: "me@10minutemail.com" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Temporary email services can't be linked — please use a permanent address", status: 400 });
	});

	it("409 when another account already uses the (normalised) address", async () => {
		const { email } = await linkedUser();
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/email")
			.send({ email: email.toUpperCase() });
		expect(res.status).toBe(409);
		expect(res.body).toEqual({ error: "This email is already linked to another account", status: 409 });
	});

	it("links the address (lower-cased) encrypted and unverified, issues a 24 h token and (no SMTP) an in-app notification with the link", async () => {
		const { user, agent: a } = await loggedIn();
		const email = uniqueEmail();
		const res = await a.post("/me/email")
			.send({ email: email.toUpperCase() });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, delivery: "notification" });

		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.email).toMatch(/^enc:v1:/);
		expect(decryptEmail(row.email)).toBe(email);
		expect(row.emailHash).toBe(hashEmail(email));
		expect(row.emailVerified).toBe(false);

		const tokens = await prisma.emailVerificationToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(DAY - 5000);
		expect(tokens[0]!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DAY);

		const note = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Verify your email address" } });
		expect(note.icon).toBe("info");
		expect(note.sendingUserId).toBe(user.id);
		expect(note.message).toContain(`${process.env["EXTERNAL_URL"]}/verify-email?token=${tokens[0]!.id}`);

		const me = await a.get("/me");
		expect(me.body.email).toBe(email);
		expect(me.body.emailVerified).toBe(false);
	});

	it("rate limit (ENABLE_RATE_LIMIT=true): every attempt counts, so the sixth within the hour is 429; other accounts are not affected (Batch 2, X-14)", async () => {
		await withRateLimit(async () => {
			const { user, agent: a } = await loggedIn();
			for (let i = 0; i < 5; i++) {
				expect((await a.post("/me/email")
					.send({ email: "not-an-address" })).status).toBe(400);
			}
			const blocked = await a.post("/me/email")
				.send({ email: uniqueEmail() });
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many attempts. Please try again later.", status: 429 });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBeNull();

			const other = await loggedIn();
			expect((await other.agent.post("/me/email")
				.send({ email: uniqueEmail() })).status).toBe(200);
		});
	});

	it("a 512 KB address is refused with 400 and stores nothing; the length check runs before the regex (Batch 2, X-6)", async () => {
		// The 10 MB case is a unit test (account-security.test.ts): a body that
		// large meets the JSON body limit first.
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/email")
			.send({ email: `a@${".".repeat(512 * 1024)} ` });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid email address", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBeNull();
	});

	it("403 once an address is linked — checked before validating the new one; the stored address stays", async () => {
		const { user, agent: a, email } = await linkedUser();
		for (const body of [{ email: uniqueEmail() }, { email: "not-valid" }]) {
			const res = await a.post("/me/email")
				.send(body);
			expect(res.status).toBe(403);
			expect(res.body).toEqual(STAFF_ONLY);
		}
		expect(decryptEmail((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email)).toBe(email);
	});
});

describe("POST /me/email/unlink", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/email/unlink")).status).toBe(401);
	});

	it("403 for everyone, linked or not", async () => {
		const linked = await linkedUser(true);
		const bare = await loggedIn();
		for (const a of [linked.agent, bare.agent]) {
			const res = await a.post("/me/email/unlink");
			expect(res.status).toBe(403);
			expect(res.body).toEqual(STAFF_ONLY);
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: linked.user.id } })).emailVerified).toBe(true);
	});
});

describe("POST /me/email/verify (no auth — the token is the secret)", () => {
	async function tokenFor(userId: number, expiresAt = new Date(Date.now() + DAY)) {
		return prisma.emailVerificationToken.create({ data: { userId, expiresAt } });
	}

	it("400 'Bad Request' when the token is missing, not a string, empty or longer than 64 characters", async () => {
		for (const body of [{}, { token: 5 }, { token: "" }, { token: "x".repeat(65) }]) {
			const res = await (await agent()).post("/me/email/verify")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Bad Request", status: 400 });
		}
	});

	it("400 with the invalid-link message for an unknown token", async () => {
		const res = await (await agent()).post("/me/email/verify")
			.send({ token: "00000000-0000-4000-8000-000000000000" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "This verification link is invalid or has expired", status: 400 });
	});

	it("400 for an expired token — the row is left in place, the email stays unverified", async () => {
		const { user } = await linkedUser();
		const token = await tokenFor(user.id, new Date(Date.now() - 1000));
		const res = await (await agent()).post("/me/email/verify")
			.send({ token: token.id });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "This verification link is invalid or has expired", status: 400 });
		expect(await prisma.emailVerificationToken.count({ where: { id: token.id } })).toBe(1);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified).toBe(false);
	});

	it("marks the email verified, deletes EVERY token of that user, and cannot be replayed", async () => {
		const { user, agent: a } = await linkedUser();
		const stale = await tokenFor(user.id);
		const fresh = await tokenFor(user.id);
		const res = await (await agent()).post("/me/email/verify")
			.send({ token: fresh.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified).toBe(true);
		expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
		expect((await a.get("/me")).body.emailVerified).toBe(true);
		for (const id of [fresh.id, stale.id]) {
			expect((await (await agent()).post("/me/email/verify")
				.send({ token: id })).status).toBe(400);
		}
	});

	it("after verification the in-app notification never carries the recovery code (Batch 3, BUG-11)", async () => {
		const { user } = await linkedUser();
		await prisma.user.update({ where: { id: user.id }, data: { recoveryCodeEnc: encryptEmail("ABCD-EFGH-JKMN-PQRS") } });
		const token = await tokenFor(user.id);
		expect((await (await agent()).post("/me/email/verify")
			.send({ token: token.id })).status).toBe(200);
		const note = await eventually(async () => {
			const row = await prisma.notification.findFirst({ where: { userId: user.id, title: "Your account recovery code" } });
			expect(row).not.toBeNull();
			return row!;
		});
		expect(note.icon).toBe("info");
		expect(note.message).not.toContain("ABCD-EFGH-JKMN-PQRS");
		expect(note.message).toContain("no backup copy of your recovery code was sent");
	});
});

describe("POST /me/email/resend-verification", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/email/resend-verification")).status).toBe(401);
	});

	it("400 'No email linked' without an address", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/email/resend-verification");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "No email linked", status: 400 });
	});

	it("400 when the address is already verified", async () => {
		const { agent: a } = await linkedUser(true);
		const res = await a.post("/me/email/resend-verification");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Your email is already verified", status: 400 });
	});

	it("replaces the outstanding token and sends another notification, at most once per minute (Batch 3, BUG-8a)", async () => {
		const { user, agent: a } = await linkedUser();
		const old = await prisma.emailVerificationToken.create({
			data: { userId: user.id, expiresAt: new Date(Date.now() + DAY), createdAt: new Date(Date.now() - 2 * 60_000) }
		});
		const first = await a.post("/me/email/resend-verification");
		expect(first.status).toBe(200);
		expect(first.body).toEqual({ success: true, delivery: "notification" });
		const second = await a.post("/me/email/resend-verification");
		expect(second.status).toBe(429);
		expect(second.body).toEqual({ error: "Please wait a minute before requesting another verification email", status: 429 });
		const tokens = await prisma.emailVerificationToken.findMany({ where: { userId: user.id } });
		expect(tokens).toHaveLength(1);
		expect(tokens[0]!.id).not.toBe(old.id);
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Verify your email address" } })).toBe(1);
	});
});
