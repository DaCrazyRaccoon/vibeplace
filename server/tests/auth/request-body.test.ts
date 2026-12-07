import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { loggedIn } from "./helpers.js";

/**
 * How the account routes cope with bodies the frontend never sends: no body
 * at all (no Content-Type, so the JSON parser is skipped and req.body stays
 * undefined), malformed JSON, non-object JSON, and non-string fields.
 */

describe("requests without a body (req.body undefined)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("/login, /register and /auth/reset-password answer 400 without a body (Batch 3, BUG-34j)", async () => {
		for (const path of ["/login", "/register"]) {
			const res = await (await agent()).post(path);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username and password required" });
		}
		const reset = await (await agent()).post("/auth/reset-password");
		expect(reset.status).toBe(400);
		expect(reset.body).toEqual({ error: "Token and password required" });
		expect(await prisma.session.count()).toBe(0);
	});

	it("/auth/request-password-reset and /me/email/verify guard with optional chaining and answer 400", async () => {
		const reset = await (await agent()).post("/auth/request-password-reset");
		expect(reset.status).toBe(400);
		expect(reset.body).toEqual({ error: "Email address required" });
		const verify = await (await agent()).post("/me/email/verify");
		expect(verify.status).toBe(400);
		expect(verify.body).toEqual({ error: "Bad Request", status: 400 });
	});

	it("signed in: body-less posts to /me/update, the /favorite-location routes, /me/email and DELETE /me never answer 500 (Batch 3)", async () => {
		const { user, agent: a } = await loggedIn();
		const fav = await a.post("/favorite-location");
		expect(fav.status).toBe(400);
		expect(fav.body).toEqual({ error: "Invalid coordinates", status: 400 });
		for (const path of ["/favorite-location/rename", "/favorite-location/delete"]) {
			const res = await a.post(path);
			expect(res.status, path).toBe(400);
			expect(res.body, path).toEqual({ error: "Invalid location ID", status: 400 });
		}
		// Nothing to change is a successful no-op.
		const update = await a.post("/me/update");
		expect(update.status).toBe(200);
		expect(update.body).toEqual({ success: true });
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: null, discord: null, showLastPixel: user.showLastPixel });
		const email = await a.post("/me/email");
		expect(email.status).toBe(400);
		expect(email.body).toEqual({ error: "Invalid email address", status: 400 });
		const del = await a.delete("/me");
		expect(del.status).toBe(400);
		expect(del.body).toEqual({ error: "Your current password is required", status: 400 });
	});

	it("signed in: an empty POST /me/profile-picture/change CLEARS the current picture", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { picture: "data:image/png;base64,AAAA" } });
		const res = await a.post("/me/profile-picture/change");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).picture).toBeNull();
	});

	it("signed in: body-less posts to the alliance and store routes answer 400, not 500 (B-19)", async () => {
		const { agent: a } = await loggedIn();
		const create = await a.post("/alliance");
		expect(create.status).toBe(400);
		expect(create.body).toEqual({ error: "Alliance name is required", status: 400 });
		const description = await a.post("/alliance/update-description");
		expect(description.status).toBe(400);
		const headquarters = await a.post("/alliance/update-headquarters");
		expect(headquarters.status).toBe(400);
		expect(headquarters.body).toEqual({ error: "Bad Request", status: 400 });
		const purchase = await a.post("/purchase");
		expect(purchase.status).toBe(400);
		expect(purchase.body).toEqual({ error: "Bad Request", status: 400 });
		expect(await prisma.alliance.count()).toBe(0);
	});
});

describe("malformed and non-object JSON bodies", () => {
	it("malformed JSON answers a JSON 400 (Batch 3, BUG-15)", async () => {
		const res = await (await agent()).post("/login")
			.set("Content-Type", "application/json")
			.send("{not json");
		expect(res.status).toBe(400);
		expect(res.headers["content-type"]).toContain("json");
		expect(res.body).toEqual({ error: "Invalid JSON format" });
	});

	it("text/plain that is not JSON answers the same JSON 400", async () => {
		const res = await (await agent()).post("/login")
			.set("Content-Type", "text/plain")
			.send("hello");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid JSON format" });
	});

	it("a JSON string, array or empty body parses to something without username/password: 400", async () => {
		for (const raw of [JSON.stringify("hello"), "[1,2]", ""]) {
			const res = await (await agent()).post("/login")
				.set("Content-Type", "application/json")
				.send(raw);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Username and password required" });
		}
	});
});

describe("non-string fields", () => {
	it("/auth/reset-password: a numeric token or password answers 400 and changes nothing (Batch 3, B2-R-6)", async () => {
		const numericToken = await (await agent()).post("/auth/reset-password")
			.send({ token: 5, password: "longenough" });
		expect(numericToken.status).toBe(400);
		expect(numericToken.body).toEqual({ error: "Token and password required" });
	
		const user = await createUser();
		const token = await prisma.passwordResetToken.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) } });
		const numericPassword = await (await agent()).post("/auth/reset-password")
			.send({ token: token.id, password: 12_345_678 });
		expect(numericPassword.status).toBe(400);
		expect(numericPassword.body).toEqual({ error: "Token and password required" });
		expect(await prisma.passwordResetToken.count({ where: { id: token.id } })).toBe(1);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: user.password })).status).toBe(200);
	});
});

describe("routing quirks the SPA relies on", () => {
	it("the /api prefix is stripped, so /api/me is the same route as /me", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.get("/api/me");
		expect(res.status).toBe(200);
		expect(res.body.id).toBe(user.id);
		expect((await (await agent()).get("/api/me")).status).toBe(401);
	});
});
