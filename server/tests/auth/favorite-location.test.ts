import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { maxFavoriteLocationsFor } from "../../src/services/user.js";
import { loggedIn } from "./helpers.js";

describe("maxFavoriteLocationsFor", () => {
	it("is 10 base slots plus one per ten DISPLAYED levels ((pixels/30)^0.65 + 1)", () => {
		expect(maxFavoriteLocationsFor(0)).toBe(10);
		expect(maxFavoriteLocationsFor(-5)).toBe(10);
		expect(maxFavoriteLocationsFor(881)).toBe(10);
		expect(maxFavoriteLocationsFor(882)).toBe(11);
		expect(maxFavoriteLocationsFor(10_000)).toBe(14);
		expect(maxFavoriteLocationsFor(100_000)).toBe(29);
	});
});

describe("POST /favorite-location", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("401 without a session", async () => {
		expect((await (await agent()).post("/favorite-location")
			.send({ latitude: 1, longitude: 2 })).status).toBe(401);
	});

	it("400 'Invalid coordinates' unless latitude and longitude are numbers", async () => {
		const { agent: a } = await loggedIn();
		for (const body of [{}, { latitude: "1", longitude: 2 }, { latitude: 1 }, { latitude: 1, longitude: null }]) {
			const res = await a.post("/favorite-location")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid coordinates", status: 400 });
		}
	});

	it("creates the favourite, answers its id, and /me lists it", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/favorite-location")
			.send({ latitude: 48.85, longitude: 2.35, name: "Paris" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: expect.any(Number), success: true });
		const row = await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: res.body.id } });
		expect(row).toMatchObject({ userId: user.id, latitude: 48.85, longitude: 2.35, name: "Paris" });
		expect((await a.get("/me")).body.favoriteLocations).toEqual([{ id: res.body.id, name: "Paris", latitude: 48.85, longitude: 2.35, folderId: null }]);
	});

	it("a missing or non-string name is stored as an empty string; names are trimmed and capped at 64 like /rename (Batch 3, B2-29)", async () => {
		const { agent: a } = await loggedIn();
		for (const name of [undefined, "", 0, false, 12]) {
			const res = await a.post("/favorite-location")
				.send({ latitude: 1, longitude: 2, name });
			expect(res.status).toBe(200);
			expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: res.body.id } })).name).toBe("");
		}
		const spaced = await a.post("/favorite-location")
			.send({ latitude: 1, longitude: 2, name: "  spaced  " });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: spaced.body.id } })).name).toBe("spaced");
		const long = await a.post("/favorite-location")
			.send({ latitude: 1, longitude: 2, name: "n".repeat(192) });
		expect(long.status).toBe(200);
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: long.body.id } })).name).toHaveLength(64);
	});

	it("answers 400 for coordinates that are not finite numbers inside the world (Batch 3, B2-29)", async () => {
		const { agent: a } = await loggedIn();
		for (const body of [{ latitude: 999.5, longitude: -999.5 }, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: "1", longitude: 2 }, { latitude: 1 }]) {
			const res = await a.post("/favorite-location").send(body);
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.body, JSON.stringify(body)).toEqual({ error: "Invalid coordinates", status: 400 });
		}
		const edge = await a.post("/favorite-location").send({ latitude: -90, longitude: 180 });
		expect(edge.status).toBe(200);
	});
	it("stores in-range coordinates verbatim", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/favorite-location")
			.send({ latitude: 45.5, longitude: -73.6 });
		expect(res.status).toBe(200);
		expect(await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: res.body.id } })).toMatchObject({ latitude: 45.5, longitude: -73.6 });
	});

	it("403 'Maximum favorite locations reached' beyond the cap, which grows with pixels painted", async () => {
		const { user, agent: a } = await loggedIn();
		for (let i = 0; i < 10; i++) {
			await prisma.favoriteLocation.create({ data: { userId: user.id, latitude: i, longitude: i } });
		}
		const denied = await a.post("/favorite-location")
			.send({ latitude: 1, longitude: 2 });
		expect(denied.status).toBe(403);
		expect(denied.body).toEqual({ error: "Maximum favorite locations reached", status: 403 });
		expect(await prisma.favoriteLocation.count({ where: { userId: user.id } })).toBe(10);

		await prisma.user.update({ where: { id: user.id }, data: { pixelsPainted: 900 } });
		expect((await a.post("/favorite-location")
			.send({ latitude: 1, longitude: 2 })).status).toBe(200);
		expect((await a.post("/favorite-location")
			.send({ latitude: 1, longitude: 2 })).status).toBe(403);
	});
});

