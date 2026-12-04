import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { purgeExpiredSessions } from "../../src/services/session-cleanup.js";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import type { Response } from "@tinyhttp/app";
import jwt from "jsonwebtoken";
import { authMiddleware, requireRole } from "../../src/middleware/auth.js";
import { type AuthenticatedRequest, UserRole } from "../../src/types/index.js";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createSession, signToken } from "./helpers.js";

type FakeRes = Response & { statusCode: number; body: unknown };

function fakeRes(): FakeRes {
	const res = {
		statusCode: 200,
		body: undefined as unknown,
		status(code: number) {
			res.statusCode = code;
			return res;
		},
		json(body: unknown) {
			res.body = body;
			return res;
		}
	};
	return res as unknown as FakeRes;
}

type Middleware = typeof authMiddleware;

async function run(middleware: Middleware, cookie?: string) {
	const req = { cookies: cookie === undefined ? {} : { j: cookie } } as unknown as AuthenticatedRequest;
	const res = fakeRes();
	const next = vi.fn();
	await middleware(req, res, next);
	return { req, res, next };
}

const UNAUTHORIZED = { error: "Unauthorized", status: 401 };

describe("authMiddleware", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("401 without a cookie", async () => {
		const { res, next } = await run(authMiddleware);
		expect(res.statusCode).toBe(401);
		expect(res.body).toEqual(UNAUTHORIZED);
		expect(next).not.toHaveBeenCalled();
	});

	it("401 for a token that is not a JWT", async () => {
		const { res, next } = await run(authMiddleware, "not-a-jwt");
		expect(res.statusCode).toBe(401);
		expect(res.body).toEqual(UNAUTHORIZED);
		expect(next).not.toHaveBeenCalled();
	});

	it("401 for a token signed with another secret", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const { res } = await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id }, "some-other-secret"));
		expect(res.statusCode).toBe(401);
	});

	it("401 when the token lacks userId or sessionId", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		expect((await run(authMiddleware, signToken({ userId: user.id }))).res.statusCode).toBe(401);
		expect((await run(authMiddleware, signToken({ sessionId: session.id }))).res.statusCode).toBe(401);
	});

	it("401 when the JWT itself has expired", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const past = Math.floor(Date.now() / 1000) - 60;
		const { res } = await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id, iat: past - 60, exp: past }));
		expect(res.statusCode).toBe(401);
	});

	it("401 when the session row is missing", async () => {
		const user = await createUser();
		const { res } = await run(authMiddleware, signToken({ userId: user.id, sessionId: "00000000-0000-4000-8000-000000000000" }));
		expect(res.statusCode).toBe(401);
	});

	it("401 when the session belongs to a different user than the token claims", async () => {
		const owner = await createUser();
		const other = await createUser();
		const session = await createSession(owner.id);
		const { res } = await run(authMiddleware, signToken({ userId: other.id, sessionId: session.id }));
		expect(res.statusCode).toBe(401);
	});

	it("401 when the session row has expired (even though the JWT is still valid)", async () => {
		const user = await createUser();
		const session = await createSession(user.id, new Date(Date.now() - 1000));
		const { res } = await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id }));
		expect(res.statusCode).toBe(401);
	});

	it("a valid token calls next and attaches {id, sessionId, role, suspended} to the request", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const { req, res, next } = await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id, role: "user" }));
		expect(res.statusCode).toBe(200);
		expect(next).toHaveBeenCalledTimes(1);
		expect(req.user).toEqual({ id: user.id, sessionId: session.id, role: "user", suspended: false });
	});

	it("req.user.role is the stored role, read with the session, not the JWT claim (audit B2-25, S-12)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const session = await createSession(mod.id);
		const { req } = await run(authMiddleware, signToken({ userId: mod.id, sessionId: session.id, role: "user" }));
		expect(req.user).toEqual({ id: mod.id, sessionId: session.id, role: UserRole.Moderator, suspended: false });
		await prisma.user.update({ where: { id: mod.id }, data: { role: UserRole.User } });
		const { req: again } = await run(authMiddleware, signToken({ userId: mod.id, sessionId: session.id, role: "admin" }));
		expect(again.user?.role).toBe(UserRole.User);
	});

	it("req.user.suspended is true while the account is banned or timed out (audit X-2)", async () => {
		const banned = await createUser({ banned: true });
		const bannedSession = await createSession(banned.id);
		expect((await run(authMiddleware, signToken({ userId: banned.id, sessionId: bannedSession.id }))).req.user?.suspended).toBe(true);
		const timedOut = await createUser();
		await prisma.user.update({ where: { id: timedOut.id }, data: { timeoutUntil: new Date(Date.now() + 60_000) } });
		const timedOutSession = await createSession(timedOut.id);
		const { req, next } = await run(authMiddleware, signToken({ userId: timedOut.id, sessionId: timedOutSession.id }));
		// A suspension does not end the session: the player still reaches /me and /appeal.
		expect(next).toHaveBeenCalledTimes(1);
		expect(req.user?.suspended).toBe(true);
	});

	it("401 for a session whose account has a blocked role (deleted, disabled), with the usual body (audit X-1)", async () => {
		for (const role of [UserRole.Deleted, UserRole.Disabled]) {
			const user = await createUser();
			const session = await createSession(user.id);
			await prisma.user.update({ where: { id: user.id }, data: { role } });
			const { res, next } = await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id }));
			expect(res.statusCode, role).toBe(401);
			expect(res.body, role).toEqual(UNAUTHORIZED);
			expect(next, role).not.toHaveBeenCalled();
		}
	});

	it("a session whose account row is gone passes with no role (routes handle the missing account; the staff gates answer 403)", async () => {
		const session = await createSession(999_999_999);
		const { req, next } = await run(authMiddleware, signToken({ userId: 999_999_999, sessionId: session.id, role: "admin" }));
		expect(next).toHaveBeenCalledTimes(1);
		expect(req.user).toEqual({ id: 999_999_999, sessionId: session.id, suspended: false });
	});

	it("401 for a token with alg none or signed with HS384/HS512, even with the right secret (audit X-24)", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const now = Math.floor(Date.now() / 1000);
		const claims = { userId: user.id, sessionId: session.id, role: "user", iss: "openplace", iat: now, exp: now + 3600 };
		const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
		const unsigned = `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.`;
		for (const token of [
			unsigned,
			jwt.sign(claims, process.env["JWT_SECRET"]!, { algorithm: "HS384" }),
			jwt.sign(claims, process.env["JWT_SECRET"]!, { algorithm: "HS512" })
		]) {
			const { res, next } = await run(authMiddleware, token);
			expect(res.statusCode).toBe(401);
			expect(next).not.toHaveBeenCalled();
		}
		// The same claims signed with HS256 pass.
		expect((await run(authMiddleware, jwt.sign(claims, process.env["JWT_SECRET"]!, { algorithm: "HS256" }))).next).toHaveBeenCalledTimes(1);
	});

	it("the role claim in the token grants nothing: the staff gates use the stored role", async () => {
		// authMiddleware puts the stored role on req.user.role (the claim is
		// ignored); the gates test that role (audit T-14, B2-25).
		const player = await createUser();
		const playerSession = await createSession(player.id);
		const forged = `j=${signToken({ userId: player.id, sessionId: playerSession.id, role: "admin" })}`;
		const app = await agent();
		expect((await app.get(`/admin/users/notes?userId=${player.id}`).set("Cookie", forged)).body).toEqual({ error: "Forbidden", status: 403 });
		expect((await app.get("/moderator/open-tickets-count").set("Cookie", forged)).body).toEqual({ error: "Forbidden", status: 403 });

		// A moderator whose token carries no role claim (or "user") still passes.
		const mod = await createUser({ role: UserRole.Moderator });
		const modSession = await createSession(mod.id);
		const now = Math.floor(Date.now() / 1000);
		const noRoleToken = jwt.sign({ userId: mod.id, sessionId: modSession.id, iss: "openplace", iat: now, exp: now + 3600 }, process.env["JWT_SECRET"]!);
		expect((await app.get("/moderator/open-tickets-count").set("Cookie", `j=${noRoleToken}`)).status).toBe(200);
		expect((await app.get("/moderator/open-tickets-count").set("Cookie", `j=${signToken({ userId: mod.id, sessionId: modSession.id, role: "user" })}`)).status).toBe(200);
	});

	it("GET /me with an expired session cookie is 401 end to end", async () => {
		const user = await createUser();
		const session = await createSession(user.id, new Date(Date.now() - 1000));
		const res = await (await agent()).get("/me")
			.set("Cookie", `j=${signToken({ userId: user.id, sessionId: session.id })}`);
		expect(res.status).toBe(401);
		expect(res.body).toEqual(UNAUTHORIZED);
	});

	it("a token without an exp claim never expires on its own — only the session row's expiresAt applies", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const tenYearsAgo = Math.floor(Date.now() / 1000) - 10 * 365 * 24 * 3600;
		const token = jwt.sign({ userId: user.id, sessionId: session.id, role: "user", iss: "openplace", iat: tenYearsAgo }, process.env["JWT_SECRET"]!);
		const { req, res, next } = await run(authMiddleware, token);
		expect(res.statusCode).toBe(200);
		expect(next).toHaveBeenCalledTimes(1);
		expect(req.user).toEqual({ id: user.id, sessionId: session.id, role: "user", suspended: false });
	});

	it("only the cookie named j is read", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		const token = signToken({ userId: user.id, sessionId: session.id });
		const req = { cookies: { session: token, J: token } } as unknown as AuthenticatedRequest;
		const res = fakeRes();
		const next = vi.fn();
		await authMiddleware(req, res, next);
		expect(res.statusCode).toBe(401);
		expect(next).not.toHaveBeenCalled();
	});

	it("an expired session row is rejected but not removed by the middleware (purgeExpiredSessions cleans it up later)", async () => {
		const user = await createUser();
		const session = await createSession(user.id, new Date(Date.now() - 1000));
		await run(authMiddleware, signToken({ userId: user.id, sessionId: session.id }));
		expect(await prisma.session.count({ where: { id: session.id } })).toBe(1);
	});
	it("purgeExpiredSessions drops expired sessions and one-time tokens and keeps live ones (Batch 3, B2-8/D2)", async () => {
		const user = await createUser();
		const dead = await createSession(user.id, new Date(Date.now() - 1000));
		const live = await createSession(user.id, new Date(Date.now() + 60_000));
		const deadReset = await prisma.passwordResetToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() - 1000) } });
		const liveReset = await prisma.passwordResetToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 60_000) } });
		const deadVerify = await prisma.emailVerificationToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() - 1000) } });
		const result = await purgeExpiredSessions(prisma);
		expect(result.sessions).toBeGreaterThanOrEqual(1);
		expect(result.resetTokens).toBeGreaterThanOrEqual(1);
		expect(result.verificationTokens).toBeGreaterThanOrEqual(1);
		expect(await prisma.session.count({ where: { id: dead.id } })).toBe(0);
		expect(await prisma.session.count({ where: { id: live.id } })).toBe(1);
		expect(await prisma.passwordResetToken.count({ where: { id: deadReset.id } })).toBe(0);
		expect(await prisma.passwordResetToken.count({ where: { id: liveReset.id } })).toBe(1);
		expect(await prisma.emailVerificationToken.count({ where: { id: deadVerify.id } })).toBe(0);
	});
});

