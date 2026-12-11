import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { withRateLimit } from "../auth/helpers.js";
import { staffAgent, UserRole, waitForLog } from "../staff/helpers.js";
import { GALLERY_PUBLISH_LIMIT, GALLERY_RATE_LIMITED, GALLERY_REMOVED_TITLE } from "../../src/routes/template-gallery.js";
import {
	GALLERY_LIMITS, GALLERY_NOT_FOUND, GALLERY_OFFENSIVE, GALLERY_PAGE_SIZE, galleryEntryLocation, GalleryError, galleryPicture,
	normalizeGalleryText, parseGalleryQuery
} from "../../src/services/template-gallery.js";
import { UserService } from "../../src/services/user.js";
import { signedIn } from "./helpers.js";

const NOT_FOUND = { error: GALLERY_NOT_FOUND, status: 404 };
const PNG = solidPng(6, 4, [255, 0, 0, 255]);
const DAY_MS = 24 * 60 * 60 * 1000;
const sha256 = (bytes: Buffer) => createHash("sha256")
	.update(bytes)
	.digest("hex");

/** An account that may publish: older than a day, 500 pixels. */
async function publisher(input: TestUserInput = {}) {
	const session = await signedIn({ pixelsPainted: 500, ...input });
	await prisma.user.update({ where: { id: session.user.id }, data: { createdAt: new Date(Date.now() - DAY_MS - 60_000) } });
	return session;
}

async function template(userId: number, over: { image?: Buffer; mime?: string; gx?: number; gy?: number; w?: number; h?: number } = {}) {
	const image = over.image ?? PNG;
	return prisma.userTemplate.create({
		data: {
			userId, name: "Castle", imageMime: over.mime ?? "image/png", image: new Uint8Array(image), imageHash: sha256(image), naturalW: 6, naturalH: 4,
			gx: over.gx ?? 1000, gy: over.gy ?? 2000, w: over.w ?? 6, h: over.h ?? 4, opacity: 1, visible: true, locked: false, aspectLock: true, disabled: ""
		}
	});
}

let titleCounter = 0;
/** A published entry of a fresh publisher, through the route. */
async function published(over: Record<string, unknown> = {}, who?: Awaited<ReturnType<typeof publisher>>) {
	const author = who ?? await publisher();
	const source = await template(author.user.id);
	titleCounter += 1;
	const res = await author.agent.post("/gallery")
		.send({ templateId: source.id, title: `Castle ${titleCounter}`, description: "A red castle", tags: ["castle", "red"], ...over });
	expect(res.status, JSON.stringify(res.body))
		.toBe(201);
	return { author, source, entry: res.body.entry as { id: number; title: string; imports: number; imageHash: string } };
}

