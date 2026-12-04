import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { MAX_PICTURE_FILE_BYTES, MAX_PICTURE_URL_LENGTH } from "../../src/services/user.js";
import { FAKE_GIF, FAKE_JPEG, FAKE_PNG, FAKE_WEBP, createSession, loggedIn, signToken } from "./helpers.js";

const RICH = { droplets: 50_000 };
const COST = 20_000;
/** The 413 answer for a picture over the upload limit (Batch 4, B-19 and B-33). */
const PICTURE_TOO_LARGE = { error: "Image file too large (max 73 KB)", status: 413 };

describe("GET /me/profile-pictures", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("401 without a session", async () => {
		expect((await (await agent()).get("/me/profile-pictures")).status).toBe(401);
	});

	it("lists only the caller's live pictures, newest first, as {id, url}", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		expect((await a.get("/me/profile-pictures")).body).toEqual([]);
		const first = await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,AAAA" } });
		const second = await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,BBBB" } });
		await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,CCCC", deletedAt: new Date(), deletedBy: -2 } });
		await prisma.profilePicture.create({ data: { userId: other.id, url: "data:image/png;base64,DDDD" } });
		const res = await a.get("/me/profile-pictures");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: second.id, url: "data:image/png;base64,BBBB" },
			{ id: first.id, url: "data:image/png;base64,AAAA" }
		]);
	});
});