describe("requireRole (Batch 7, S8: the admin and moderator gates share it)", () => {
	// The gate tests what authMiddleware read with the session (audit S-12:
	// no second role read); a request without that data never passes.
	const gate = async (user: AuthenticatedRequest["user"], allowed: (role: string) => boolean) => {
		const req = { user } as unknown as AuthenticatedRequest;
		const res = fakeRes();
		const next = vi.fn();
		await requireRole(allowed)(req, res, next);
		return { res, next };
	};

	it("answers 403 when the stored role fails the predicate and calls next when it passes", async () => {
		const denied = await gate({ id: 1, sessionId: "s", role: "user", suspended: false }, role => role === "admin");
		expect(denied.res.statusCode).toBe(403);
		expect(denied.res.body).toEqual({ error: "Forbidden", status: 403 });
		expect(denied.next).not.toHaveBeenCalled();
		const allowed = await gate({ id: 1, sessionId: "s", role: "user", suspended: false }, role => role === "user");
		expect(allowed.next).toHaveBeenCalledTimes(1);
	});

	it("answers 403 to a suspended account whatever its role (audit X-2)", async () => {
		const suspended = await gate({ id: 1, sessionId: "s", role: "admin", suspended: true }, () => true);
		expect(suspended.res.body).toEqual({ error: "Forbidden", status: 403 });
		expect(suspended.next).not.toHaveBeenCalled();
	});

	it("answers 403 when authMiddleware did not run (no user, no role, or no suspension flag)", async () => {
		for (const user of [undefined, { id: 1, sessionId: "s" }, { id: 1, sessionId: "s", role: "admin" }]) {
			const { res, next } = await gate(user, () => true);
			expect(res.statusCode).toBe(403);
			expect(next).not.toHaveBeenCalled();
		}
	});
});

