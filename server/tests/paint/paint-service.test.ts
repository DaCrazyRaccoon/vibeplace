import request from "supertest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { getOverviewTile } from "../../src/services/overview.js";
import { EVENT_LOW_COOLDOWN_MS, invalidateEventCache } from "../../src/services/game-event.js";
import { LEVEL_UP_DROPLETS_REWARD, LEVEL_UP_MAX_CHARGES_REWARD } from "../../src/config/pixel.js";
import { UserRole } from "../../src/types/index.js";
import { alphaAt, decodePng, ensureTileRow, getUser, ipv4ToNumber, NO_RECHARGE_COOLDOWN_MS, paletteRgba, readTile, rgbaAt } from "./helpers.js";

const LOCAL = { ip: "127.0.0.1" };
const CHARGE_ERROR = "attempted to paint more pixels than there was charges.";

/** A MariaDB deadlock in a raw statement, as Prisma reports it (P2010, server code 1213). */
const DEADLOCK = Object.assign(new Error("\nInvalid `prisma.$executeRaw()` invocation:\n\n\nRaw query failed. Code: `1213`. Message: `Deadlock found when trying to get lock; try restarting transaction`"), {
	code: "P2010",
	meta: { code: "1213", message: "Deadlock found when trying to get lock; try restarting transaction" }
});

/** A user row with no noticeable recharge, created without an HTTP session. */
async function painterRow(input: TestUserInput & { chargesLastUpdatedAt?: Date } = {}) {
	const { chargesLastUpdatedAt, ...userInput } = input;
	const created = await createUser(userInput);
	return prisma.user.update({
		where: { id: created.id },
		data: {
			chargesCooldownMs: NO_RECHARGE_COOLDOWN_MS,
			...(chargesLastUpdatedAt === undefined ? {} : { chargesLastUpdatedAt })
		}
	});
}

function row(count: number, y = 0, colorId = 1): { colors: number[]; coords: number[] } {
	const colors: number[] = [];
	const coords: number[] = [];
	for (let i = 0; i < count; i++) {
		colors.push(colorId);
		coords.push(i, y);
	}
	return { colors, coords };
}

let tileCounter = 0;
function tile(): { tileX: number; tileY: number } {
	tileCounter += 1;
	return { tileX: 200 + tileCounter, tileY: 600 };
}

