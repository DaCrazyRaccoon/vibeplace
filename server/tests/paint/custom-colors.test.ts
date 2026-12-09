import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { UserRole } from "../../src/types/index.js";
import { checkTargetUpload, packTarget } from "../../src/services/game-event.js";
import { MAX_COLOR_INDEX } from "../../src/services/user-templates.js";
import {
	checkColorUnlocked,
	COLOR_PALETTE,
	colorIsPaid,
	DEFAULT_PALETTE,
	FIRST_CUSTOM_COLOR_ID,
	isPaintableColor,
	loadPalette,
	MAX_COLOR_ID,
	onPaletteChange,
	paletteVersion
} from "../../src/utils/colors.js";
import { validateColorId } from "../../src/validators/common.js";
import { createPainter, decodePng, getUser, nextTile, paint, readTile, rgbaAt, truncate } from "./helpers.js";

const NOT_PURCHASED = { error: "attempted to paint with a colour that was not purchased.", status: 403 };
const FORBIDDEN = { error: "Forbidden", status: 403 };

async function tileImage(x: number, y: number) {
	const row = await readTile(x, y);
	if (!row?.imageData) throw new Error(`tile ${x},${y} has no image`);
	return decodePng(row.imageData);
}

const owner = () => createPainter({ role: UserRole.Owner });
const buy = (a: Awaited<ReturnType<typeof createPainter>>["agent"], variant: number) => a.post("/purchase")
	.send({ product: { id: 100, variant } });

