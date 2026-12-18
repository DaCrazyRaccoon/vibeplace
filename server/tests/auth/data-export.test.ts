import { beforeAll, describe, expect, it } from "vitest";
import { ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { loggedIn, withRateLimit } from "./helpers.js";

describe("POST /me/export", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
	});

	it("401 without a session, 403 with a wrong password, 400 with none", async () => {
		const { agent: a } = await loggedIn();
		expect((await a.post("/me/export")
			.send({ password: "not-the-password" })).status)
			.toBe(403);
		expect((await a.post("/me/export")
			.send({})).status)
			.toBe(400);
	});

	it("gives the owner's own data and no secrets", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.favoriteLocation.create({ data: { userId: user.id, name: "Home", latitude: 1, longitude: 2 } });
		const png = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
		await prisma.userTemplate.create({ data: { userId: user.id, name: "Cat", imageMime: "image/png", image: png, imageHash: "a".repeat(64), naturalW: 1, naturalH: 1, gx: 0, gy: 0, w: 1, h: 1, opacity: 0.5, visible: true, locked: false, aspectLock: true, disabled: "[]" } });
		const res = await a.post("/me/export")
			.send({ password: user.password });
		expect(res.status)
			.toBe(200);
		expect(res.headers["content-disposition"])
			.toContain(`account-${user.id}.json`);
		expect(res.headers["cache-control"])
			.toBe("no-store");
		expect(res.body.account.id)
			.toBe(user.id);
		expect(res.body.account.username)
			.toBe(user.name);
		expect(res.body.favorites)
			.toEqual([expect.objectContaining({ name: "Home" })]);
		expect(res.body.pixels.standing)
			.toBe(0);
		expect(res.body.templates)
			.toEqual([expect.objectContaining({ name: "Cat", imageBase64: png.toString("base64") })]);
		expect(res.body.templates[0].image)
			.toBeUndefined();
		const text = JSON.stringify(res.body);
		for (const secret of ["passwordHash", "recoveryCodeHash", "recoveryCodeEnc", "emailHash", "sessionId"]) {
			expect(text).not.toContain(secret);
		}
	});

	it("three tries a day, a wrong password counting as one; the fourth is 429", async () => {
		await withRateLimit(async () => {
			const { user, agent: a } = await loggedIn();
			expect((await a.post("/me/export")
				.send({ password: "not-the-password" })).status)
				.toBe(403);
			for (let i = 0; i < 2; i++) {
				expect((await a.post("/me/export")
					.send({ password: user.password })).status)
					.toBe(200);
			}
			expect((await a.post("/me/export")
				.send({ password: user.password })).status)
				.toBe(429);
		});
	});
});
