import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { FAVORITE_FOLDER_WRITE_LIMIT, favoriteFolderName, FOLDER_RATE_LIMITED, MAX_FAVORITE_FOLDERS } from "../../src/routes/favorite-folders.js";
import { UserService } from "../../src/services/user.js";
import { loggedIn, withRateLimit } from "./helpers.js";

const NOT_FOUND = { error: "Favorite folder not found", status: 404 };

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

const favourite = (userId: number, folderId: number | null = null, name = "Spot") => prisma.favoriteLocation.create({ data: { userId, name, latitude: 1, longitude: 2, folderId } });
const folder = (userId: number, name = "Trips", position = 0) => prisma.favoriteFolder.create({ data: { userId, name, position } });

describe("favoriteFolderName", () => {
	it("trims, keeps 1 to 24 whole characters, refuses control characters and other types", () => {
		expect(MAX_FAVORITE_FOLDERS)
			.toBe(20);
		expect(favoriteFolderName("  Trips  "))
			.toBe("Trips");
		expect(favoriteFolderName("n".repeat(24)))
			.toHaveLength(24);
		expect(favoriteFolderName("😀".repeat(24)))
			.toBe("😀".repeat(24));
		for (const bad of ["", "   ", "n".repeat(25), "a\nb", "a\u0000", 5, null, undefined, ["a"]]) {
			expect(favoriteFolderName(bad), JSON.stringify(bad))
				.toBeNull();
		}
	});
});

describe("favourite folders: sessions", () => {
	it("401 without a session on every route", async () => {
		const a = await agent();
		for (const path of ["/favorite-folder", "/favorite-folder/rename", "/favorite-folder/delete", "/favorite-folder/reorder", "/favorite-location/move"]) {
			expect((await a.post(path)
				.send({ id: 1, name: "x" })).status, path)
				.toBe(401);
		}
	});
});

describe("POST /favorite-folder", () => {
	it("creates folders at the end, and /me lists them in order with the favourites' folderId", async () => {
		const { user, agent: a } = await loggedIn();
		const first = await a.post("/favorite-folder")
			.send({ name: " Trips " });
		expect(first.status)
			.toBe(200);
		expect(first.body)
			.toEqual({ success: true, folder: { id: expect.any(Number), name: "Trips", position: 0 } });
		const second = await a.post("/favorite-folder")
			.send({ name: "Art" });
		expect(second.body.folder.position)
			.toBe(1);
		const inside = await favourite(user.id, first.body.folder.id);
		const loose = await favourite(user.id);
		const me = (await a.get("/me")).body;
		expect(me.maxFavoriteFolders)
			.toBe(20);
		expect(me.favoriteFolders)
			.toEqual([
				{ id: first.body.folder.id, name: "Trips", position: 0 },
				{ id: second.body.folder.id, name: "Art", position: 1 }
			]);
		expect(me.favoriteLocations)
			.toEqual([
				{ id: inside.id, name: "Spot", latitude: 1, longitude: 2, folderId: first.body.folder.id },
				{ id: loose.id, name: "Spot", latitude: 1, longitude: 2, folderId: null }
			]);
	});

	it("400 for a refused name", async () => {
		const { agent: a } = await loggedIn();
		for (const name of [undefined, "", "  ", "n".repeat(25), 7, "a\tb"]) {
			const res = await a.post("/favorite-folder")
				.send({ name });
			expect(res.status, JSON.stringify(name))
				.toBe(400);
			expect(res.body)
				.toEqual({ error: "Invalid folder name", status: 400 });
		}
	});

	it("403 at 20 folders, also for parallel requests", async () => {
		const { user, agent: a } = await loggedIn();
		for (let i = 0; i < 18; i++) await folder(user.id, `F${i}`, i);
		const results = await Promise.all([1, 2, 3, 4].map(i => a.post("/favorite-folder")
			.send({ name: `P${i}` })));
		expect(results.map(res => res.status)
			.sort())
			.toEqual([200, 200, 403, 403]);
		expect(results.find(res => res.status === 403)!.body)
			.toEqual({ error: "Maximum favorite folders reached", status: 403 });
		expect(await prisma.favoriteFolder.count({ where: { userId: user.id } }))
			.toBe(20);
	});

	it("429 after the write limit of a minute", async () => {
		const { agent: a } = await loggedIn();
		await withRateLimit(async () => {
			for (let i = 0; i < FAVORITE_FOLDER_WRITE_LIMIT; i++) {
				expect((await a.post("/favorite-folder/rename")
					.send({ id: 999_999, name: "x" })).status)
					.toBe(404);
			}
			const res = await a.post("/favorite-folder")
				.send({ name: "x" });
			expect(res.status)
				.toBe(429);
			expect(res.body)
				.toEqual({ error: FOLDER_RATE_LIMITED, status: 429 });
		});
	});
});