describe("POST /me/profile-picture", () => {
	it("401 without a session, even with a file attached", async () => {
		const res = await (await agent()).post("/me/profile-picture")
			.attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(401);
	});

	it("400 when the account has fewer than 20 000 droplets — checked before the file (Batch 9: the body agrees with the status)", async () => {
		const { agent: a } = await loggedIn({ droplets: 19_999 });
		const withFile = await a.post("/me/profile-picture")
			.attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
		expect(withFile.status).toBe(400);
		expect(withFile.body).toEqual({ error: "You do not have enough droplets.", status: 400 });
		const withoutFile = await a.post("/me/profile-picture");
		expect(withoutFile.status).toBe(400);
		expect(withoutFile.body).toEqual({ error: "You do not have enough droplets.", status: 400 });
	});

	it("400 'Image file is required' when no file is attached", async () => {
		const { agent: a } = await loggedIn(RICH);
		const res = await a.post("/me/profile-picture")
			.field("note", "no file here");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Image file is required", status: 400 });
	});

	it("a JSON body instead of multipart is 'Image file is required' too", async () => {
		const { agent: a } = await loggedIn(RICH);
		const res = await a.post("/me/profile-picture")
			.send({ image: FAKE_PNG.toString("base64") });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Image file is required", status: 400 });
	});

	it("a file under any field name other than 'image' is refused by multer: JSON 400 'Unexpected field' (Batch 4, B-19; it was a plain-text 500)", async () => {
		const { user, agent: a } = await loggedIn(RICH);
		const res = await a.post("/me/profile-picture")
			.attach("avatar", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Unexpected field", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(RICH.droplets);
	});

	it("404 'User not found' when the session's user row is gone", async () => {
		const user = await createUser({ droplets: 50_000 });
		const session = await createSession(user.id);
		await prisma.user.delete({ where: { id: user.id } });
		const res = await (await agent()).post("/me/profile-picture")
			.set("Cookie", `j=${signToken({ userId: user.id, sessionId: session.id })}`)
			.attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "User not found", status: 404 });
	});

	it("rejects non-image MIME types and wrong extensions through multer: a JSON 400 with the filter message (Batch 4, B-19; it was a plain-text 500)", async () => {
		const { user, agent: a } = await loggedIn(RICH);
		const text = await a.post("/me/profile-picture")
			.attach("image", Buffer.from("hello"), { filename: "a.txt", contentType: "text/plain" });
		expect(text.status).toBe(400);
		expect(text.body).toEqual({ error: "Only image files (JPG, PNG, GIF, WebP) are allowed", status: 400 });
		const extension = await a.post("/me/profile-picture")
			.attach("image", FAKE_PNG, { filename: "a.exe", contentType: "image/png" });
		expect(extension.status).toBe(400);
		expect(extension.body).toEqual({ error: "Invalid file extension", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(RICH.droplets);
	});

	it("rejects files whose bytes do not match the declared image type", async () => {
		const { agent: a } = await loggedIn(RICH);
		const wrongMagic = await a.post("/me/profile-picture")
			.attach("image", FAKE_JPEG, { filename: "a.png", contentType: "image/png" });
		expect(wrongMagic.status).toBe(400);
		expect(wrongMagic.body).toEqual({ error: "Invalid image file content", status: 400 });
		const riffNotWebp = Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4, 0), Buffer.from("WAVE", "ascii"), Buffer.alloc(20, 1)]);
		const notWebp = await a.post("/me/profile-picture")
			.attach("image", riffNotWebp, { filename: "a.webp", contentType: "image/webp" });
		expect(notWebp.status).toBe(400);
		expect(notWebp.body).toEqual({ error: "Invalid image file content", status: 400 });
	});

	it("rejects files over 2 MB through multer: JSON 413 (Batch 4, B-19; it was a plain-text 500 'File too large')", async () => {
		const { user, agent: a } = await loggedIn(RICH);
		const huge = Buffer.concat([FAKE_PNG, Buffer.alloc(2 * 1024 * 1024, 7)]);
		const res = await a.post("/me/profile-picture")
			.attach("image", huge, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(413);
		expect(res.body).toEqual(PICTURE_TOO_LARGE);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(RICH.droplets);
	});

	it("the upload limit matches the data-URL cap: a file one byte over it gets 413 before the droplet check, nothing charged (Batch 4, B-33)", async () => {
		// Before: multer allowed 2 MB, and this file failed only after the upload with "Picture URL too long".
		expect(MAX_PICTURE_FILE_BYTES).toBe(74_982);
		const { user, agent: a } = await loggedIn(RICH);
		const over = Buffer.concat([FAKE_PNG, Buffer.alloc(MAX_PICTURE_FILE_BYTES + 1 - FAKE_PNG.length, 7)]);
		const res = await a.post("/me/profile-picture")
			.attach("image", over, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(413);
		expect(res.body).toEqual(PICTURE_TOO_LARGE);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ droplets: RICH.droplets, picture: null });
		expect(await prisma.profilePicture.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a JPEG of exactly the limit still fits the data-URL cap and is stored (Batch 4, B-33)", async () => {
		const { user, agent: a } = await loggedIn(RICH);
		const largest = Buffer.concat([FAKE_JPEG, Buffer.alloc(MAX_PICTURE_FILE_BYTES - FAKE_JPEG.length, 7)]);
		const res = await a.post("/me/profile-picture")
			.attach("image", largest, { filename: "a.jpg", contentType: "image/jpeg" });
		expect(res.status).toBe(200);
		expect(res.body.pictureUrl.length).toBeLessThanOrEqual(MAX_PICTURE_URL_LENGTH);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(RICH.droplets - COST);
	});

	it("403 for a banned account, before the droplet check; nothing is stored or charged (Batch 2, X-18)", async () => {
		for (const droplets of [RICH.droplets, 0]) {
			const { user, agent: a } = await loggedIn({ droplets });
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing" } });
			const res = await a.post("/me/profile-picture")
				.attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
			expect(res.status).toBe(403);
			expect(res.body).toEqual({ error: "Suspended accounts cannot change their picture", status: 403 });
			expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ picture: null, droplets });
			expect(await prisma.profilePicture.count({ where: { userId: user.id } })).toBe(0);
		}
	});

	it("stores a valid PNG as a data URL, sets it as the current picture and charges 20 000 droplets", async () => {
		const { user, agent: a } = await loggedIn(RICH);
		const res = await a.post("/me/profile-picture")
			.attach("image", FAKE_PNG, { filename: "avatar.png", contentType: "image/png" });
		expect(res.status).toBe(200);
		const expectedUrl = `data:image/png;base64,${FAKE_PNG.toString("base64")}`;
		expect(res.body).toEqual({ success: true, pictureId: expect.any(Number), pictureUrl: expectedUrl });
		const row = await prisma.profilePicture.findUniqueOrThrow({ where: { id: res.body.pictureId } });
		expect(row).toMatchObject({ userId: user.id, url: expectedUrl, deletedAt: null });
		const me = await a.get("/me");
		expect(me.body.picture).toBe(expectedUrl);
		expect(me.body.droplets).toBe(RICH.droplets - COST);
		expect((await a.get("/me/profile-pictures")).body).toEqual([{ id: res.body.pictureId, url: expectedUrl }]);
	});

	it("accepts JPEG, GIF and WebP, with or without a file extension, charging every upload", async () => {
		const { user, agent: a } = await loggedIn({ droplets: 80_000 });
		const uploads: [Buffer, string, string][] = [
			[FAKE_JPEG, "photo.JPEG", "image/jpeg"],
			[FAKE_GIF, "anim.gif", "image/gif"],
			[FAKE_WEBP, "blob", "image/webp"]
		];
		for (const [buffer, filename, contentType] of uploads) {
			const res = await a.post("/me/profile-picture")
				.attach("image", buffer, { filename, contentType });
			expect(res.status).toBe(200);
			expect(res.body.pictureUrl).toBe(`data:${contentType};base64,${buffer.toString("base64")}`);
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(80_000 - 3 * COST);
		expect((await a.get("/me/profile-pictures")).body).toHaveLength(3);
	});

	it("exactly 20 000 droplets is enough and leaves the balance at zero", async () => {
		const { user, agent: a } = await loggedIn({ droplets: COST });
		const res = await a.post("/me/profile-picture")
			.attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(0);
	});
	it("concurrent uploads never drive the balance negative (Batch 3, BUG-34a)", async () => {
		const { user, agent: a } = await loggedIn({ droplets: COST });
		const results = await Promise.all(Array.from({ length: 3 }, () =>
			a.post("/me/profile-picture").attach("image", FAKE_PNG, { filename: "a.png", contentType: "image/png" })
		));
		expect(results.map(r => r.status).sort()).toEqual([200, 400, 400]);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(0);
		expect(await prisma.profilePicture.count({ where: { userId: user.id } })).toBe(1);
	});
});

