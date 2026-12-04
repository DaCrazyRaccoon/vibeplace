import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { BanReason, UserRole } from "../../src/types/index.js";
import { CLEARED_COOKIE, SESSION_COOKIE_RE, createSession, eventually, loggedIn, signToken, uniqueIp, withRateLimit } from "./helpers.js";

describe("POST /login", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("valid credentials: 200, a 30-day session row, an HttpOnly/Lax cookie with a signed token, lastIP recorded", async () => {
		const user = await createUser();
		const ip = uniqueIp();
		const before = Date.now();
		const res = await (await agent()).post("/login")
			.set("X-Forwarded-For", ip)
			.send({ username: user.name, password: user.password });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const cookies = res.headers["set-cookie"]!;
		expect(cookies).toHaveLength(1);
		expect(cookies[0]).toMatch(SESSION_COOKIE_RE);

		const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
		const thirtyDays = 30 * 24 * 60 * 60 * 1000;
		expect(session.expiresAt.getTime()).toBeGreaterThanOrEqual(before + thirtyDays - 1000);
		expect(session.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + thirtyDays + 1000);

		const token = cookies[0]!.slice("j=".length)
			.split(";")[0]!;
		const claims = jwt.verify(token, process.env["JWT_SECRET"]!) as Record<string, unknown>;
		expect(claims).toMatchObject({
			userId: user.id,
			sessionId: session.id,
			role: "user",
			iss: "openplace",
			exp: Math.floor(session.expiresAt.getTime() / 1000)
		});
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).lastIP).toBe(ip);
	});
	it("adds the Secure attribute to the session cookie in production only (Batch 3, B2-37)", async () => {
		const user = await createUser();
		const dev = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(dev.headers["set-cookie"]![0]).not.toContain("Secure");
		const previous = process.env["NODE_ENV"];
		process.env["NODE_ENV"] = "production";
		try {
			const prod = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(prod.status).toBe(200);
			expect(prod.headers["set-cookie"]![0]).toMatch(/; Secure$/);
			expect(prod.headers["set-cookie"]![0]).toContain("HttpOnly");
		} finally {
			process.env["NODE_ENV"] = previous;
		}
	});

	it("the role claim in the token mirrors the account role at login time", async () => {
		const admin = await createUser({ role: UserRole.Admin });
		const res = await (await agent()).post("/login")
			.send({ username: admin.name, password: admin.password });
		const token = res.headers["set-cookie"]![0]!.slice("j=".length)
			.split(";")[0]!;
		expect((jwt.decode(token) as { role: string }).role).toBe("admin");
	});

	it("400 when username or password is missing or empty", async () => {
		const user = await createUser();
		const bodies = [
			{},
			{ username: user.name },
			{ password: user.password },
			{ username: "", password: user.password },
			{ username: user.name, password: "" }
		];
		for (const body of bodies) {
			const res = await (await agent()).post("/login")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username and password required" });
		}
	});

	it("401 'Invalid username or password' for an unknown user, no cookie", async () => {
		const res = await (await agent()).post("/login")
			.send({ username: `nobody${process.pid}`, password: "whatever" });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
		expect(res.headers["set-cookie"]).toBeUndefined();
	});

	it("401 for a wrong password, no session created", async () => {
		const user = await createUser();
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: `${user.password}x` });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("an existing account whose name trips the obscenity filter signs in; the check runs at signup only (Batch 4, B-25, owner decision Q8p)", async () => {
		const user = await createUser({ name: "fuckface" });
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
	});

	it("such a name with a wrong password gets the usual wrong-password answer (no offensive-words text)", async () => {
		const res = await (await agent()).post("/login")
			.send({ username: "fuckface2", password: "wrong-password" });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
	});

	it("username lookup is collation-insensitive: a different case still signs in", async () => {
		const user = await createUser({ name: `MixedCase${process.pid % 10_000}` });
		const res = await (await agent()).post("/login")
			.send({ username: user.name.toLowerCase(), password: user.password });
		expect(res.status).toBe(200);
	});

	it("403 for a deleted account even with the right password", async () => {
		const user = await createUser({ role: UserRole.Deleted });
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({
			error: "Your account has been deleted. If you believe this is a mistake, please contact the admin for assistance."
		});
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("the system sentinel accounts (empty password hash) can never sign in", async () => {
		const res = await (await agent()).post("/login")
			.send({ username: "System", password: "anything" });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
		expect(await prisma.session.count({ where: { userId: -1 } })).toBe(0);
	});

	it("a banned account can still sign in (to appeal) and /me reports the suspension", async () => {
		const user = await createUser({ banned: true });
		await prisma.user.update({ where: { id: user.id }, data: { suspensionReason: BanReason.Griefing } });
		const a = await agent();
		const res = await a.post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(200);
		const me = await a.get("/me");
		expect(me.status).toBe(200);
		expect(me.body.banned).toBe(true);
		expect(me.body.suspensionReason).toBe("griefing");
	});

	it("a timed-out account can still sign in", async () => {
		const user = await createUser();
		const until = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
		await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: until } });
		const a = await agent();
		expect((await a.post("/login")
			.send({ username: user.name, password: user.password })).status).toBe(200);
		const me = await a.get("/me");
		expect(new Date(me.body.timeoutUntil).getTime()).toBe(until.getTime());
	});

	it("answers 400 when username or password is not a string (Batch 3, B2-R-6)", async () => {
		const user = await createUser();
		const numberName = await (await agent()).post("/login")
			.send({ username: 123, password: "whatever" });
		expect(numberName.status).toBe(400);
		expect(numberName.body).toEqual({ error: "Username and password required" });
		const numberPassword = await (await agent()).post("/login")
			.send({ username: user.name, password: 12_345 });
		expect(numberPassword.status).toBe(400);
		expect(numberPassword.body).toEqual({ error: "Username and password required" });
	});

	it("nudges an account without email or Discord to secure itself (in-app warning, sent by the user itself)", async () => {
		const user = await createUser();
		await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		const note = await eventually(async () => {
			const row = await prisma.notification.findFirst({ where: { userId: user.id, title: "Verify your email" } });
			expect(row).not.toBeNull();
			return row!;
		});
		expect(note.icon).toBe("warning");
		expect(note.sendingUserId).toBe(user.id);
	});

	it("login rate limit (ENABLE_RATE_LIMIT=true): the sixth failed attempt from one IP is 429; a success credits one attempt back", async () => {
		await withRateLimit(async () => {
			const user = await createUser();
			const a = await agent();
			const ip = uniqueIp();
			for (let i = 0; i < 5; i++) {
				const res = await a.post("/login")
					.set("X-Forwarded-For", ip)
					.send({ username: user.name, password: "wrong" });
				expect(res.status).toBe(401);
			}
			const blocked = await a.post("/login")
				.set("X-Forwarded-For", ip)
				.send({ username: user.name, password: "wrong" });
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many attempts. Please try again later." });
			// The right password is refused too — the limiter runs before the lookup…
			expect((await a.post("/login")
				.set("X-Forwarded-For", ip)
				.send({ username: user.name, password: user.password })).status).toBe(429);
			// …but the missing-fields check runs before the limiter.
			expect((await a.post("/login")
				.set("X-Forwarded-For", ip)
				.send({ username: "", password: "" })).status).toBe(400);

			// 4 failures, 1 success (credits one back), then exactly one more failure is allowed before the block.
			const ip2 = uniqueIp();
			for (let i = 0; i < 4; i++) {
				await a.post("/login")
					.set("X-Forwarded-For", ip2)
					.send({ username: user.name, password: "wrong" });
			}
			expect((await a.post("/login")
				.set("X-Forwarded-For", ip2)
				.send({ username: user.name, password: user.password })).status).toBe(200);
			expect((await a.post("/login")
				.set("X-Forwarded-For", ip2)
				.send({ username: user.name, password: "wrong" })).status).toBe(401);
			expect((await a.post("/login")
				.set("X-Forwarded-For", ip2)
				.send({ username: user.name, password: "wrong" })).status).toBe(429);
		});
	});
});

