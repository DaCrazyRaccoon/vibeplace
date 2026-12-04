import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import {
	ARCHIVE_MAX_LEVEL, archiveDir, archiveIntervalHours, archiveKeepDays, FULL_EVERY, getArchivedTile, isSnapshotId, listSnapshots,
	pruneSnapshots, runScheduledSnapshot, snapshotDue, snapshotIdOf, takeSnapshot
} from "../../src/services/archive.js";
import { PixelService } from "../../src/services/pixel.js";
import { alphaAt, decodePng, ensureTileRow, isFullyTransparent, paletteRgba, rgbaAt } from "./helpers.js";

const BAD_REQUEST = { error: "Bad Request", status: 400 };
const IMMUTABLE = "public, max-age=31536000, immutable";

async function countBlobs(dir: string): Promise<number> {
	let count = 0;
	for (const folder of await fs.readdir(path.join(dir, "blobs"))) {
		count += (await fs.readdir(path.join(dir, "blobs", folder))).length;
	}
	return count;
}

describe("services/archive (pure helpers)", () => {
	it("names a snapshot after its UTC minute", () => {
		expect(snapshotIdOf(new Date("2026-12-04T09:05:59.999Z"))).toBe("20261204-0905");
		expect(isSnapshotId("20261204-0905")).toBe(true);
		for (const bad of ["", "2026", "20261204", "20261204-09050", "../20261204-0905", "20261204_0905"]) {
			expect(isSnapshotId(bad), bad).toBe(false);
		}
	});

	it("is due once per period counted from midnight UTC", () => {
		const last = new Date("2026-12-04T00:01:00Z");
		expect(snapshotDue(null, last, 24)).toBe(true);
		expect(snapshotDue(last, new Date("2026-12-04T23:59:00Z"), 24)).toBe(false);
		expect(snapshotDue(last, new Date("2026-12-05T00:00:30Z"), 24)).toBe(true);
		// Weekly periods start on Thursday 00:00 UTC (1970-01-01 was a Thursday).
		expect(snapshotDue(last, new Date("2026-12-09T23:00:00Z"), 168)).toBe(false);
		expect(snapshotDue(last, new Date("2026-12-10T00:00:30Z"), 168)).toBe(true);
		// 0 = no scheduled snapshots.
		expect(snapshotDue(null, last, 0)).toBe(false);
	});

	it("reads its settings from the environment with safe defaults", () => {
		const saved = { ...process.env };
		try {
			delete process.env["ARCHIVE_INTERVAL_HOURS"];
			delete process.env["ARCHIVE_KEEP_DAYS"];
			delete process.env["ARCHIVE_DIR"];
			expect(archiveIntervalHours()).toBe(0);
			expect(archiveKeepDays()).toBe(0);
			expect(archiveDir()).toBe(path.resolve("archive"));
			process.env["ARCHIVE_INTERVAL_HOURS"] = "24";
			process.env["ARCHIVE_KEEP_DAYS"] = "365";
			expect(archiveIntervalHours()).toBe(24);
			expect(archiveKeepDays()).toBe(365);
		} finally {
			process.env = saved;
		}
	});
});