function refused(run: () => unknown): GalleryError {
	try {
		run();
	} catch (error) {
		expect(error)
			.toBeInstanceOf(GalleryError);
		return error as GalleryError;
	}
	throw new Error("expected a GalleryError");
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

describe("normalizeGalleryText", () => {
	const base = { title: "My castle" };

	it("title 3 to 40 characters, spaces collapsed; description up to 200; defaults", () => {
		expect(normalizeGalleryText({ title: "  My \n  castle " }))
			.toEqual({ title: "My castle", description: "", tags: [] });
		expect(normalizeGalleryText({ title: "abc", description: " two\n lines " }).description)
			.toBe("two lines");
		expect(normalizeGalleryText({ title: "n".repeat(40), description: "d".repeat(200) }).title)
			.toHaveLength(40);
		expect(normalizeGalleryText({ title: "😀😀😀" }).title)
			.toBe("😀😀😀");
		for (const title of [undefined, 5, "", "ab", "  a  ", "n".repeat(41), "a\u0000bc"]) {
			expect(refused(() => normalizeGalleryText({ title })).status, JSON.stringify(title))
				.toBe(400);
		}
		expect(refused(() => normalizeGalleryText({ ...base, description: "d".repeat(201) })).message)
			.toBe("The description must be at most 200 characters");
		expect(refused(() => normalizeGalleryText({ ...base, description: 5 })).status)
			.toBe(400);
		for (const bad of [null, "x", []]) {
			expect(refused(() => normalizeGalleryText(bad)).message)
				.toBe("Invalid request");
		}
	});

	it("tags: at most 5, 2 to 16 letters, digits or hyphens, lower case, unique, a leading # goes", () => {
		expect(normalizeGalleryText({ ...base, tags: ["Castle", "#pixel-art", "castle", " 8bit "] }).tags)
			.toEqual(["castle", "pixel-art", "8bit"]);
		expect(normalizeGalleryText({ ...base, tags: ["ñandú", "東京"] }).tags)
			.toEqual(["ñandú", "東京"]);
		for (const tags of ["castle", ["a"], ["n".repeat(17)], ["two words"], ["a,b"], [5], ["a1", "b2", "c3", "d4", "e5", "f6"]]) {
			expect(refused(() => normalizeGalleryText({ ...base, tags })).status, JSON.stringify(tags))
				.toBe(400);
		}
	});

	it("refuses offensive words in the title, the description and the tags", () => {
		for (const body of [{ title: "fuck this" }, { ...base, description: "what the fuck" }, { ...base, tags: ["fuck"] }]) {
			expect(refused(() => normalizeGalleryText(body)).message)
				.toBe(GALLERY_OFFENSIVE);
		}
	});
});

describe("parseGalleryQuery", () => {
	it("defaults, and refuses bad values", () => {
		expect(parseGalleryQuery({}))
			.toEqual({ q: "", sort: "new", before: null, offset: 0 });
		expect(parseGalleryQuery({ q: "  red  castle ", sort: "popular", offset: "48", before: "7" }))
			.toEqual({ q: "red castle", sort: "popular", before: 7, offset: 48 });
		for (const bad of [{ sort: "old" }, { q: "q".repeat(41) }, { offset: "-1" }, { offset: "2401" }, { before: "x" }, { before: "99999999999" }]) {
			expect(refused(() => parseGalleryQuery(bad)).status, JSON.stringify(bad))
				.toBe(400);
		}
	});
});

describe("galleryPicture and galleryEntryLocation", () => {
	it("re-encodes to PNG without metadata, with a thumbnail of at most 256 pixels", async () => {
		const jpeg = await sharp({ create: { width: 600, height: 300, channels: 3, background: "#336699" } })
			.withExif({ IFD0: { Copyright: "secret-owner" } })
			.jpeg()
			.toBuffer();
		expect(jpeg.includes(Buffer.from("secret-owner")))
			.toBe(true);
		const picture = await galleryPicture(jpeg);
		expect(picture.png.subarray(0, 8))
			.toEqual(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
		expect(picture.png.includes(Buffer.from("secret-owner")))
			.toBe(false);
		expect(picture.hash)
			.toBe(sha256(picture.png));
		const meta = await sharp(picture.png)
			.metadata();
		expect([meta.width, meta.height])
			.toEqual([600, 300]);
		const thumb = await sharp(picture.thumb)
			.metadata();
		expect([thumb.format, thumb.width, thumb.height])
			.toEqual(["png", 256, 128]);
		// A small picture is not enlarged.
		expect((await sharp((await galleryPicture(PNG)).thumb)
			.metadata()).width)
			.toBe(6);
	});

	it("400 for bytes that are no picture", async () => {
		await expect(galleryPicture(Buffer.from("not a picture"))).rejects.toMatchObject({ status: 400 });
	});

	it("the centre of the world is latitude 0, longitude 0", () => {
		const centre = galleryEntryLocation({ gx: 1_024_000 - 5, gy: 1_024_000 - 5, width: 10, height: 10 });
		expect(centre.latitude)
			.toBeCloseTo(0, 6);
		expect(centre.longitude)
			.toBeCloseTo(0, 6);
		expect(galleryEntryLocation({ gx: 0, gy: 0, width: 0, height: 0 }).longitude)
			.toBe(-180);
	});
});

describe("POST /gallery", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).post("/gallery")
			.send({ templateId: 1, title: "abc" })).status)
			.toBe(401);
	});

	it("publishes a PNG copy with the place and size of the template; the answer has no private fields", async () => {
		const author = await publisher();
		await prisma.user.update({ where: { id: author.user.id }, data: { nickname: "Painter" } });
		const source = await template(author.user.id, { gx: 5000, gy: 6000, w: 12, h: 8 });
		const res = await author.agent.post("/gallery")
			.send({ templateId: source.id, title: " Red  castle ", description: "Big one", tags: ["Castle"] });
		expect(res.status)
			.toBe(201);
		expect(res.body)
			.toEqual({
				entry: {
					id: expect.any(Number), title: "Red castle", description: "Big one", tags: ["castle"], author: { id: author.user.id, name: "Painter" },
					width: 12, height: 8, gx: 5000, gy: 6000, imports: 0, imageHash: expect.stringMatching(/^[\da-f]{64}$/), createdAt: expect.any(String), removed: false
				}
			});
		const row = await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: res.body.entry.id } });
		expect(row)
			.toMatchObject({ userId: author.user.id, templateId: source.id, tags: "castle", removedBy: null });

		// Changing or deleting the source does not change the entry.
		await prisma.userTemplate.delete({ where: { id: source.id } });
		const a = await agent();
		const shown = await a.get(`/gallery/${row.id}`);
		expect(shown.status)
			.toBe(200);
		expect(shown.body.entry)
			.toEqual({ ...res.body.entry, removed: undefined });
		expect(Object.keys(shown.body.entry)
			.sort())
			.toEqual(["author", "createdAt", "description", "gx", "gy", "height", "id", "imageHash", "imports", "tags", "title", "width"]);
		expect(Object.keys(shown.body.entry.author)
			.sort())
			.toEqual(["id", "name"]);
	});

	it("400 for a refused text or template id; 404 for a template of another account", async () => {
		const author = await publisher();
		const other = await publisher();
		const source = await template(author.user.id);
		const theirs = await template(other.user.id);
		for (const body of [
			{ title: "abc" },
			{ templateId: "1", title: "abc" },
			{ templateId: 0, title: "abc" },
			{ templateId: source.id, title: "ab" },
			{ templateId: source.id, title: "abc", tags: ["x"] },
			{ templateId: source.id, title: "abc", description: "d".repeat(201) }
		]) {
			expect((await author.agent.post("/gallery")
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
		}
		const offensive = await author.agent.post("/gallery")
			.send({ templateId: source.id, title: "fuck castle" });
		expect(offensive.body)
			.toEqual({ error: GALLERY_OFFENSIVE, status: 400 });
		const denied = await author.agent.post("/gallery")
			.send({ templateId: theirs.id, title: "Stolen" });
		expect(denied.body)
			.toEqual({ error: "Template not found", status: 404 });
		expect(await prisma.templateGalleryEntry.count({ where: { userId: author.user.id } }))
			.toBe(0);
	});

	it("403 for an account younger than 24 hours or with fewer than 500 pixels", async () => {
		const young = await signedIn({ pixelsPainted: 9000 });
		const youngTemplate = await template(young.user.id);
		expect((await young.agent.post("/gallery")
			.send({ templateId: youngTemplate.id, title: "abc" })).body)
			.toEqual({ error: "Your account must be at least 24 hours old to publish", status: 403 });
		const idle = await publisher({ pixelsPainted: 499 });
		const idleTemplate = await template(idle.user.id);
		expect((await idle.agent.post("/gallery")
			.send({ templateId: idleTemplate.id, title: "abc" })).body)
			.toEqual({ error: "Paint at least 500 pixels to publish", status: 403 });
	});

	it("403 for a banned or timed-out account", async () => {
		const banned = await publisher({ banned: true });
		const source = await template(banned.user.id);
		const res = await banned.agent.post("/gallery")
			.send({ templateId: source.id, title: "abc" });
		expect(res.body)
			.toEqual({ error: "Suspended accounts cannot use the gallery", status: 403 });
		const timedOut = await publisher();
		await prisma.user.update({ where: { id: timedOut.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
		const theirs = await template(timedOut.user.id);
		expect((await timedOut.agent.post("/gallery")
			.send({ templateId: theirs.id, title: "abc" })).status)
			.toBe(403);
	});

	it("409 at 10 entries, also for parallel requests; an entry that staff removed frees its place", async () => {
		const author = await publisher();
		const source = await template(author.user.id);
		const row = { userId: author.user.id, title: "Filler", image: new Uint8Array(PNG), imageHash: sha256(PNG), thumb: new Uint8Array(PNG), width: 6, height: 4, gx: 0, gy: 0 };
		for (let i = 0; i < 8; i++) await prisma.templateGalleryEntry.create({ data: row });
		const removed = await prisma.templateGalleryEntry.create({ data: { ...row, removedBy: 1, removedAt: new Date() } });
		const results = await Promise.all([1, 2, 3, 4].map(i => author.agent.post("/gallery")
			.send({ templateId: source.id, title: `Parallel ${i}` })));
		expect(results.map(res => res.status)
			.sort())
			.toEqual([201, 201, 409, 409]);
		expect(results.find(res => res.status === 409)!.body)
			.toEqual({ error: "Gallery limit reached (max 10)", status: 409 });
		expect(await prisma.templateGalleryEntry.count({ where: { userId: author.user.id, removedBy: null } }))
			.toBe(10);
		expect(removed.removedBy)
			.toBe(1);
		expect(GALLERY_LIMITS.maxEntries)
			.toBe(10);
	});

	it("429 after 5 publishes in an hour", async () => {
		const author = await publisher();
		const source = await template(author.user.id);
		await withRateLimit(async () => {
			for (let i = 0; i < GALLERY_PUBLISH_LIMIT; i++) {
				expect((await author.agent.post("/gallery")
					.send({ templateId: source.id, title: `Limit ${i}` })).status)
					.toBe(201);
			}
			const res = await author.agent.post("/gallery")
				.send({ templateId: source.id, title: "One more" });
			expect(res.status)
				.toBe(429);
			expect(res.body)
				.toEqual({ error: GALLERY_RATE_LIMITED, status: 429 });
		});
	});
});

describe("GET /gallery", () => {
	it("is public, newest first, 24 per page with a cursor; popular sorts by imports with an offset", async () => {
		await prisma.templateGalleryImport.deleteMany();
		await prisma.templateGalleryEntry.deleteMany();
		const author = await publisher();
		const row = { userId: author.user.id, image: new Uint8Array(PNG), imageHash: sha256(PNG), thumb: new Uint8Array(PNG), width: 6, height: 4, gx: 0, gy: 0 };
		const ids: number[] = [];
		for (let i = 0; i < GALLERY_PAGE_SIZE + 3; i++) {
			ids.push((await prisma.templateGalleryEntry.create({ data: { ...row, title: `Entry ${i}`, imports: i % 5 } })).id);
		}
		const a = await agent();
		const first = await a.get("/gallery");
		expect(first.status)
			.toBe(200);
		expect(first.body.limits)
			.toEqual(GALLERY_LIMITS);
		expect(first.body.entries.map((e: { id: number }) => e.id))
			.toEqual(ids.toReversed()
				.slice(0, 24));
		expect(first.body.nextBefore)
			.toBe(ids[3]);
		expect(first.body.nextOffset)
			.toBeNull();
		const second = await a.get(`/gallery?before=${first.body.nextBefore}`);
		expect(second.body.entries.map((e: { id: number }) => e.id))
			.toEqual([ids[2], ids[1], ids[0]]);
		expect(second.body.nextBefore)
			.toBeNull();

		const popular = await a.get("/gallery?sort=popular");
		const counts = popular.body.entries.map((e: { imports: number }) => e.imports);
		expect(counts)
			.toEqual([...counts].sort((x: number, y: number) => y - x));
		expect(counts[0])
			.toBe(4);
		expect(popular.body.nextOffset)
			.toBe(24);
		expect(popular.body.nextBefore)
			.toBeNull();
		const rest = await a.get("/gallery?sort=popular&offset=24");
		expect(rest.body.entries)
			.toHaveLength(3);
		expect(rest.body.nextOffset)
			.toBeNull();
		expect((await a.get("/gallery?sort=best")).status)
			.toBe(400);
	});

	it("searches the title, the tags and the author's display name; wildcards are plain text", async () => {
		await prisma.templateGalleryImport.deleteMany();
		await prisma.templateGalleryEntry.deleteMany();
		const author = await publisher();
		await prisma.user.update({ where: { id: author.user.id }, data: { nickname: "Zebrafan" } });
		const castle = await published({ title: "Blue fortress", tags: ["medieval"] }, author);
		const plain = await publisher();
		await prisma.user.update({ where: { id: plain.user.id }, data: { nickname: "Plain" } });
		const other = await published({ title: "Sunflower", tags: ["nature"], description: "100% yellow" }, plain);
		const a = await agent();
		const idsOf = async (q: string) => (await a.get(`/gallery?q=${encodeURIComponent(q)}`)).body.entries.map((e: { id: number }) => e.id);
		expect(await idsOf("fortress"))
			.toEqual([castle.entry.id]);
		expect(await idsOf("MEDIEVAL"))
			.toEqual([castle.entry.id]);
		expect(await idsOf("zebra"))
			.toEqual([castle.entry.id]);
		expect(await idsOf("nature"))
			.toEqual([other.entry.id]);
		expect(await idsOf("%"))
			.toEqual([]);
		expect(await idsOf("_"))
			.toEqual([]);
		expect(await idsOf("nothing like this"))
			.toEqual([]);
	});

	it("hides entries that staff removed and entries of banned authors, everywhere", async () => {
		const shown = await published();
		const removed = await published();
		const bannedAuthor = await published();
		await prisma.templateGalleryEntry.update({ where: { id: removed.entry.id }, data: { removedBy: 1, removedAt: new Date() } });
		await prisma.user.update({ where: { id: bannedAuthor.author.user.id }, data: { banned: true } });
		const a = await agent();
		const ids = (await a.get("/gallery")).body.entries.map((e: { id: number }) => e.id);
		expect(ids)
			.toContain(shown.entry.id);
		expect(ids).not.toContain(removed.entry.id);
		expect(ids).not.toContain(bannedAuthor.entry.id);
		for (const hidden of [removed.entry.id, bannedAuthor.entry.id]) {
			expect((await a.get(`/gallery/${hidden}`)).body)
				.toEqual(NOT_FOUND);
			expect((await a.get(`/gallery/${hidden}/image.png`)).status)
				.toBe(404);
			expect((await a.get(`/gallery/${hidden}/thumb.png`)).status)
				.toBe(404);
		}
		expect((await a.get("/gallery/abc")).status)
			.toBe(404);
		expect((await a.get("/gallery/999999999")).status)
			.toBe(404);
	});
});

describe("GET /gallery/:id/image.png and thumb.png", () => {
	it("public PNG with an ETag; 304 when the client has it", async () => {
		const { entry } = await published();
		const a = await agent();
		for (const file of ["image.png", "thumb.png"]) {
			const res = await a.get(`/gallery/${entry.id}/${file}`);
			expect(res.status)
				.toBe(200);
			expect(res.headers["content-type"])
				.toBe("image/png");
			expect(res.headers["cache-control"])
				.toBe("public, max-age=3600");
			expect(res.headers["x-content-type-options"])
				.toBe("nosniff");
			expect(res.headers["etag"])
				.toContain(entry.imageHash);
			expect((res.body as Buffer).subarray(1, 4)
				.toString())
				.toBe("PNG");
			const again = await a.get(`/gallery/${entry.id}/${file}`)
				.set("If-None-Match", res.headers["etag"]!);
			expect(again.status)
				.toBe(304);
		}
		expect(sha256((await a.get(`/gallery/${entry.id}/image.png`)).body as Buffer))
			.toBe(entry.imageHash);
	});
});

describe("GET /gallery/mine", () => {
	it("401 without a session; lists the caller's entries, also removed ones", async () => {
		expect((await (await agent()).get("/gallery/mine")).status)
			.toBe(401);
		const mine = await published();
		const gone = await published({}, mine.author);
		await published();
		await prisma.templateGalleryEntry.update({ where: { id: gone.entry.id }, data: { removedBy: 1, removedAt: new Date() } });
		const res = await mine.author.agent.get("/gallery/mine");
		expect(res.body.entries.map((e: { id: number; removed: boolean }) => [e.id, e.removed]))
			.toEqual([[gone.entry.id, true], [mine.entry.id, false]]);
		expect(res.body.limits)
			.toEqual(GALLERY_LIMITS);
	});
});

describe("POST /gallery/:id/import", () => {
	it("401 without a session; counts once per account, never for the author", async () => {
		const { entry, author } = await published();
		expect((await (await agent()).post(`/gallery/${entry.id}/import`)).status)
			.toBe(401);
		const fan = await signedIn();
		expect((await fan.agent.post(`/gallery/${entry.id}/import`)).body)
			.toEqual({ imports: 1, counted: true });
		expect((await fan.agent.post(`/gallery/${entry.id}/import`)).body)
			.toEqual({ imports: 1, counted: false });
		expect((await author.agent.post(`/gallery/${entry.id}/import`)).body)
			.toEqual({ imports: 1, counted: false });
		const others = await Promise.all([1, 2, 3].map(() => signedIn()));
		await Promise.all(others.map(other => other.agent.post(`/gallery/${entry.id}/import`)));
		expect((await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: entry.id } })).imports)
			.toBe(4);
		expect((await fan.agent.post("/gallery/999999999/import")).body)
			.toEqual(NOT_FOUND);
	});

	it("parallel imports of one account count once", async () => {
		const { entry } = await published();
		const fan = await signedIn();
		const results = await Promise.all([1, 2, 3, 4].map(() => fan.agent.post(`/gallery/${entry.id}/import`)));
		expect(results.filter(res => res.body.counted))
			.toHaveLength(1);
		expect((await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: entry.id } })).imports)
			.toBe(1);
	});
});