describe("custom colours", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	// Every test starts from the built-in palette, with no pixel of a custom
	// colour. Not resetDb: a paint of the test before may still be drawing its tile.
	const builtInPalette = async () => {
		await truncate("PaletteColor", "UserColor");
		await prisma.pixel.deleteMany({ where: { colorId: { gte: FIRST_CUSTOM_COLOR_ID } } });
		await prisma.deletedPixel.deleteMany({ where: { colorId: { gte: FIRST_CUSTOM_COLOR_ID } } });
		await loadPalette(prisma);
	};
	beforeEach(builtInPalette);
	afterAll(builtInPalette);

	describe("the built-in palette (empty table)", () => {
		it("GET /palette lists ids 1 to 63 with their names and hex, 32 to 63 premium at 2000, without a login", async () => {
			const { agent: a } = await createPainter({ login: false });
			const res = await a.get("/palette");
			expect(res.status).toBe(200);
			expect(res.headers["cache-control"]).toBe("public, max-age=30");
			expect(res.body.version).toBe(0);
			const colors = res.body.colors as { id: number; name: string; hex: string; paid: boolean; price: number; enabled: boolean; custom: boolean }[];
			expect(colors.map(c => c.id)).toEqual(Array.from({ length: 63 }, (_, i) => i + 1));
			expect(colors[0]).toEqual({ id: 1, name: "Black", hex: "#000000", paid: false, price: 0, enabled: true, custom: false });
			expect(colors[6]).toEqual({ id: 7, name: "Red", hex: "#ED1C24", paid: false, price: 0, enabled: true, custom: false });
			expect(colors[31]).toEqual({ id: 32, name: "Medium Gray", hex: "#AAAAAA", paid: true, price: 2000, enabled: true, custom: false });
			for (const c of colors) {
				expect(c.paid, String(c.id)).toBe(c.id >= 32);
				expect(c.price, String(c.id)).toBe(c.id >= 32 ? 2000 : 0);
				expect(c.enabled && !c.custom, String(c.id)).toBe(true);
				expect(c.hex, String(c.id)).toMatch(/^#[\dA-F]{6}$/);
			}
		});

		it("the registry keeps one object, frozen defaults and the old ownership rules", () => {
			expect(Object.keys(COLOR_PALETTE)).toHaveLength(64);
			expect(Object.isFrozen(DEFAULT_PALETTE)).toBe(true);
			expect(Object.isFrozen(DEFAULT_PALETTE[5])).toBe(true);
			expect(MAX_COLOR_ID).toBe(255);
			expect(FIRST_CUSTOM_COLOR_ID).toBe(64);
			expect(isPaintableColor(0)).toBe(false);
			expect(isPaintableColor(63)).toBe(true);
			expect(isPaintableColor(64)).toBe(false);
			expect(colorIsPaid(31)).toBe(false);
			expect(colorIsPaid(32)).toBe(true);
			expect(validateColorId(0)).toBe(true);
			expect(validateColorId(64)).toBe(false);
		});

		it("an unchanged table calls no listener and keeps the version", async () => {
			let calls = 0;
			const stop = onPaletteChange(() => calls++);
			const before = COLOR_PALETTE;
			expect(await loadPalette(prisma)).toBe(false);
			await prisma.paletteColor.create({ data: { id: 64, name: "Mint", r: 1, g: 2, b: 3, paid: false, price: 0, custom: true } });
			expect(await loadPalette(prisma)).toBe(true);
			expect(await loadPalette(prisma)).toBe(false);
			stop();
			expect(calls).toBe(1);
			expect(COLOR_PALETTE).toBe(before);
			expect(COLOR_PALETTE[64]).toEqual({ rgb: [1, 2, 3], paid: false, price: 0, name: "Mint", enabled: true, custom: true });
			expect(paletteVersion()).toBeGreaterThan(0);
		});
	});

	describe("owner routes", () => {
		it("the owner adds colours: ids 64, then 65, listed by GET /palette with a new version", async () => {
			const { agent: a, user } = await owner();
			const first = await a.post("/owner/palette")
				.send({ name: "  Mint  ", hex: "#12ab34", paid: false, price: 0 });
			expect(first.status).toBe(200);
			expect(first.body).toEqual({ color: { id: 64, name: "Mint", hex: "#12AB34", paid: false, price: 0, enabled: true, custom: true } });
			const second = await a.post("/owner/palette")
				.send({ name: "Royal", hex: "#010203", paid: true, price: 750 });
			expect(second.body).toEqual({ color: { id: 65, name: "Royal", hex: "#010203", paid: true, price: 750, enabled: true, custom: true } });

			const list = await a.get("/palette");
			expect(list.body.version).toBeGreaterThan(0);
			expect(list.body.colors).toHaveLength(65);
			expect(list.body.colors.slice(-2)).toEqual([first.body.color, second.body.color]);
			expect(validateColorId(65)).toBe(true);
			expect(validateColorId(66)).toBe(false);

			// The two writes are in the moderation log.
			await expect.poll(() => prisma.moderationLog.count({ where: { actorId: user.id, action: "palette-add" } })).toBe(2);
		});

		it("an admin who is not the owner, a player and a visitor are refused", async () => {
			const admin = await createPainter({ role: UserRole.Admin });
			const player = await createPainter();
			const visitor = await createPainter({ login: false });
			const body = { name: "Mint", hex: "#12AB34", paid: false, price: 0 };
			for (const a of [admin.agent, player.agent]) {
				const post = await a.post("/owner/palette")
					.send(body);
				expect(post.status).toBe(403);
				expect(post.body).toEqual(FORBIDDEN);
				expect((await a.patch("/owner/palette/7")
					.send({ paid: true, price: 5 })).status).toBe(403);
			}
			expect((await visitor.agent.post("/owner/palette")
				.send(body)).status).toBe(401);
			expect(await prisma.paletteColor.count()).toBe(0);
		});

		it("refuses bad input with 400 and writes nothing", async () => {
			const { agent: a } = await owner();
			const good = { name: "Mint", hex: "#12AB34", paid: true, price: 100 };
			for (const [change, error] of [
				[{ name: "   " }, "The name must have 1 to 32 characters"],
				[{ name: "x".repeat(33) }, "The name must have 1 to 32 characters"],
				[{ name: 5 }, "The name must have 1 to 32 characters"],
				[{ hex: "12AB34" }, "The hex must look like #RRGGBB"],
				[{ hex: "#12AB3" }, "The hex must look like #RRGGBB"],
				[{ hex: "#12AB3G" }, "The hex must look like #RRGGBB"],
				[{ paid: "yes" }, "paid must be true or false"],
				[{ price: 1.5 }, "The price must be a whole number from 0 to 1000000"],
				[{ price: -1 }, "The price must be a whole number from 0 to 1000000"],
				[{ price: 1_000_001 }, "The price must be a whole number from 0 to 1000000"],
				[{ price: "100" }, "The price must be a whole number from 0 to 1000000"],
				[{ price: 0 }, "A premium colour needs a price from 1 to 1000000 droplets"]
			] as const) {
				const res = await a.post("/owner/palette")
					.send({ ...good, ...change });
				expect(res.status, JSON.stringify(change)).toBe(400);
				expect(res.body, JSON.stringify(change)).toEqual({ error, status: 400 });
			}
			expect(await prisma.paletteColor.count()).toBe(0);
		});

		it("refuses a hex another colour has, built-in or custom, enabled or not (409)", async () => {
			const { agent: a } = await owner();
			const builtIn = await a.post("/owner/palette")
				.send({ name: "Also red", hex: "#ed1c24", paid: false, price: 0 });
			expect(builtIn.status).toBe(409);
			expect(builtIn.body).toEqual({ error: "Colour 7 (Red) already has this hex", status: 409 });

			await a.post("/owner/palette")
				.send({ name: "Mint", hex: "#12AB34", paid: false, price: 0 });
			await a.patch("/owner/palette/64")
				.send({ enabled: false });
			const custom = await a.post("/owner/palette")
				.send({ name: "Mint again", hex: "#12AB34", paid: false, price: 0 });
			expect(custom.status).toBe(409);
			expect(custom.body).toEqual({ error: "Colour 64 (Mint) already has this hex", status: 409 });

			await a.post("/owner/palette")
				.send({ name: "Other", hex: "#12AB35", paid: false, price: 0 });
			const moved = await a.patch("/owner/palette/65")
				.send({ hex: "#12AB34" });
			expect(moved.status).toBe(409);
			expect(await prisma.paletteColor.count()).toBe(2);
		});

		it("the palette ends at id 255 (409) and no id is skipped or reused", async () => {
			const { agent: a } = await owner();
			await prisma.paletteColor.createMany({
				data: Array.from({ length: 191 }, (_, i) => ({ id: 64 + i, name: `C${64 + i}`, r: 200, g: i, b: 77, paid: false, price: 0, enabled: i % 2 === 0, custom: true, updatedAt: new Date() }))
			});
			const last = await a.post("/owner/palette")
				.send({ name: "Last", hex: "#C8FF4D", paid: false, price: 0 });
			expect(last.status).toBe(200);
			expect(last.body.color.id).toBe(255);
			const full = await a.post("/owner/palette")
				.send({ name: "Too many", hex: "#C8FF4E", paid: false, price: 0 });
			expect(full.status).toBe(409);
			expect(full.body).toEqual({ error: "The palette is full (colour ids end at 255)", status: 409 });
			expect((await a.get("/palette")).body.colors.map((c: { id: number }) => c.id)).toEqual(Array.from({ length: 255 }, (_, i) => i + 1));
			// A template can hide every colour and still fits its column.
			expect(MAX_COLOR_INDEX).toBe(255);
			expect(Array.from({ length: 255 }, (_, i) => i + 1).join(",").length).toBeLessThanOrEqual(1024);
		});

		it("PATCH: 404 for an unknown id and for 0; a built-in keeps its hex and cannot be disabled", async () => {
			const { agent: a } = await owner();
			for (const id of ["0", "64", "999", "abc", "-1"]) {
				const res = await a.patch(`/owner/palette/${id}`)
					.send({ name: "X" });
				expect(res.status, id).toBe(404);
				expect(res.body, id).toEqual({ error: "Colour not found", status: 404 });
			}
			expect((await a.patch("/owner/palette/7")
				.send({ hex: "#010101" })).body).toEqual({ error: "The hex of a built-in colour cannot change", status: 400 });
			expect((await a.patch("/owner/palette/7")
				.send({ enabled: false })).body).toEqual({ error: "A built-in colour cannot be disabled", status: 400 });
			expect((await a.patch("/owner/palette/7")
				.send({})).body).toEqual({ error: "Nothing to change", status: 400 });
			// Premium without a price: the stored price of a free built-in is 0.
			expect((await a.patch("/owner/palette/7")
				.send({ paid: true })).body).toEqual({ error: "A premium colour needs a price from 1 to 1000000 droplets", status: 400 });
			expect(await prisma.paletteColor.count()).toBe(0);

			const renamed = await a.patch("/owner/palette/7")
				.send({ name: "Crimson" });
			expect(renamed.body).toEqual({ color: { id: 7, name: "Crimson", hex: "#ED1C24", paid: false, price: 0, enabled: true, custom: false } });
			expect(await prisma.paletteColor.findUniqueOrThrow({ where: { id: 7 } })).toMatchObject({ r: 237, g: 28, b: 36, custom: false, enabled: true });
			expect(COLOR_PALETTE[7]!.rgb).toEqual([237, 28, 36]);
		});

		it("a premium colour made free keeps its stored price", async () => {
			const { agent: a } = await owner();
			const res = await a.patch("/owner/palette/40")
				.send({ paid: false });
			expect(res.body.color).toMatchObject({ id: 40, paid: false, price: 2000 });
			expect((await a.patch("/owner/palette/40")
				.send({ paid: true })).body.color).toMatchObject({ id: 40, paid: true, price: 2000 });
		});
	});

	describe("painting", () => {
		it("a free custom colour is painted by anyone and the tile PNG shows its RGB", async () => {
			const { agent: a } = await owner();
			await a.post("/owner/palette")
				.send({ name: "Mint", hex: "#12AB34", paid: false, price: 0 });
			const player = await createPainter();
			const tile = nextTile();
			const res = await paint(player.agent, tile, [64, 7], [3, 4, 5, 6]);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 2 });
			const image = await tileImage(tile.x, tile.y);
			expect(rgbaAt(image, 3, 4)).toEqual([0x12, 0xAB, 0x34, 255]);
			expect(rgbaAt(image, 5, 6)).toEqual([237, 28, 36, 255]);
			expect(await prisma.pixel.findFirstOrThrow({ where: { tileX: tile.x, tileY: tile.y, x: 3, y: 4 } })).toMatchObject({ colorId: 64 });
		});

		it("an id the palette does not have is a bad request", async () => {
			const player = await createPainter();
			const res = await paint(player.agent, nextTile(), [64], [1, 1]);
			expect(res.status).toBe(400);
		});

		it("a premium custom colour is refused until bought; the purchase debits its price and adds a UserColor row", async () => {
			const { agent: a } = await owner();
			await a.post("/owner/palette")
				.send({ name: "Royal", hex: "#010203", paid: true, price: 750 });
			const player = await createPainter({ droplets: 1000 });
			const tile = nextTile();

			const refused = await paint(player.agent, tile, [64], [1, 1]);
			expect(refused.status).toBe(403);
			expect(refused.body).toEqual(NOT_PURCHASED);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await player.agent.get("/me")).body.ownedColors).toEqual([]);

			const bought = await buy(player.agent, 64);
			expect(bought.status).toBe(200);
			expect(bought.body).toEqual({ success: true });
			const row = await getUser(player.user.id);
			expect(row.droplets).toBe(250);
			expect(row.extraColorsBitmap).toBe(0);
			expect(await prisma.userColor.findMany({ where: { userId: player.user.id }, select: { colorId: true } })).toEqual([{ colorId: 64 }]);

			const me = await player.agent.get("/me");
			expect(me.body.ownedColors).toEqual([64]);
			expect(me.body.extraColorsBitmap).toBe(0);

			const again = await buy(player.agent, 64);
			expect(again.status).toBe(409);
			expect(again.body).toEqual({ error: "Already owned", status: 409 });
			expect((await getUser(player.user.id)).droplets).toBe(250);

			expect((await paint(player.agent, tile, [64], [1, 1])).body).toEqual({ painted: 1 });
			expect(rgbaAt(await tileImage(tile.x, tile.y), 1, 1)).toEqual([1, 2, 3, 255]);

			// Another player does not own it, and cannot afford it.
			const other = await createPainter({ droplets: 749 });
			expect((await paint(other.agent, tile, [64], [2, 2])).body).toEqual(NOT_PURCHASED);
			expect((await buy(other.agent, 64)).status).toBe(403);
			expect(await prisma.userColor.count()).toBe(1);
		});

		it("a free built-in made premium is refused until bought (UserColor, not the bitmap)", async () => {
			const { agent: a } = await owner();
			expect((await a.patch("/owner/palette/7")
				.send({ paid: true, price: 300 })).body.color).toMatchObject({ id: 7, paid: true, price: 300, custom: false });
			// Every bit set: the bitmap says nothing about colour 7.
			const player = await createPainter({ droplets: 300, extraColorsBitmap: -1 });
			const tile = nextTile();
			expect((await paint(player.agent, tile, [7], [1, 1])).body).toEqual(NOT_PURCHASED);
			expect((await paint(player.agent, tile, [8], [1, 1])).body).toEqual({ painted: 1 });

			expect((await buy(player.agent, 7)).status).toBe(200);
			const row = await getUser(player.user.id);
			// 300 + 1 for the painted pixel - 300.
			expect(row.droplets).toBe(1);
			expect(row.extraColorsBitmap).toBe(-1);
			expect((await player.agent.get("/me")).body.ownedColors).toEqual([7]);
			expect((await paint(player.agent, tile, [7], [2, 2])).body).toEqual({ painted: 1 });
		});

		it("a premium built-in made free is painted with an empty bitmap and cannot be bought", async () => {
			const { agent: a } = await owner();
			await a.patch("/owner/palette/40")
				.send({ paid: false });
			const player = await createPainter({ droplets: 5000, extraColorsBitmap: 0 });
			const tile = nextTile();
			expect((await paint(player.agent, tile, [40], [1, 1])).body).toEqual({ painted: 1 });
			expect((await paint(player.agent, tile, [41], [2, 2])).body).toEqual(NOT_PURCHASED);
			const res = await buy(player.agent, 40);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "This colour is free and needs no purchase", status: 400 });
			// One droplet came from the painted pixel.
			expect((await getUser(player.user.id)).droplets).toBe(5001);
		});

		it("the changed price of a premium built-in is what /purchase charges, and it still sets the bitmap bit", async () => {
			const { agent: a } = await owner();
			await a.patch("/owner/palette/40")
				.send({ price: 123 });
			const player = await createPainter({ droplets: 2000 });
			expect((await buy(player.agent, 40)).status).toBe(200);
			expect((await buy(player.agent, 41)).status).toBe(403);
			const row = await getUser(player.user.id);
			expect(row.droplets).toBe(1877);
			expect(row.extraColorsBitmap).toBe(1 << 8);
			expect(await prisma.userColor.count()).toBe(0);
			expect((await player.agent.get("/me")).body.ownedColors).toEqual([]);
			expect((await paint(player.agent, nextTile(), [40], [1, 1])).body).toEqual({ painted: 1 });
		});

		it("a disabled custom colour refuses paint, purchase and event templates; it stays listed and its pixels still render", async () => {
			const { agent: a } = await owner();
			await a.post("/owner/palette")
				.send({ name: "Royal", hex: "#010203", paid: true, price: 10 });
			const player = await createPainter({ droplets: 100 });
			const tile = nextTile();
			expect((await buy(player.agent, 64)).status).toBe(200);
			expect((await paint(player.agent, tile, [64], [1, 1])).body).toEqual({ painted: 1 });
			const grid = new Uint8Array(1_000_000);
			grid[5] = 64;
			expect(checkTargetUpload(packTarget(grid))).toEqual({ total: 1 });

			const off = await a.patch("/owner/palette/64")
				.send({ enabled: false });
			expect(off.body.color).toEqual({ id: 64, name: "Royal", hex: "#010203", paid: true, price: 10, enabled: false, custom: true });

			// Owned, and refused all the same.
			expect((await paint(player.agent, tile, [64], [2, 2])).body).toEqual(NOT_PURCHASED);
			expect(checkColorUnlocked(64, 0, new Set([64]))).toBe(false);
			expect(isPaintableColor(64)).toBe(false);
			expect(checkTargetUpload(packTarget(grid))).toBeNull();
			const other = await createPainter({ droplets: 100 });
			const res = await buy(other.agent, 64);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "This colour is no longer available", status: 400 });
			expect((await getUser(other.user.id)).droplets).toBe(100);

			const list = await a.get("/palette");
			expect(list.body.colors.at(-1)).toEqual(off.body.color);

			// The painted pixel is drawn again from the table with the colour's RGB.
			expect((await paint(player.agent, tile, [5], [3, 3])).body).toEqual({ painted: 1 });
			expect(rgbaAt(await tileImage(tile.x, tile.y), 1, 1)).toEqual([1, 2, 3, 255]);

			await a.patch("/owner/palette/64")
				.send({ enabled: true });
			expect((await paint(player.agent, tile, [64], [2, 2])).body).toEqual({ painted: 1 });
		});

		it("the hex of a custom colour changes only while no pixel and no recycle-bin row uses it", async () => {
			const { agent: a } = await owner();
			await a.post("/owner/palette")
				.send({ name: "Mint", hex: "#12AB34", paid: false, price: 0 });
			const changed = await a.patch("/owner/palette/64")
				.send({ hex: "#12ab35", name: "Mint 2" });
			expect(changed.body.color).toMatchObject({ id: 64, name: "Mint 2", hex: "#12AB35" });

			const player = await createPainter();
			const tile = nextTile();
			expect((await paint(player.agent, tile, [64], [1, 1])).body).toEqual({ painted: 1 });
			const refused = await a.patch("/owner/palette/64")
				.send({ hex: "#12AB36" });
			expect(refused.status).toBe(409);
			expect(refused.body).toEqual({ error: "This colour is on the canvas or in the recycle bin, so its hex cannot change", status: 409 });
			// The same hex again is no change, and the other fields still change.
			expect((await a.patch("/owner/palette/64")
				.send({ hex: "#12AB35", paid: true, price: 5 })).body.color).toMatchObject({ hex: "#12AB35", paid: true, price: 5 });

			// Only the recycle bin holds it now: still refused.
			const pixel = await prisma.pixel.findFirstOrThrow({ where: { colorId: 64 } });
			await prisma.deletedPixel.create({
				data: { batchId: "t", season: 0, tileX: pixel.tileX, tileY: pixel.tileY, x: 1, y: 1, colorId: 64, paintedBy: player.user.id, paintedAt: new Date(), deletedBy: 0, cause: "test", expiresAt: new Date(Date.now() + 60_000) }
			});
			await prisma.pixel.deleteMany({ where: { colorId: 64 } });
			expect((await a.patch("/owner/palette/64")
				.send({ hex: "#12AB36" })).status).toBe(409);
			await prisma.deletedPixel.deleteMany({ where: { colorId: 64 } });
			expect((await a.patch("/owner/palette/64")
				.send({ hex: "#12AB36" })).body.color).toMatchObject({ hex: "#12AB36" });
		});
	});
});