describe("PixelService called directly", () => {
	const service = new PixelService(prisma);

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("paintPixels input guards", () => {
		it("rejects colors or coords that are not arrays with Bad Request", async () => {
			const user = await painterRow();
			const t = tile();
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: 5 as unknown as number[], coords: [1, 1] })).rejects.toThrow("Bad Request");
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: undefined as unknown as number[] })).rejects.toThrow("Bad Request");
		});

		it("rejects coords whose length is not twice the colors length", async () => {
			const user = await painterRow();
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1] })).rejects.toThrow("Bad Request");
		});

		it("throws refresh for a user id that does not exist", async () => {
			await expect(service.paintPixels({ userId: 999_999, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toThrow("refresh");
		});

		it("throws banned for a banned or timed-out user without writing a row", async () => {
			const banned = await painterRow({ banned: true });
			const t = tile();
			await expect(service.paintPixels({ userId: banned.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).rejects.toThrow("banned");
			const created = await painterRow();
			const timedOut = await prisma.user.update({ where: { id: created.id }, data: { timeoutUntil: new Date(Date.now() + 3_600_000) } });
			await expect(service.paintPixels({ userId: timedOut.id, ...LOCAL }, { ...t, colors: [5], coords: [2, 2] })).rejects.toThrow("banned");
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
			expect(await readTile(t.tileX, t.tileY)).toBeNull();
		});

		it("does not treat the Tor country code as a ban while BLOCK_TOR is off", async () => {
			const user = await painterRow();
			const t = tile();
			const result = await service.paintPixels({ userId: user.id, ip: "203.0.113.50", country: "T1" }, { ...t, colors: [5], coords: [1, 1] });
			expect(result).toEqual({ painted: 1 });
		});
	});

	describe("level rewards", () => {
		it("pays the droplet reward once but the max-charge reward per level when one paint jumps two levels", async () => {
			expect(LEVEL_UP_DROPLETS_REWARD).toBe(500);
			expect(LEVEL_UP_MAX_CHARGES_REWARD).toBe(2);
			const user = await painterRow({ currentCharges: 90, maxCharges: 90, droplets: 0 });
			expect(user.level).toBe(1);
			const { colors, coords } = row(90);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors, coords })).toEqual({ painted: 90 });
			const after = await getUser(user.id);
			expect(after.pixelsPainted).toBe(90);
			expect(after.level).toBeCloseTo(3 ** 0.65 + 1, 10);
			expect(Math.floor(after.level)).toBe(3);
			expect(after.droplets).toBe(90 + 500);
			expect(after.maxCharges).toBe(90 + 2 * 2);
			expect(after.currentCharges).toBe(0);
		});

		it("allows a paint whose cost equals the available charges exactly", async () => {
			// currentCharges === maxCharges, so no recharge sliver is added before the check.
			const user = await painterRow({ currentCharges: 2, maxCharges: 2 });
			const { colors, coords } = row(2);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors, coords })).toEqual({ painted: 2 });
			expect((await getUser(user.id)).currentCharges).toBe(0);
		});
	});

	describe("lower-cooldown game events", () => {
		it("recharges with the 2 s event cooldown while a lowerCooldown event is active", async () => {
			expect(EVENT_LOW_COOLDOWN_MS).toBe(2000);
			const sixtySecondsAgo = () => new Date(Date.now() - 60_000);

			// Control: with the player's own (huge) cooldown, 60 s regenerate nothing.
			const control = await painterRow({ currentCharges: 0, maxCharges: 30, chargesLastUpdatedAt: sixtySecondsAgo() });
			await expect(service.paintPixels({ userId: control.id, ...LOCAL }, { ...tile(), colors: [1], coords: [0, 0] })).rejects.toThrow(CHARGE_ERROR);

			const event = await prisma.gameEvent.create({
				data: { title: "Speed hour", tiles: "[]", locationLat: 0, locationLng: 0, endsAt: new Date(Date.now() + 3_600_000), lowerCooldown: true, createdBy: -1 }
			});
			invalidateEventCache();
			try {
				// 60 s at 2 s per charge fills the 30-charge bar completely, so the paint costs exactly one.
				const boosted = await painterRow({ currentCharges: 0, maxCharges: 30, chargesLastUpdatedAt: sixtySecondsAgo() });
				expect(await service.paintPixels({ userId: boosted.id, ...LOCAL }, { ...tile(), colors: [1], coords: [0, 0] })).toEqual({ painted: 1 });
				expect((await getUser(boosted.id)).currentCharges).toBe(29);
			} finally {
				await prisma.gameEvent.update({ where: { id: event.id }, data: { endedAt: new Date(), endsAt: new Date(Date.now() - 1000) } });
				invalidateEventCache();
			}
		});
	});

	describe("tile image after an unpaid paint (Batch 3, D22)", () => {
		it("writes nothing for the unpaid paint, so the table and the PNG agree", async () => {
			const t = tile();
			const broke = await painterRow({ currentCharges: 0, maxCharges: 30 });
			await expect(service.paintPixels({ userId: broke.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).rejects.toThrow(CHARGE_ERROR);
			expect(await readTile(t.tileX, t.tileY)).toBeNull();
		
			const rich = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: rich.id, ...LOCAL }, { ...t, colors: [7], coords: [2, 2] })).toEqual({ painted: 1 });
		
			const rows = await prisma.pixel.findMany({ where: { tileX: t.tileX, tileY: t.tileY }, orderBy: { x: "asc" } });
			expect(rows.map(r => [r.x, r.y, r.colorId, r.paintedBy])).toEqual([[2, 2, 7, rich.id]]);
		
			const served = await decodePng((await service.getTileImage(t.tileX, t.tileY)).buffer);
			expect(rgbaAt(served, 2, 2)).toEqual(paletteRgba(7));
			expect(alphaAt(served, 1, 1)).toBe(0);
		
			const rerendered = await decodePng((await service.updatePixelTile(t.tileX, t.tileY)).buffer);
			expect(alphaAt(rerendered, 1, 1)).toBe(0);
			expect(rgbaAt(rerendered, 2, 2)).toEqual(paletteRgba(7));
		});

	});

	describe("tile draw failure after the charge (Batch 3, D28; Batch 4, B-10)", () => {
		/** Makes the next `times` tile draws fail in the PNG encoder. */
		function failDraws(times: number) {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const spy = vi.spyOn(service as unknown as { quantizeRaw(data: Uint8ClampedArray): Promise<Buffer> }, "quantizeRaw");
			for (let i = 0; i < times; i++) spy.mockRejectedValueOnce(new Error("encoder down"));
			return spy;
		}

		it("keeps the paint, resets the stored image and renders the pixel on the next read when the draw fails twice", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30, droplets: 0 });
			failDraws(2);

			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [3, 3] })).toEqual({ painted: 1 });
		
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(1);
			const after = await getUser(user.id);
			expect(after.currentCharges).toBe(29);
			expect(after.pixelsPainted).toBe(1);
			expect(after.droplets).toBe(1);
			expect((await readTile(t.tileX, t.tileY))!.imageData).toBeNull();
			expect(await prisma.userRegionStats.count({ where: { userId: user.id } })).toBe(1);
			expect(await prisma.userRegionStatsDaily.count({ where: { userId: user.id } })).toBe(0); // frozen since Batch 6 (D15)
		
			// The next read renders the tile from the table, so the pixel is not lost.
			const served = await decodePng((await service.getTileImage(t.tileX, t.tileY)).buffer);
			expect(rgbaAt(served, 3, 3)).toEqual(paletteRgba(5));
			expect((await readTile(t.tileX, t.tileY))!.imageData).not.toBeNull();
		});
		
		it("resets a previously stored image when a later draw fails, instead of serving it without the new pixel", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			expect((await readTile(t.tileX, t.tileY))!.imageData).not.toBeNull();
		
			failDraws(2);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [7], coords: [2, 2] })).toEqual({ painted: 1 });
			expect((await readTile(t.tileX, t.tileY))!.imageData).toBeNull();

			const served = await decodePng((await service.getTileImage(t.tileX, t.tileY)).buffer);
			expect(rgbaAt(served, 1, 1)).toEqual(paletteRgba(5));
			expect(rgbaAt(served, 2, 2)).toEqual(paletteRgba(7));
		});

		it("tries a failed draw once more and keeps the stored image when the second draw works (Batch 4, B-10)", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			const encoder = failDraws(1);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [7], coords: [2, 2] })).toEqual({ painted: 1 });
			expect(encoder).toHaveBeenCalledTimes(2);
			const stored = (await readTile(t.tileX, t.tileY))!.imageData;
			expect(stored).not.toBeNull();
			const image = await decodePng(Buffer.from(stored!));
			expect(rgbaAt(image, 1, 1)).toEqual(paletteRgba(5));
			expect(rgbaAt(image, 2, 2)).toEqual(paletteRgba(7));
		});

		it("marks the overview pyramid dirty when it drops the stored image (Batch 4, B-10)", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			await getOverviewTile(prisma, 1, t.tileX >> 1, t.tileY >> 1);
			const before = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: t.tileX >> 1, y: t.tileY >> 1 } } });
			expect(before.version).toBe(before.renderedVersion);

			failDraws(2);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [7], coords: [2, 2] })).toEqual({ painted: 1 });
			expect((await readTile(t.tileX, t.tileY))!.imageData).toBeNull();
			const after = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: t.tileX >> 1, y: t.tileY >> 1 } } });
			expect(after.version).toBeGreaterThan(after.renderedVersion);
		});

		it("keeps a correctly drawn image when only the overview mark fails (Batch 4, B-10)", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const failed = vi.spyOn(console, "error").mockImplementation(() => {});
			const executeRaw = prisma.$executeRaw as unknown as (...args: unknown[]) => unknown;
			vi.spyOn(prisma, "$executeRaw").mockImplementation(function (this: unknown, ...args: unknown[]) {
				const [query] = args;
				const text = Array.isArray(query) ? query.join("?") : String((query as { sql?: unknown } | undefined)?.sql ?? "");
				if (text.includes("OverviewTile")) return Promise.reject(new Error("overview down")) as never;
				return executeRaw.apply(this, args) as never;
			} as never);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [3, 3] })).toEqual({ painted: 1 });
			expect(failed).toHaveBeenCalledWith(expect.stringContaining("overview mark failed"), expect.any(Error));
			const stored = (await readTile(t.tileX, t.tileY))!.imageData;
			expect(stored).not.toBeNull();
			expect(rgbaAt(await decodePng(Buffer.from(stored!)), 3, 3)).toEqual(paletteRgba(5));
		});
	});

	describe("tile draw after a race (Batch 4, B-8)", () => {
		it("draws the colour the table holds, not the colour of the late draw", async () => {
			const t = tile();
			const alice = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const bob = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: alice.id, ...LOCAL }, { ...t, colors: [5], coords: [4, 4] })).toEqual({ painted: 1 });
			// Bob's paint commits last (the table keeps colour 7)...
			await prisma.pixel.update({
				where: { season_tileX_tileY_x_y: { season: 0, tileX: t.tileX, tileY: t.tileY, x: 4, y: 4 } },
				data: { colorId: 7, paintedBy: bob.id }
			});
			// ...but Alice's draw takes the tile lock after Bob's draw.
			await service.drawPixelsToTile([{ x: 4, y: 4, colorId: 5 }], t.tileX, t.tileY);
			expect(rgbaAt(await decodePng(Buffer.from((await readTile(t.tileX, t.tileY))!.imageData!)), 4, 4)).toEqual(paletteRgba(7));
		});

		it("draws a coordinate without a row as transparent", async () => {
			const t = tile();
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [4, 4] })).toEqual({ painted: 1 });
			await prisma.pixel.deleteMany({ where: { tileX: t.tileX, tileY: t.tileY } });
			await service.drawPixelsToTile([{ x: 4, y: 4, colorId: 5 }], t.tileX, t.tileY);
			expect(alphaAt(await decodePng(Buffer.from((await readTile(t.tileX, t.tileY))!.imageData!)), 4, 4)).toBe(0);
		});
	});

	describe("getRandomTile", () => {
		it("takes the first row at or after a random id that hits a gap, in one read (P-46)", async () => {
			const t = { tileX: 500, tileY: 601 };
			await ensureTileRow(t.tileX, t.tileY);
			const painter = await painterRow();
			const p1 = await prisma.pixel.create({ data: { season: 0, ...t, x: 11, y: 12, colorId: 5, paintedBy: painter.id } });
			const p2 = await prisma.pixel.create({ data: { season: 0, ...t, x: 13, y: 14, colorId: 5, paintedBy: painter.id } });
			const p3 = await prisma.pixel.create({ data: { season: 0, ...t, x: 15, y: 16, colorId: 5, paintedBy: painter.id } });
			await prisma.pixel.delete({ where: { id: p2.id } });
			// Number(): Pixel.id is INT; the deferred BIGINT migration (prisma/deferred, audit D-7) would make it a bigint.
			const maxId = Number((await prisma.pixel.aggregate({ _max: { id: true } }))._max.id!);
			expect(maxId).toBe(Number(p3.id));

			// randomId = floor(random * maxId) + 1, so (id - 0.5) / maxId lands exactly on id.
			const random = vi.spyOn(Math, "random")
				.mockReturnValueOnce((Number(p2.id) - 0.5) / maxId);
			expect(await service.getRandomTile()).toEqual({ pixel: { x: 15, y: 16 }, tile: { x: t.tileX, y: t.tileY } });
			expect(random).toHaveBeenCalledTimes(1);
			expect(Number(p1.id)).toBeLessThan(Number(p2.id));
		});

		it("falls back to the lowest id when every row above the random id is gone (P-46)", async () => {
			const first = await prisma.pixel.findFirstOrThrow({ orderBy: { id: "asc" } });
			const last = await prisma.pixel.findFirstOrThrow({ orderBy: { id: "desc" } });
			// The maximum was read before the highest rows were deleted.
			vi.spyOn(prisma.pixel, "aggregate").mockResolvedValueOnce({ _max: { id: Number(last.id) + 1000 } } as never);
			vi.spyOn(Math, "random").mockReturnValueOnce(0.999_999);
			expect(await service.getRandomTile()).toEqual({ pixel: { x: first.x, y: first.y }, tile: { x: first.tileX, y: first.tileY } });
		});

		it("returns the highest id when random is just below 1", async () => {
			const last = await prisma.pixel.findFirstOrThrow({ orderBy: { id: "desc" } });
			vi.spyOn(Math, "random").mockReturnValueOnce(0.999_999);
			expect(await service.getRandomTile()).toEqual({ pixel: { x: last.x, y: last.y }, tile: { x: last.tileX, y: last.tileY } });
		});
	});

	describe("getPixelInfo rectangle mode", () => {
		it("looks up more than 1000 cells in batches and keeps row-major order", async () => {
			const t = { tileX: 501, tileY: 601 };
			await ensureTileRow(t.tileX, t.tileY);
			const painter = await painterRow();
			await prisma.pixel.createMany({
				data: [
					{ season: 0, ...t, x: 0, y: 0, colorId: 5, paintedBy: painter.id },
					{ season: 0, ...t, x: 33, y: 29, colorId: 6, paintedBy: painter.id }
				]
			});
			const result = await service.getPixelInfo({ season: 0, ...t, x0: 0, y0: 0, x1: 33, y1: 29 });
			expect(result.paintedBy).toHaveLength(34 * 30);
			expect(result.paintedBy![0]!.id).toBe(painter.id);
			expect(result.paintedBy![1]).toEqual({ id: 0 });
			expect(result.paintedBy![1019]!.id).toBe(painter.id);
			expect(result.paintedBy!.filter(p => p.id !== 0)).toHaveLength(2);
			expect(result.region.name).toBe("Testville");
		});
	});
	// These used to be "SOURCE HOOK" todos (audit T-12). None needs a source
	// change: import-time flags get a fresh module copy (vi.resetModules, as in
	// tests/social/checkrobots-env.test.ts), and the retry loops get their
	// failures from spies.
	describe("flags read at import time (fresh module copies)", () => {
		const FLAGS = ["BAN_ON_BANNED_IP", "BLOCK_TOR", "PAINT_RATE_LIMIT_ATTEMPTS", "PAINT_RATE_LIMIT_MS"] as const;

		afterEach(() => {
			for (const key of FLAGS) delete process.env[key];
			process.env["ENABLE_RATE_LIMIT"] = "false";
		});

		/** A PixelService from freshly imported modules that see `env`, on the test's Prisma client. */
		async function freshService(env: Partial<Record<(typeof FLAGS)[number], string>>): Promise<PixelService> {
			for (const key of FLAGS) delete process.env[key];
			Object.assign(process.env, env);
			vi.resetModules();
			const mod = await import("../../src/services/pixel.js");
			return new mod.PixelService(prisma);
		}

		async function bannedAddress(ip: string, reason = "bot"): Promise<void> {
			const num = ipv4ToNumber(ip);
			await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: reason } });
		}

		it("BAN_ON_BANNED_IP=1: a paint from a listed address bans the painter with the list reason and writes nothing", async () => {
			const fresh = await freshService({ BAN_ON_BANNED_IP: "1" });
			const ip = "203.0.113.61";
			await bannedAddress(ip);
			const user = await painterRow();
			const t = tile();
			await expect(fresh.paintPixels({ userId: user.id, ip }, { ...t, colors: [5], coords: [1, 1] })).rejects.toThrow("banned");
			const after = await getUser(user.id);
			expect(after).toMatchObject({ banned: true, suspensionReason: "bot", currentCharges: 30, pixelsPainted: 0 });
			expect(after.suspendedAt).toBeInstanceOf(Date);
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
		});

		it("BAN_ON_BANNED_IP=1: the auto-ban writes no BannedIP rows for the painter and starts no same-address cascade (Batch 2, X-11)", async () => {
			const fresh = await freshService({ BAN_ON_BANNED_IP: "1" });
			const ip = "203.0.113.66";
			const home = "203.0.113.67";
			await bannedAddress(ip);
			const user = await painterRow();
			const roommate = await painterRow();
			for (const id of [user.id, roommate.id]) {
				await prisma.user.update({ where: { id }, data: { registrationIP: home, lastIP: home } });
			}
			await expect(fresh.paintPixels({ userId: user.id, ip }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toThrow("banned");
			expect(await getUser(user.id)).toMatchObject({ banned: true, suspensionReason: "bot" });
			expect(await getUser(roommate.id)).toMatchObject({ banned: false, bannedViaUserId: null });
			expect(await prisma.bannedIP.count({ where: { userId: user.id } })).toBe(0);
		});

		it("without BAN_ON_BANNED_IP the same paint is refused, but the account is not banned", async () => {
			const fresh = await freshService({});
			const ip = "203.0.113.64";
			await bannedAddress(ip);
			const user = await painterRow();
			await expect(fresh.paintPixels({ userId: user.id, ip }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toThrow("banned");
			expect(await getUser(user.id)).toMatchObject({ banned: false, suspensionReason: null });
		});

		it("BLOCK_TOR=1: country T1 is refused like a listed address and writes nothing; another country paints", async () => {
			const fresh = await freshService({ BLOCK_TOR: "1" });
			const user = await painterRow();
			const t = tile();
			await expect(fresh.paintPixels({ userId: user.id, ip: "203.0.113.62", country: "T1" }, { ...t, colors: [5], coords: [1, 1] })).rejects.toThrow("vpn");
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
			expect((await getUser(user.id)).banned).toBe(false);
			expect(await fresh.paintPixels({ userId: user.id, ip: "203.0.113.62", country: "FR" }, { ...t, colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
		});

		it("an account allowed to use a VPN paints from a listed address, but not from a banned player's address or Tor", async () => {
			const fresh = await freshService({ BLOCK_TOR: "1" });
			const allowed = await painterRow();
			const other = await painterRow();
			await prisma.vpnAllowance.create({ data: { userId: allowed.id, allowedById: other.id } });
			const listed = "203.0.113.70";
			await bannedAddress(listed, "ip-list");
			const t = tile();
			const paint = (userId: number, ip: string, country = "RU") => fresh.paintPixels({ userId, ip, country }, { ...t, colors: [5], coords: [1, 1] });
			await expect(paint(other.id, listed)).rejects.toThrow("vpn");
			expect(await paint(allowed.id, listed)).toEqual({ painted: 1 });
			await expect(paint(allowed.id, listed, "T1")).rejects.toThrow("vpn");

			const num = ipv4ToNumber(listed);
			await prisma.bannedIP.create({ data: { cidr: `${listed}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: "bot", userId: other.id } });
			await expect(paint(allowed.id, listed)).rejects.toThrow("banned");
		});

		it("BLOCK_TOR=1 with BAN_ON_BANNED_IP=1: a Tor paint bans the account with the ip-list reason", async () => {
			const fresh = await freshService({ BLOCK_TOR: "1", BAN_ON_BANNED_IP: "1" });
			const user = await painterRow();
			await expect(fresh.paintPixels({ userId: user.id, ip: "203.0.113.63", country: "T1" }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toThrow("banned");
			expect(await getUser(user.id)).toMatchObject({ banned: true, suspensionReason: "ip-list" });
		});

		it("PAINT_RATE_LIMIT_ATTEMPTS and PAINT_RATE_LIMIT_MS replace the 60 / 10 s defaults on the paint route", async () => {
			for (const key of FLAGS) delete process.env[key];
			Object.assign(process.env, { PAINT_RATE_LIMIT_ATTEMPTS: "2", PAINT_RATE_LIMIT_MS: "60000", ENABLE_RATE_LIMIT: "true" });
			vi.resetModules();
			const { createApp } = await import("../../src/app.js");
			const { prisma: freshPrisma } = await import("../../src/config/database.js");
			try {
				const app = await createApp({ staticDir: null });
				const a = request.agent(app.attach as Parameters<typeof request>[0]);
				const ip = "203.0.113.65";
				const created = await createUser({ currentCharges: 30, maxCharges: 30 });
				expect((await a.post("/login").set("cf-connecting-ip", ip).send({ username: created.name, password: created.password })).status).toBe(200);
				const t = tile();
				const statuses: number[] = [];
				for (let i = 0; i < 3; i++) {
					const res = await a.post(`/s0/pixel/${t.tileX}/${t.tileY}`).set("cf-connecting-ip", ip).send({ colors: [5], coords: [i, 0] });
					statuses.push(res.status);
				}
				expect(statuses).toEqual([200, 200, 429]);
				expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(2);
			} finally {
				await freshPrisma.$disconnect();
			}
		});
	});

	describe("retries (failures injected with spies)", () => {
		const WRITE_CONFLICT = Object.assign(new Error("Transaction failed due to a write conflict or a deadlock. Please retry your transaction"), { code: "P2034" });

		it("retries the paint transaction after a write conflict and charges once", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const t = tile();
			const transaction = vi.spyOn(prisma, "$transaction")
				.mockRejectedValueOnce(WRITE_CONFLICT)
				.mockRejectedValueOnce(WRITE_CONFLICT);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5, 6], coords: [1, 1, 2, 2] })).toEqual({ painted: 2 });
			// Two refused attempts, then the one that committed (a later call: the tile draw).
			expect(transaction.mock.calls.length).toBeGreaterThanOrEqual(3);
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(2);
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 28, pixelsPainted: 2 });
		});

		it("gives up after 5 attempts, rethrows the last error and writes nothing", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			vi.spyOn(console, "error").mockImplementation(() => {});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const t = tile();
			const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValue(WRITE_CONFLICT);
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).rejects.toBe(WRITE_CONFLICT);
			expect(transaction).toHaveBeenCalledTimes(5);
			transaction.mockRestore();
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 30, pixelsPainted: 0 });
		});

		it("does not retry an error that is not a conflict", async () => {
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("boom"));
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toThrow("boom");
			expect(transaction).toHaveBeenCalledTimes(1);
		});

		// A real MariaDB deadlock in the paint's raw statements arrives as
		// P2010 with "Deadlock found ..." (capital D; checked against a real
		// deadlock on 10.11). Before Batch 4 the predicate looked for
		// "deadlock", P2034 and P2024, so the paint failed at once.
		it("B-24 (fixed in Batch 4): a raw-query deadlock (P2010, MariaDB 1213) is retried", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(DEADLOCK);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 29, pixelsPainted: 1 });
		});

		it("retries a lock-wait timeout (P2010, MariaDB 1205) (Batch 4, B-24)", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const lockWait = Object.assign(new Error("Raw query failed. Code: `1205`. Message: `Lock wait timeout exceeded; try restarting transaction`"), {
				code: "P2010",
				meta: { code: "1205", message: "Lock wait timeout exceeded; try restarting transaction" }
			});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(lockWait);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			expect(transaction.mock.calls.length).toBeGreaterThanOrEqual(2);
		});

		it("does not retry a transaction that ran into its 30 s timeout (P2028, expired) (Batch 4, B-24)", async () => {
			const expired = Object.assign(new Error("Transaction API error: Transaction already closed: A commit cannot be executed on an expired transaction. The timeout for this transaction was 30000 ms, however 30012 ms passed since the start of the transaction. Consider increasing the interactive transaction timeout or doing less work in the transaction."), { code: "P2028" });
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(expired);
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toBe(expired);
			expect(transaction).toHaveBeenCalledTimes(1);
		});

		it("retries a transaction that could not start in time (P2028) (Batch 4, B-24)", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const busy = Object.assign(new Error("Transaction API error: Unable to start a transaction in the given time."), { code: "P2028" });
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(busy);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
		});

		it("stops retrying once the 10 s budget is spent (Batch 4, B-24)", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const realNow = Date.now.bind(Date);
			let offset = 0;
			vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
			const transaction = vi.spyOn(prisma, "$transaction").mockImplementationOnce(() => {
				offset = 9950; // the first attempt took almost the whole budget
				return Promise.reject(DEADLOCK) as never;
			});
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).rejects.toBe(DEADLOCK);
			expect(transaction).toHaveBeenCalledTimes(1);
		});

		it("runs the paint transaction with an explicit maxWait (Batch 4, B-24)", async () => {
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const transaction = vi.spyOn(prisma, "$transaction");
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			expect(transaction.mock.calls[0]![1]).toEqual({ maxWait: 5000, timeout: 30_000, isolationLevel: "ReadCommitted" });
		});
	});

	describe("region stats in the paint transaction (Batch 4, D-14)", () => {
		type StatsWriter = { writeRegionStats(...args: unknown[]): Promise<void> };

		it("a failing stats write rolls the whole paint back: nothing charged, painted or drawn", async () => {
			const user = await painterRow({ currentCharges: 30, maxCharges: 30, droplets: 0 });
			const t = tile();
			vi.spyOn(service as unknown as StatsWriter, "writeRegionStats").mockRejectedValueOnce(new Error("stats down"));
			await expect(service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] })).rejects.toThrow("stats down");
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 30, pixelsPainted: 0, droplets: 0 });
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
			expect(await readTile(t.tileX, t.tileY)).toBeNull();
			expect(await prisma.userRegionStats.count({ where: { userId: user.id } })).toBe(0);
		});

		it("a stats deadlock retries the whole paint: charged once, stats booked once", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const stats = vi.spyOn(service as unknown as StatsWriter, "writeRegionStats").mockRejectedValueOnce(DEADLOCK);
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5, 6], coords: [1, 1, 2, 2] })).toEqual({ painted: 2 });
			expect(stats).toHaveBeenCalledTimes(2);
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 28, pixelsPainted: 2 });
			const rows = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(rows.map(r => r.pixelsPainted)).toEqual([2]);
		});

		it("adds to an existing stats row of the same region and day", async () => {
			const user = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const t = tile();
			await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] });
			await service.paintPixels({ userId: user.id, ...LOCAL }, { ...t, colors: [5, 5], coords: [2, 2, 3, 3] });
			const rows = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(rows.map(r => r.pixelsPainted)).toEqual([3]);
		});
	});

	describe("admin erase bookkeeping (Batch 4, B-1)", () => {
		it("a failing summary row fails the erase as a whole: nothing moves and no background task rejects", async () => {
			const painter = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const admin = await painterRow({ role: UserRole.Admin });
			const t = tile();
			expect(await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [5, 6], coords: [1, 1, 2, 2] })).toEqual({ painted: 2 });
			await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS ps_fail_batch");
			await prisma.$executeRawUnsafe("CREATE TRIGGER ps_fail_batch BEFORE INSERT ON DeletionBatch FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'summary refused'");
			try {
				// Before Batch 4 the erase committed and the summary row failed in an
				// unawaited task: an unhandled rejection, which stops Node.
				await expect(service.paintPixels({ userId: admin.id, ...LOCAL }, { ...t, colors: [0, 0], coords: [1, 1, 2, 2] })).rejects.toThrow(/summary refused/);
			} finally {
				await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS ps_fail_batch");
			}
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(2);
			expect(await prisma.deletedPixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(0);
			expect((await getUser(painter.id)).pixelsPainted).toBe(2);

			// Without the fault the same erase moves both pixels and books them before it answers.
			expect(await service.paintPixels({ userId: admin.id, ...LOCAL }, { ...t, colors: [0, 0], coords: [1, 1, 2, 2] })).toEqual({ painted: 2 });
			const binned = await prisma.deletedPixel.findMany({ where: { tileX: t.tileX, tileY: t.tileY } });
			expect(binned).toHaveLength(2);
			expect((await prisma.deletionBatch.findUniqueOrThrow({ where: { id: binned[0]!.batchId } })).count).toBe(2);
			expect((await getUser(painter.id)).pixelsPainted).toBe(0);
		});
	});

	describe("negative lifetime counters (Batch 4, D-13)", () => {
		it("a paint by a player with a negative pixelsPainted stores a finite level and pays no level reward", async () => {
			const user = await painterRow({ currentCharges: 30, maxCharges: 30, droplets: 0 });
			await prisma.user.update({ where: { id: user.id }, data: { pixelsPainted: -1000 } });
			expect(await service.paintPixels({ userId: user.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] })).toEqual({ painted: 1 });
			const after = await getUser(user.id);
			expect(after.pixelsPainted).toBe(-999);
			expect(after.level).toBe(1);
			expect(after.droplets).toBe(1);
			expect(after.maxCharges).toBe(30);
		});
	});

	describe("getTileImage timestamp", () => {
		it("uses the row timestamp when UNIX_TIMESTAMP() arrives as a plain number", async () => {
			const png = Buffer.from([1, 2, 3]);
			vi.spyOn(prisma, "$queryRaw").mockResolvedValueOnce([{ imageData: png, ts: 1_600_000_000.5 }] as never);
			const result = await service.getTileImage(700, 700);
			expect(result.buffer).toEqual(png);
			expect(result.updatedAt.getTime()).toBe(1_600_000_000_500);
		});
	});
	// The old todo "the per-paint leaderboard invalidation runs after the
	// response (setImmediate)" is gone: the paint path no longer invalidates
	// the leaderboard (no setImmediate or invalidateLeaderboard call in it).
});