describe("rename, delete, reorder", () => {
	it("renames the caller's folder; 400 for a bad id or name; 404 for another account's folder", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		const mine = await folder(user.id);
		const theirs = await folder(other.id, "Theirs");
		const ok = await a.post("/favorite-folder/rename")
			.send({ id: mine.id, name: " Cities " });
		expect(ok.body)
			.toEqual({ success: true, name: "Cities" });
		expect((await prisma.favoriteFolder.findUniqueOrThrow({ where: { id: mine.id } })).name)
			.toBe("Cities");
		expect((await a.post("/favorite-folder/rename")
			.send({ id: "1", name: "x" })).body)
			.toEqual({ error: "Invalid folder ID", status: 400 });
		expect((await a.post("/favorite-folder/rename")
			.send({ id: mine.id, name: "" })).body)
			.toEqual({ error: "Invalid folder name", status: 400 });
		const denied = await a.post("/favorite-folder/rename")
			.send({ id: theirs.id, name: "Mine" });
		expect(denied.status)
			.toBe(404);
		expect(denied.body)
			.toEqual(NOT_FOUND);
		expect((await prisma.favoriteFolder.findUniqueOrThrow({ where: { id: theirs.id } })).name)
			.toBe("Theirs");
	});

	it("deleting a folder keeps its favourites, without a folder; another account's folder is 404 and untouched", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		const mine = await folder(user.id);
		const kept = await folder(user.id, "Kept", 1);
		const inside = await favourite(user.id, mine.id);
		const elsewhere = await favourite(user.id, kept.id);
		const theirs = await folder(other.id);
		const theirSpot = await favourite(other.id, theirs.id);

		expect((await a.post("/favorite-folder/delete")
			.send({ id: theirs.id })).body)
			.toEqual(NOT_FOUND);
		expect((await a.post("/favorite-folder/delete")
			.send({})).body)
			.toEqual({ error: "Invalid folder ID", status: 400 });
		const res = await a.post("/favorite-folder/delete")
			.send({ id: mine.id });
		expect(res.body)
			.toEqual({ success: true });
		expect(await prisma.favoriteFolder.findUnique({ where: { id: mine.id } }))
			.toBeNull();
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: inside.id } })).folderId)
			.toBeNull();
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: elsewhere.id } })).folderId)
			.toBe(kept.id);
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: theirSpot.id } })).folderId)
			.toBe(theirs.id);
		expect((await a.post("/favorite-folder/delete")
			.send({ id: mine.id })).status)
			.toBe(404);
	});

	it("reorder takes exactly the caller's folder ids", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		const one = await folder(user.id, "One", 0);
		const two = await folder(user.id, "Two", 1);
		const theirs = await folder(other.id);
		for (const ids of [undefined, "x", [one.id], [one.id, one.id], [one.id, theirs.id], [one.id, two.id, theirs.id], [one.id, "2"]]) {
			const res = await a.post("/favorite-folder/reorder")
				.send({ ids });
			expect(res.body, JSON.stringify(ids))
				.toEqual({ error: "Invalid folder order", status: 400 });
		}
		expect((await a.post("/favorite-folder/reorder")
			.send({ ids: [two.id, one.id] })).body)
			.toEqual({ success: true });
		expect((await a.get("/me")).body.favoriteFolders.map((f: { name: string }) => f.name))
			.toEqual(["Two", "One"]);
	});
});

describe("POST /favorite-location/move", () => {
	it("moves a favourite into a folder and out again", async () => {
		const { user, agent: a } = await loggedIn();
		const target = await folder(user.id);
		const spot = await favourite(user.id);
		expect((await a.post("/favorite-location/move")
			.send({ id: spot.id, folderId: target.id })).body)
			.toEqual({ success: true, folderId: target.id });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: spot.id } })).folderId)
			.toBe(target.id);
		expect((await a.post("/favorite-location/move")
			.send({ id: spot.id, folderId: null })).body)
			.toEqual({ success: true, folderId: null });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: spot.id } })).folderId)
			.toBeNull();
	});

	it("400 for bad ids; 404 for a folder or a favourite of another account", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		const mine = await folder(user.id);
		const theirs = await folder(other.id);
		const spot = await favourite(user.id);
		const theirSpot = await favourite(other.id);
		expect((await a.post("/favorite-location/move")
			.send({ folderId: mine.id })).body)
			.toEqual({ error: "Invalid location ID", status: 400 });
		for (const folderId of [undefined, "1", 0, 1.5]) {
			expect((await a.post("/favorite-location/move")
				.send({ id: spot.id, folderId })).body, String(folderId))
				.toEqual({ error: "Invalid folder ID", status: 400 });
		}
		expect((await a.post("/favorite-location/move")
			.send({ id: spot.id, folderId: theirs.id })).body)
			.toEqual(NOT_FOUND);
		expect((await a.post("/favorite-location/move")
			.send({ id: theirSpot.id, folderId: mine.id })).body)
			.toEqual({ error: "Favorite location not found", status: 404 });
		expect((await prisma.favoriteLocation.findUniqueOrThrow({ where: { id: theirSpot.id } })).folderId)
			.toBeNull();
	});

	it("/me treats a folder that is gone as no folder", async () => {
		const { user, agent: a } = await loggedIn();
		const spot = await favourite(user.id, 987_654);
		expect((await a.get("/me")).body.favoriteLocations)
			.toEqual([{ id: spot.id, name: "Spot", latitude: 1, longitude: 2, folderId: null }]);
	});
});

describe("deleting the account", () => {
	it("removes its folders", async () => {
		const { user } = await loggedIn();
		await folder(user.id);
		await new UserService(prisma)
			.deleteAccount(user.id);
		expect(await prisma.favoriteFolder.count({ where: { userId: user.id } }))
			.toBe(0);
	});
});