describe("POST /login — blocked roles and the role race (Batch 2, X-1)", () => {
	const DISABLED = "Your account has been disabled. If you believe this is a mistake, please contact the admin for assistance.";
	const DELETED = "Your account has been deleted. If you believe this is a mistake, please contact the admin for assistance.";

	it("403 for a \"disabled\" account even with the right password, and no session", async () => {
		const user = await createUser({ role: UserRole.Disabled });
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: DISABLED });
		expect(res.headers["set-cookie"]).toBeUndefined();
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a deletion that lands while bcrypt runs: 403, and the session is dropped", async () => {
		const user = await createUser();
		const realCompare = bcrypt.compare;
		const spy = vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password: string, hash: string) => {
			// DELETE /me commits between the first read and the session.
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Deleted } });
			return realCompare(password, hash);
		});
		try {
			const res = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(res.status).toBe(403);
			expect(res.body).toEqual({ error: DELETED });
			expect(res.headers["set-cookie"]).toBeUndefined();
		} finally {
			spy.mockRestore();
		}
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("an operator sets \"disabled\" while bcrypt runs: 403 with the disabled text, no session", async () => {
		const user = await createUser();
		const realCompare = bcrypt.compare;
		const spy = vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password: string, hash: string) => {
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Disabled } });
			return realCompare(password, hash);
		});
		try {
			const res = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(res.status).toBe(403);
			expect(res.body).toEqual({ error: DISABLED });
		} finally {
			spy.mockRestore();
		}
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a password reset that lands while bcrypt runs: the old password gets 401 and no session", async () => {
		const user = await createUser();
		const realCompare = bcrypt.compare;
		const spy = vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password: string, hash: string) => {
			await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash("a-new-password", 4) } });
			return realCompare(password, hash);
		});
		try {
			const res = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "Invalid username or password" });
		} finally {
			spy.mockRestore();
		}
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("the token carries the role read after the session was created", async () => {
		const user = await createUser();
		const realCompare = bcrypt.compare;
		const spy = vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password: string, hash: string) => {
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Moderator } });
			return realCompare(password, hash);
		});
		try {
			const res = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(res.status).toBe(200);
			const token = res.headers["set-cookie"]![0]!.slice("j=".length)
				.split(";")[0]!;
			expect((jwt.decode(token) as { role: string }).role).toBe("moderator");
		} finally {
			spy.mockRestore();
		}
	});
});