describe("POST /me/profile-picture/change", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/profile-picture/change")
			.send({})).status).toBe(401);
	});

	it("an empty payload (or null) clears the current picture", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { picture: "data:image/png;base64,AAAA" } });
		const res = await a.post("/me/profile-picture/change")
			.send({});
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).picture).toBeNull();
		expect((await a.get("/me")).body.picture).toBe("");

		await prisma.user.update({ where: { id: user.id }, data: { picture: "data:image/png;base64,AAAA" } });
		expect((await a.post("/me/profile-picture/change")
			.send({ pictureId: null })).status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).picture).toBeNull();
	});

	it("400 'Invalid picture ID' for zero, negatives and strings", async () => {
		const { agent: a } = await loggedIn();
		for (const pictureId of [0, -1, "5"]) {
			const res = await a.post("/me/profile-picture/change")
				.send({ pictureId });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid picture ID", status: 400 });
		}
	});

	it("a fractional pictureId passes the type check and comes back as 'not found'", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/profile-picture/change")
			.send({ pictureId: 0.5 });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Profile picture not found or access denied", status: 400 });
	});

	it("400 'Profile picture not found or access denied' for unknown, foreign and soft-deleted pictures", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other } = await loggedIn();
		const foreign = await prisma.profilePicture.create({ data: { userId: other.id, url: "data:image/png;base64,DDDD" } });
		const binned = await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,CCCC", deletedAt: new Date(), deletedBy: -2 } });
		for (const pictureId of [999_999_999, foreign.id, binned.id]) {
			const res = await a.post("/me/profile-picture/change")
				.send({ pictureId });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Profile picture not found or access denied", status: 400 });
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).picture).toBeNull();
	});

	it("403 for a banned account: it can neither select another picture nor clear the current one (Batch 2, X-18)", async () => {
		const { user, agent: a } = await loggedIn();
		const mine = await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,MINE" } });
		await prisma.user.update({ where: { id: user.id }, data: { picture: "data:image/png;base64,KEEP", banned: true, suspensionReason: "griefing" } });
		for (const body of [{ pictureId: mine.id }, {}, { pictureId: null }]) {
			const res = await a.post("/me/profile-picture/change")
				.send(body);
			expect(res.status).toBe(403);
			expect(res.body).toEqual({ error: "Suspended accounts cannot change their picture", status: 403 });
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).picture).toBe("data:image/png;base64,KEEP");
	});

	it("selects one of the caller's own pictures", async () => {
		const { user, agent: a } = await loggedIn();
		const mine = await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,MINE" } });
		const res = await a.post("/me/profile-picture/change")
			.send({ pictureId: mine.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await a.get("/me")).body.picture).toBe("data:image/png;base64,MINE");
	});
});