describe("canvas archive", () => {
	let dir: string;
	let painterId: number;
	let service: PixelService;
	const savedDir = process.env["ARCHIVE_DIR"];
	const savedInterval = process.env["ARCHIVE_INTERVAL_HOURS"];

	const day = (n: number) => new Date(Date.UTC(2026, 0, n, 0, 1));

	beforeAll(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "openplace-archive-test-"));
		process.env["ARCHIVE_DIR"] = dir;
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		painterId = (await createUser()).id;
		await ensureTileRow(1024, 1024);
		await ensureTileRow(300, 700);
		await prisma.pixel.createMany({
			data: [
				{ season: 0, tileX: 1024, tileY: 1024, x: 0, y: 0, colorId: 5, paintedBy: painterId },
				{ season: 0, tileX: 300, tileY: 700, x: 10, y: 10, colorId: 9, paintedBy: painterId }
			]
		});
		service = new PixelService(prisma);
		await service.updatePixelTile(1024, 1024);
		await service.updatePixelTile(300, 700);
	});

	afterAll(async () => {
		if (savedDir === undefined) delete process.env["ARCHIVE_DIR"];
		else process.env["ARCHIVE_DIR"] = savedDir;
		if (savedInterval === undefined) delete process.env["ARCHIVE_INTERVAL_HOURS"];
		else process.env["ARCHIVE_INTERVAL_HOURS"] = savedInterval;
		await fs.rm(dir, { recursive: true, force: true });
	});

	it("lists no snapshots before the first one", async () => {
		const res = await (await agent()).get("/archive/snapshots");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ snapshots: [] });
		expect((await (await agent()).get("/files/s0/archive/20260101-0001/tiles/1024/1024.png")).status).toBe(404);
	});

	it("stores the native tiles and the whole pyramid above them", async () => {
		const result = await takeSnapshot(prisma, { now: day(1) });
		expect(result.id).toBe("20260101-0001");
		expect(result.tiles).toBe(2);
		// 2 native tiles, 7 live overview levels above each (no shared ancestor), then
		// levels 8..11: two tiles at 8, 9 and 10 (x 1 and 4, 0 and 2, 0 and 1), one at 11.
		expect(result.entries).toBe(2 + 2 * 7 + 7);
		expect(result.parent).toBeNull();
		expect(result.newBlobs).toBe(await countBlobs(dir));
		expect(await listSnapshots()).toHaveLength(1);

		const res = await (await agent()).get("/archive/snapshots");
		expect(res.headers["cache-control"]).toBe("public, max-age=60");
		expect(res.body).toEqual({ snapshots: [{ id: "20260101-0001", takenAt: day(1).toISOString(), tiles: 2 }] });
	});

	it("serves a snapshot's native tile byte for byte, cacheable for good", async () => {
		const a = await agent();
		const live = await a.get("/files/s0/tiles/1024/1024.png");
		const archived = await a.get("/files/s0/archive/20260101-0001/tiles/1024/1024.png");
		expect(archived.status).toBe(200);
		expect(archived.headers["content-type"]).toBe("image/png");
		expect(archived.headers["cache-control"]).toBe(IMMUTABLE);
		expect(Buffer.compare(archived.body as Buffer, live.body as Buffer)).toBe(0);
	});

	it("keeps a single pixel visible at every overview level", async () => {
		const a = await agent();
		expect(ARCHIVE_MAX_LEVEL).toBe(11);
		for (let level = 1; level <= ARCHIVE_MAX_LEVEL; level++) {
			const res = await a.get(`/files/s0/archive/20260101-0001/overview/${level}/${1024 >> level}/${1024 >> level}.png`);
			expect(res.status, `level ${level}`).toBe(200);
			const image = await decodePng(res.body as Buffer);
			// World pixel 1024000 of 2048000: the middle of the level-11 tile.
			const offset = ((1024 % 2 ** level) * 1000) / 2 ** level;
			expect(rgbaAt(image, offset, offset), `level ${level}`).toEqual(paletteRgba(5));
		}
	});

	it("serves a transparent tile for an empty area of a snapshot", async () => {
		const a = await agent();
		for (const url of ["/files/s0/archive/20260101-0001/tiles/5/5.png", "/files/s0/archive/20260101-0001/overview/3/1/1.png"]) {
			const res = await a.get(url);
			expect(res.status, url).toBe(200);
			expect(res.headers["cache-control"], url).toBe(IMMUTABLE);
			expect(isFullyTransparent(await decodePng(res.body as Buffer)), url).toBe(true);
		}
	});

	it("rejects bad ids and positions, and answers 404 for an unknown snapshot", async () => {
		const a = await agent();
		for (const url of [
			"/files/s1/archive/20260101-0001/tiles/0/0.png",
			"/files/s0/archive/latest/tiles/0/0.png",
			"/files/s0/archive/20260101-0001/tiles/2048/0.png",
			"/files/s0/archive/20260101-0001/tiles/0/-1.png",
			"/files/s0/archive/20260101-0001/overview/0/0/0.png",
			"/files/s0/archive/20260101-0001/overview/12/0/0.png",
			"/files/s0/archive/20260101-0001/overview/7/16/0.png",
			"/files/s0/archive/20260101-0001/overview/11/1/0.png"
		]) {
			const res = await a.get(url);
			expect(res.status, url).toBe(400);
			expect(res.body, url).toEqual(BAD_REQUEST);
		}
		expect((await a.get("/files/s0/archive/20250101-0001/tiles/0/0.png")).status).toBe(404);
		expect((await a.get("/files/s0/archive/20250101-0001/overview/1/0/0.png")).status).toBe(404);
	});

	it("adds nothing for a canvas that did not change", async () => {
		const blobs = await countBlobs(dir);
		const result = await takeSnapshot(prisma, { now: day(2) });
		expect(result.newBlobs).toBe(0);
		expect(result.newBytes).toBe(0);
		expect(result.parent).toBe("20260101-0001");
		expect(result.entries).toBe(23);
		expect(await countBlobs(dir)).toBe(blobs);
		// The manifest of an unchanged day is a few bytes.
		expect((await fs.stat(path.join(dir, "snapshots", "20260102-0001.json.gz"))).size).toBeLessThan(200);
	});

	it("does not redraw an overview tile that is old but up to date", async () => {
		// Older than OVERVIEW_TTL_MS: a map request would render it again, a snapshot must not.
		await prisma.$executeRaw`UPDATE OverviewTile SET updatedAt = '2020-01-01 00:00:00.000'`;
		const before = await prisma.overviewTile.count({ where: { updatedAt: { lt: new Date("2021-01-01") } } });
		expect(before).toBe(14);
		const result = await takeSnapshot(prisma, { now: new Date(Date.UTC(2026, 0, 2, 12, 0)) });
		expect(result.newBlobs).toBe(0);
		expect(await prisma.overviewTile.count({ where: { updatedAt: { lt: new Date("2021-01-01") } } })).toBe(14);
	});

	it("refuses a second snapshot in the same minute and one older than the newest", async () => {
		await expect(takeSnapshot(prisma, { now: day(2) })).rejects.toThrow(/exists already/);
		await expect(takeSnapshot(prisma, { now: day(1) })).rejects.toThrow(/older than the newest|exists already/);
		await expect(takeSnapshot(prisma, { now: new Date(Date.UTC(2025, 5, 1)) })).rejects.toThrow(/older than the newest/);
		expect(await listSnapshots()).toHaveLength(3);
	});

	it("stores only the changed tile and its ancestors, and keeps the old snapshot as it was", async () => {
		const before = await getArchivedTile("20260102-0001", 0, 1024, 1024);
		await prisma.pixel.create({ data: { season: 0, tileX: 1024, tileY: 1024, x: 500, y: 500, colorId: 12, paintedBy: painterId } });
		await service.updatePixelTile(1024, 1024);

		const result = await takeSnapshot(prisma, { now: day(3) });
		// At most the native tile and its 11 ancestors; the other tile's images are reused.
		expect(result.newBlobs).toBeGreaterThan(0);
		expect(result.newBlobs).toBeLessThanOrEqual(12);
		expect(result.entries).toBe(23);

		const a = await agent();
		const old = await decodePng((await a.get("/files/s0/archive/20260102-0001/tiles/1024/1024.png")).body as Buffer);
		const now = await decodePng((await a.get("/files/s0/archive/20260103-0001/tiles/1024/1024.png")).body as Buffer);
		expect(alphaAt(old, 500, 500)).toBe(0);
		expect(rgbaAt(now, 500, 500)).toEqual(paletteRgba(12));
		expect(Buffer.compare((await getArchivedTile("20260102-0001", 0, 1024, 1024))!, before!)).toBe(0);
		// The untouched tile is the same image in every snapshot.
		const first = await a.get("/files/s0/archive/20260101-0001/tiles/300/700.png");
		const third = await a.get("/files/s0/archive/20260103-0001/tiles/300/700.png");
		expect(Buffer.compare(first.body as Buffer, third.body as Buffer)).toBe(0);
	});

	it("drops a tile that lost its row from later snapshots only", async () => {
		await prisma.pixel.deleteMany({ where: { tileX: 300, tileY: 700 } });
		await prisma.tile.deleteMany({ where: { x: 300, y: 700 } });
		await prisma.overviewTile.deleteMany({});
		const result = await takeSnapshot(prisma, { now: day(4) });
		expect(result.tiles).toBe(1);
		expect(result.entries).toBe(12);
		expect(await getArchivedTile("20260104-0001", 0, 300, 700)).toBeNull();
		expect(await getArchivedTile("20260103-0001", 0, 300, 700)).toBeInstanceOf(Buffer);
	});

	it("takes a scheduled snapshot only when a new period began", async () => {
		process.env["ARCHIVE_INTERVAL_HOURS"] = "24";
		expect(await runScheduledSnapshot(prisma, new Date(Date.UTC(2026, 0, 4, 23, 0)))).toBeNull();
		const result = await runScheduledSnapshot(prisma, new Date(Date.UTC(2026, 0, 5, 0, 3)));
		expect(result?.id).toBe("20260105-0003");
		process.env["ARCHIVE_INTERVAL_HOURS"] = "0";
		expect(await runScheduledSnapshot(prisma, new Date(Date.UTC(2026, 0, 9)))).toBeNull();
	});

	it("writes a complete manifest every FULL_EVERY snapshots", async () => {
		// Snapshots so far: 6 (1 complete + 5 deltas).
		for (let n = 6; n <= FULL_EVERY; n++) await takeSnapshot(prisma, { now: day(n) });
		const snapshots = await listSnapshots();
		expect(snapshots).toHaveLength(FULL_EVERY + 1);
		expect(snapshots.filter(snapshot => snapshot.parent === null).map(snapshot => snapshot.id))
			.toEqual(["20260101-0001", snapshotIdOf(day(FULL_EVERY))]);
		expect(await getArchivedTile(snapshotIdOf(day(FULL_EVERY - 1)), 0, 1024, 1024)).toBeInstanceOf(Buffer);
	});

	it("prunes old snapshots, keeps the rest readable and deletes unused images", async () => {
		const blobs = await countBlobs(dir);
		// Keep days 3.. (cutoff = day 33 minus 30 days = day 3).
		const removed = await pruneSnapshots(30, { now: day(33) });
		expect(removed).toBe(3);
		const snapshots = await listSnapshots();
		expect(snapshots[0]!.id).toBe("20260103-0001");
		// The oldest kept manifest was a delta of a removed one: it is complete now.
		expect(snapshots[0]!.parent).toBeNull();
		// Only the removed snapshots showed the first image of tile 1024/1024. Its 7 ancestors
		// had the same content (one pixel at 0,0), so all eight were one stored image.
		expect(await countBlobs(dir)).toBeLessThan(blobs);
		expect(await getArchivedTile("20260101-0001", 0, 1024, 1024)).toBeUndefined();
		const image = await decodePng((await getArchivedTile("20260103-0001", 0, 1024, 1024))!);
		expect(rgbaAt(image, 500, 500)).toEqual(paletteRgba(12));
		expect(await getArchivedTile("20260103-0001", 0, 300, 700)).toBeInstanceOf(Buffer);
		expect(await getArchivedTile("20260104-0001", 0, 300, 700)).toBeNull();
		expect(await getArchivedTile("20260104-0001", 3, 128, 128)).toBeInstanceOf(Buffer);
		await expect(fs.access(path.join(dir, "snapshots", "20260101-0001.json.gz"))).rejects.toThrow();
	});

	it("always keeps the newest snapshot", async () => {
		const removed = await pruneSnapshots(1, { now: new Date(Date.UTC(2030, 0, 1)) });
		const snapshots = await listSnapshots();
		expect(removed).toBe(FULL_EVERY + 1 - 3 - 1);
		expect(snapshots).toHaveLength(1);
		expect(snapshots[0]!.parent).toBeNull();
		expect(await getArchivedTile(snapshots[0]!.id, 0, 1024, 1024)).toBeInstanceOf(Buffer);
		// 1 native tile + 11 ancestors are all that is left (fewer files where two levels look the same).
		expect(await countBlobs(dir)).toBeLessThanOrEqual(12);
		for (let level = 1; level <= ARCHIVE_MAX_LEVEL; level++) {
			expect(await getArchivedTile(snapshots[0]!.id, level, 1024 >> level, 1024 >> level), `level ${level}`).toBeInstanceOf(Buffer);
		}
	});
});