describe("POST /login — username length (Batch 2, X-6)", () => {
	it("a name longer than 32 characters gets the wrong-password 401 without a lookup", async () => {
		const res = await (await agent()).post("/login")
			.send({ username: `fuckface${"a".repeat(25)}`, password: "whatever1" });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
	});

	it("a 900 KB username answers the same 401 at once", async () => {
		const started = Date.now();
		const res = await (await agent()).post("/login")
			.send({ username: "x".repeat(900_000), password: "whatever1" });
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Invalid username or password" });
		expect(Date.now() - started).toBeLessThan(2000);
	});

	it("a 32-character name (a signup name plus a dedupe suffix fits) still signs in", async () => {
		const user = await createUser({ name: `n${"a".repeat(28)}_22` });
		expect(user.name).toHaveLength(32);
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(200);
	});
});

describe("POST /login — per-account lock (Batch 2, X-9)", () => {
	const TOO_MANY = { error: "Too many attempts. Please try again later." };

	/** One attempt from a fresh address, so the per-IP limit never trips. */
	async function attempt(username: string, password: string) {
		return (await agent()).post("/login")
			.set("X-Forwarded-For", uniqueIp())
			.send({ username, password });
	}

	it("10 failed passwords from 10 addresses lock the account: the 11th attempt gets 429, even with the right password", async () => {
		await withRateLimit(async () => {
			const user = await createUser();
			for (let i = 0; i < 10; i++) {
				expect((await attempt(user.name, "wrong-password")).status).toBe(401);
			}
			const locked = await attempt(user.name, user.password);
			expect(locked.status).toBe(429);
			expect(locked.body).toEqual(TOO_MANY);
			expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
			// A spelling in another case is the same account and the same lock.
			expect((await attempt(user.name.toUpperCase(), user.password)).status).toBe(429);
			// Other accounts are not affected.
			const other = await createUser();
			expect((await attempt(other.name, other.password)).status).toBe(200);
		});
	});

	it("an unknown name locks the same way, with the same answer", async () => {
		await withRateLimit(async () => {
			const name = `ghost${process.pid % 10_000}`;
			for (let i = 0; i < 10; i++) {
				const res = await attempt(name, "wrong-password");
				expect(res.status).toBe(401);
				expect(res.body).toEqual({ error: "Invalid username or password" });
			}
			const locked = await attempt(name, "wrong-password");
			expect(locked.status).toBe(429);
			expect(locked.body).toEqual(TOO_MANY);
			// Case and accent variants share the counter, like the column collation.
			expect((await attempt(name.toUpperCase(), "wrong-password")).status).toBe(429);
			expect((await attempt(name.replace("o", "ó"), "wrong-password")).status).toBe(429);
		});
	});

	it("a successful sign-in clears the failures", async () => {
		await withRateLimit(async () => {
			const user = await createUser();
			for (let i = 0; i < 9; i++) await attempt(user.name, "wrong-password");
			expect((await attempt(user.name, user.password)).status).toBe(200);
			for (let i = 0; i < 9; i++) expect((await attempt(user.name, "wrong-password")).status).toBe(401);
			expect((await attempt(user.name, user.password)).status).toBe(200);
		});
	});

	it("no lock while ENABLE_RATE_LIMIT is false (the test default)", async () => {
		const user = await createUser();
		for (let i = 0; i < 12; i++) await attempt(user.name, "wrong-password");
		expect((await attempt(user.name, user.password)).status).toBe(200);
	});
});