describe("POST /favorite-location/rename", () => {
	async function favourite(userId: number, name = "Old") {
		return prisma.favoriteLocation.create({ data: { userId, name, latitude: 1, longitude: 2 } });
	}

	it("401 without a session", async () => {
		expect((await (await agent()).post("/favorite-location/rename")
			.send({ id: 1, name: "x" })).status).toBe(401);
	});

	it("400 'Invalid location ID' when the id does not parse as an integer", async () => {
		const { agent: a } = await loggedIn();
		for (const body of [{}, { id: "abc" }, { id: null }]) {
			const res = await a.post("/favorite-location/rename")
				.send({ ...body, name: "x" });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid location ID", status: 400 });
		}
	});

	it("404 for another user's favourite or an unknown id — the other row is untouched", async () => {
		const { user: owner } = await loggedIn();
		const { agent: a } = await loggedIn();
		const theirs = await favourite(owner.id);
		const res = await a.post("/favorite-location/rename")
			.send({ id: theirs.id, name: "Mine" });
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Favorite location not found", status: 404 });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: theirs.id } })).name).toBe("Old");
		expect((await a.post("/favorite-location/rename")
			.send({ id: 999_999_999, name: "x" })).status).toBe(404);
	});

	it("renames with the name trimmed and capped at 64 characters; a non-string name becomes empty", async () => {
		const { user, agent: a } = await loggedIn();
		const fav = await favourite(user.id);
		const res = await a.post("/favorite-location/rename")
			.send({ id: fav.id, name: `  ${"x".repeat(70)}  ` });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, name: "x".repeat(64) });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: fav.id } })).name).toBe("x".repeat(64));

		expect((await a.post("/favorite-location/rename")
			.send({ id: fav.id, name: 42 })).body).toEqual({ success: true, name: "" });
		expect((await a.post("/favorite-location/rename")
			.send({ id: fav.id })).body).toEqual({ success: true, name: "" });
	});

	it("parses the id with parseInt, so a numeric string with trailing junk still resolves", async () => {
		const { user, agent: a } = await loggedIn();
		const fav = await favourite(user.id);
		const res = await a.post("/favorite-location/rename")
			.send({ id: `${fav.id}abc`, name: "Parsed" });
		expect(res.status).toBe(200);
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: fav.id } })).name).toBe("Parsed");
	});
});

describe("POST /favorite-location/delete", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).post("/favorite-location/delete")
			.send({ id: 1 })).status).toBe(401);
	});

	it("400 'Invalid location ID' when the id does not parse", async () => {
		const { agent: a } = await loggedIn();
		for (const body of [{}, { id: "abc" }]) {
			const res = await a.post("/favorite-location/delete")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid location ID", status: 400 });
		}
	});

	it("404 for another user's favourite (row kept) and for an unknown id", async () => {
		const { user: owner } = await loggedIn();
		const { agent: a } = await loggedIn();
		const theirs = await prisma.favoriteLocation.create({ data: { userId: owner.id, latitude: 1, longitude: 2 } });
		const res = await a.post("/favorite-location/delete")
			.send({ id: theirs.id });
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Favorite location not found", status: 404 });
		expect(await prisma.favoriteLocation.count({ where: { id: theirs.id } })).toBe(1);
	});

	it("deletes the favourite once; a repeat is 404", async () => {
		const { user, agent: a } = await loggedIn();
		const fav = await prisma.favoriteLocation.create({ data: { userId: user.id, latitude: 1, longitude: 2 } });
		const res = await a.post("/favorite-location/delete")
			.send({ id: fav.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.favoriteLocation.count({ where: { id: fav.id } })).toBe(0);
		expect((await a.post("/favorite-location/delete")
			.send({ id: fav.id })).status).toBe(404);
		expect((await a.get("/me")).body.favoriteLocations).toEqual([]);
	});
});
