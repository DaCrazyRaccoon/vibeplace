import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { USERNAME_CHANGE_COOLDOWN_MS } from "../../src/routes/me.js";
import { loggedIn, uniqueDiscordId, withRateLimit } from "./helpers.js";

let counter = 0;
/** A free, valid login name (3 to 16 characters). */
function freshName(): string {
	counter += 1;
	return `n${counter}_${process.pid}`.slice(0, 16);
}

/** A signed-in account that passed the verified gate (a verified email). */
async function verified() {
	const session = await loggedIn();
	await prisma.user.update({ where: { id: session.user.id }, data: { emailVerified: true } });
	return session;
}

describe("POST /me/username", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
	});

	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/username")
			.send({ username: "abc", password: "x" })).status).toBe(401);
	});

	it("403 for an account with no verified email and no linked Discord; the name stays", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/username")
			.send({ username: freshName(), password: user.password });
		expect(res.status).toBe(403);
		expect(res.body.error).toBe("Verify your email or link Discord first");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(user.name);
	});

	it("a linked Discord account passes the gate too", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: uniqueDiscordId() } });
		const username = freshName();
		expect((await a.post("/me/username")
			.send({ username, password: user.password })).status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(username);
	});

	it("changes the name, keeps the session, tells the player, and the new name signs in", async () => {
		const { user, agent: a } = await verified();
		const username = freshName();
		const res = await a.post("/me/username")
			.send({ username, password: user.password });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, username });
		const me = await a.get("/me");
		expect(me.body.username).toBe(username);
		expect(me.body.usernameChangedAt).not.toBeNull();
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Username changed" } })).toBe(1);
		const fresh = await agent();
		expect((await login(fresh, username, user.password)).status).toBe(200);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: user.password })).status).not.toBe(200);
	});

	it("wrong or missing password: 403 / 400 and no change", async () => {
		const { user, agent: a } = await verified();
		const wrong = await a.post("/me/username")
			.send({ username: freshName(), password: "not-the-password" });
		expect(wrong.status).toBe(403);
		expect((await a.post("/me/username")
			.send({ username: freshName() })).status).toBe(400);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(user.name);
	});

	it("five wrong passwords lock the account's sensitive changes, the right password included", async () => {
		const { user, agent: a } = await verified();
		await withRateLimit(async () => {
			for (let i = 0; i < 5; i += 1) {
				expect((await a.post("/me/username")
					.send({ username: freshName(), password: "wrong-guess" })).status).toBe(403);
			}
			const locked = await a.post("/me/username")
				.send({ username: freshName(), password: user.password });
			expect(locked.status).toBe(429);
			expect((await a.post("/me/password")
				.send({ currentPassword: user.password, newPassword: "another-pass-1" })).status).toBe(429);
		});
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(user.name);
	});

	it("400 for an invalid, offensive or unchanged name; 409 for a taken one, in any case", async () => {
		const { user, agent: a } = await verified();
		const other = await loggedIn();
		const send = (username: unknown) => a.post("/me/username")
			.send({ username, password: user.password });
		expect((await send("ab")).status).toBe(400);
		expect((await send("has space")).status).toBe(400);
		expect((await send("seventeen_letters")).status).toBe(400);
		expect((await send(42)).status).toBe(400);
		expect((await send(user.name)).status).toBe(400);
		expect((await send(other.user.name)).status).toBe(409);
		expect((await send(other.user.name.toUpperCase())).status).toBe(409);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(user.name);
	});

	it("a second change waits 30 days; 429 names the time", async () => {
		const { user, agent: a } = await verified();
		expect((await a.post("/me/username")
			.send({ username: freshName(), password: user.password })).status).toBe(200);
		const again = await a.post("/me/username")
			.send({ username: freshName(), password: user.password });
		expect(again.status).toBe(429);
		expect(typeof again.body.nextChangeAt).toBe("string");
		await prisma.user.update({ where: { id: user.id }, data: { usernameChangedAt: new Date(Date.now() - USERNAME_CHANGE_COOLDOWN_MS - 1000) } });
		expect((await a.post("/me/username")
			.send({ username: freshName(), password: user.password })).status).toBe(200);
	});

	it("a banned account keeps its name", async () => {
		const { user, agent: a } = await verified();
		await prisma.user.update({ where: { id: user.id }, data: { banned: true } });
		const res = await a.post("/me/username")
			.send({ username: freshName(), password: user.password });
		expect(res.status).toBe(403);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe(user.name);
	});
});

describe("POST /me/password", () => {
	it("401 without a session; 403 when not verified", async () => {
		expect((await (await agent()).post("/me/password")
			.send({ currentPassword: "x", newPassword: "long-enough-1" })).status).toBe(401);
		const { user, agent: a } = await loggedIn();
		expect((await a.post("/me/password")
			.send({ currentPassword: user.password, newPassword: "long-enough-1" })).status).toBe(403);
	});

	it("changes the password, keeps this device, signs the others out and drops reset links", async () => {
		const { user, agent: here } = await verified();
		const elsewhere = await agent();
		await login(elsewhere, user.name, user.password);
		await prisma.passwordResetToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 60_000) } });

		const res = await here.post("/me/password")
			.send({ currentPassword: user.password, newPassword: "a-new-password-9" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await here.get("/me")).status).toBe(200);
		expect((await elsewhere.get("/me")).status).toBe(401);
		expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Password changed" } })).toBe(1);
		expect((await login(await agent(), user.name, "a-new-password-9")).status).toBe(200);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: user.password })).status).not.toBe(200);
	});

	it("400 for a short, too long or unchanged password; 403 for a wrong current one", async () => {
		const { user, agent: a } = await verified();
		const send = (currentPassword: unknown, newPassword: unknown) => a.post("/me/password")
			.send({ currentPassword, newPassword });
		expect((await send(user.password, "short")).status).toBe(400);
		expect((await send(user.password, "x".repeat(73))).status).toBe(400);
		expect((await send(user.password, user.password)).status).toBe(400);
		expect((await send("not-the-password", "long-enough-1")).status).toBe(403);
		expect((await login(await agent(), user.name, user.password)).status).toBe(200);
	});
});

describe("DELETE /me asks for the password", () => {
	it("403 with a wrong password, 400 with none; the account stays", async () => {
		const { user, agent: a } = await loggedIn();
		expect((await a.delete("/me")
			.send({ confirmText: user.name, password: "not-the-password" })).status).toBe(403);
		expect((await a.delete("/me")
			.send({ confirmText: user.name })).status).toBe(400);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("user");
	});
});