describe("POST /gallery/:id/report", () => {
	it("files a ticket about the author with the entry in the notes", async () => {
		const { entry, author } = await published();
		const reporter = await signedIn();
		expect((await (await agent()).post(`/gallery/${entry.id}/report`)).status)
			.toBe(401);
		const res = await reporter.agent.post(`/gallery/${entry.id}/report`)
			.send({ notes: " Copied  from me " });
		expect(res.body)
			.toEqual({ success: true });
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { userId: reporter.user.id } });
		expect(ticket)
			.toMatchObject({ reportedUserId: author.user.id, reason: "inappropriate-content", notes: `Gallery template #${entry.id} "${entry.title}": Copied from me`, resolution: null });
		expect(ticket.image).not.toBeNull();
		// One open report per reporter and player (the limits of a player report).
		expect((await reporter.agent.post(`/gallery/${entry.id}/report`)
			.send({})).status)
			.toBe(409);
	});

	it("400 for own entries, a bad reason or long notes; 403 for a banned reporter; 404 for no entry", async () => {
		const { entry, author } = await published();
		expect((await author.agent.post(`/gallery/${entry.id}/report`)
			.send({})).body)
			.toEqual({ error: "You cannot report your own template", status: 400 });
		const reporter = await signedIn();
		for (const body of [{ reason: "nonsense" }, { reason: "ip-list" }, { notes: 5 }, { notes: "n".repeat(501) }]) {
			expect((await reporter.agent.post(`/gallery/${entry.id}/report`)
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
		}
		expect((await reporter.agent.post("/gallery/999999999/report")
			.send({})).body)
			.toEqual(NOT_FOUND);
		const banned = await signedIn({ banned: true });
		expect((await banned.agent.post(`/gallery/${entry.id}/report`)
			.send({})).status)
			.toBe(403);
		expect(await prisma.ticket.count({ where: { reportedUserId: author.user.id } }))
			.toBe(0);
	});
});