describe("POST /auth/logout", () => {
	it("401 without a session", async () => {
		const res = await (await agent()).post("/auth/logout");
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
	});

	it("deletes the session row, clears the cookie and the next /me is 401", async () => {
		const { user, agent: a } = await loggedIn();
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
		const res = await a.post("/auth/logout");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(res.headers["set-cookie"]).toEqual([CLEARED_COOKIE]);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
		expect((await a.get("/me")).status).toBe(401);
	});

	it("only the current session is removed — other devices stay signed in", async () => {
		const user = await createUser();
		const phone = await agent();
		const laptop = await agent();
		for (const device of [phone, laptop]) {
			await device.post("/login")
				.send({ username: user.name, password: user.password });
		}
		expect((await phone.post("/auth/logout")).status).toBe(200);
		expect((await phone.get("/me")).status).toBe(401);
		expect((await laptop.get("/me")).status).toBe(200);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
	});

	it("a logout whose session a parallel logout removed just after the session check answers 200 and clears the cookie (Batch 4, B-19; it was a P2025 500)", async () => {
		const { user, agent: a } = await loggedIn();
		const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
		const original = prisma.$queryRaw.bind(prisma);
		// authMiddleware reads the session with $queryRaw; the other logout
		// finishes right after that read, before this one deletes the row.
		const spy = vi.spyOn(prisma, "$queryRaw").mockImplementation((async (...args: Parameters<typeof original>) => {
			const rows = await original(...args);
			await prisma.session.deleteMany({ where: { id: session.id } });
			return rows;
		}) as never);
		try {
			const res = await a.post("/auth/logout");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true });
			expect(res.headers["set-cookie"]).toEqual([CLEARED_COOKIE]);
		} finally {
			spy.mockRestore();
		}
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});


	it("401 when the session behind the cookie no longer exists", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const token = signToken({ userId: user.id, sessionId: session.id });
		await prisma.session.delete({ where: { id: session.id } });
		const res = await (await agent()).post("/auth/logout")
			.set("Cookie", `j=${token}`);
		expect(res.status).toBe(401);
	});
});