describe("config/auth: the JWT secret boot check (audit X-24)", () => {
	const original = process.env["JWT_SECRET"];

	afterEach(() => {
		process.env["JWT_SECRET"] = original;
		vi.restoreAllMocks();
		vi.resetModules();
	});

	async function load(secret: string | undefined) {
		if (secret === undefined) delete process.env["JWT_SECRET"];
		else process.env["JWT_SECRET"] = secret;
		vi.resetModules();
		return import("../../src/config/auth.js");
	}

	it("refuses to start without a secret, with an empty one, or with the .env.example value", async () => {
		await expect(load(undefined)).rejects.toThrow(/^JWT_SECRET is not defined/);
		await expect(load("")).rejects.toThrow(/^JWT_SECRET is not defined/);
		await expect(load("   ")).rejects.toThrow(/^JWT_SECRET is not defined/);
		await expect(load("your-secret-key")).rejects.toThrow("JWT_SECRET still has the example value \"your-secret-key\" from .env.example");
	});

	it("warns, but starts, when the secret is shorter than 32 characters", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect((await load("short-but-not-the-example")).JWT_SECRET).toBe("short-but-not-the-example");
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("JWT_SECRET is shorter than 32 characters"));
	});

	it("starts quietly with a long secret", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const secret = "a".repeat(32);
		expect((await load(secret)).JWT_SECRET).toBe(secret);
		expect(warn).not.toHaveBeenCalled();
	});
});