describe("DELETE /gallery/:id", () => {
	it("401 without a session; the author deletes the entry and its import rows for good", async () => {
		const { entry, author } = await published();
		const fan = await signedIn();
		await fan.agent.post(`/gallery/${entry.id}/import`);
		expect((await (await agent()).delete(`/gallery/${entry.id}`)).status)
			.toBe(401);
		expect((await author.agent.delete(`/gallery/${entry.id}`)).body)
			.toEqual({ success: true });
		expect(await prisma.templateGalleryEntry.findUnique({ where: { id: entry.id } }))
			.toBeNull();
		expect(await prisma.templateGalleryImport.count({ where: { entryId: entry.id } }))
			.toBe(0);
		expect((await author.agent.delete(`/gallery/${entry.id}`)).body)
			.toEqual(NOT_FOUND);
	});

	it("403 for another player, and nothing changes", async () => {
		const { entry } = await published();
		const other = await signedIn();
		expect((await other.agent.delete(`/gallery/${entry.id}`)).body)
			.toEqual({ error: "Forbidden", status: 403 });
		expect((await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: entry.id } })).removedBy)
			.toBeNull();
	});

	it("a moderator takes it down: the row stays, the action is logged, the author is told without the moderator's name", async () => {
		const { entry, author } = await published();
		const mod = await staffAgent(UserRole.Moderator);
		expect((await mod.agent.delete(`/gallery/${entry.id}`)).body)
			.toEqual({ success: true });
		const row = await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: entry.id } });
		expect(row.removedBy)
			.toBe(mod.user.id);
		expect(row.removedAt).not.toBeNull();
		const log = await waitForLog("gallery-remove", { targetUserId: author.user.id, actorId: mod.user.id });
		expect(JSON.parse(log!.details))
			.toEqual({ entryId: entry.id, title: entry.title });
		const note = await prisma.notification.findFirstOrThrow({ where: { userId: author.user.id, title: GALLERY_REMOVED_TITLE } });
		expect(note.message)
			.toContain(entry.title);
		expect(note.message).not.toContain(mod.user.name);
		expect(note.sendingUserId)
			.toBe(author.user.id);
		expect((await (await agent()).get(`/gallery/${entry.id}`)).status)
			.toBe(404);
		// A second removal finds nothing; the author still sees it as removed and may delete it.
		expect((await mod.agent.delete(`/gallery/${entry.id}`)).status)
			.toBe(404);
		expect((await author.agent.get("/gallery/mine")).body.entries[0])
			.toMatchObject({ id: entry.id, removed: true });
		expect((await author.agent.delete(`/gallery/${entry.id}`)).body)
			.toEqual({ success: true });
	});

	it("a suspended moderator cannot take an entry down", async () => {
		const { entry } = await published();
		const mod = await staffAgent(UserRole.Moderator, { banned: true });
		expect((await mod.agent.delete(`/gallery/${entry.id}`)).status)
			.toBe(403);
		expect((await prisma.templateGalleryEntry.findUniqueOrThrow({ where: { id: entry.id } })).removedBy)
			.toBeNull();
	});
});

describe("deleting the account", () => {
	it("removes its entries, their import rows and its own imports", async () => {
		const mine = await published();
		const theirs = await published();
		const fan = await signedIn();
		await fan.agent.post(`/gallery/${mine.entry.id}/import`);
		await mine.author.agent.post(`/gallery/${theirs.entry.id}/import`);
		await new UserService(prisma)
			.deleteAccount(mine.author.user.id);
		expect(await prisma.templateGalleryEntry.count({ where: { userId: mine.author.user.id } }))
			.toBe(0);
		expect(await prisma.templateGalleryImport.count({ where: { entryId: mine.entry.id } }))
			.toBe(0);
		expect(await prisma.templateGalleryImport.count({ where: { userId: mine.author.user.id } }))
			.toBe(0);
		expect(await prisma.templateGalleryEntry.count({ where: { id: theirs.entry.id } }))
			.toBe(1);
	});
});
