import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PixelService } from "../../src/services/pixel.js";
import {
	countCorrect, MAX_PROGRESS_PIXELS, MAX_PROGRESS_TILES, resetTemplateProgress, shareTransport, templateProgress, templateTarget
} from "../../src/services/template-progress.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { ensureTileRow, paletteRgba } from "./helpers.js";

type Rgba = [number, number, number, number];
const NONE: Rgba = [0, 0, 0, 0];

interface ShareOptions {
	w: number;
	h: number;
	pixels: Rgba[];
	p?: unknown;
	x?: number[];
	size?: [number, number];
	plain?: boolean;
}

/** A share payload as the template tool stores it. */
async function share({ w, h, pixels, p = [0, 0], x = [], size, plain = false }: ShareOptions): Promise<string> {
	const png = await sharp(Buffer.from(pixels.flat()), { raw: { width: w, height: h, channels: 4 } })
		.png()
		.toBuffer();
	const json = JSON.stringify({ v: 3, n: "Test", d: `data:image/png;base64,${png.toString("base64")}`, w: size?.[0] ?? w, h: size?.[1] ?? h, o: 0.7, a: true, x, p });
	return plain
		? `OPTT1J.${Buffer.from(json)
			.toString("base64url")}`
		: `OPTT1G.${gzipSync(json)
			.toString("base64url")}`;
}

const realPayload = shareTransport.payload;

afterEach(() => {
	shareTransport.payload = realPayload;
	resetTemplateProgress();
});

describe("services/template-progress (the template)", () => {
	it("reads a share like the template tool: palette colours, see-through pixels and hidden colours left out", async () => {
		const pixels: Rgba[] = [
			paletteRgba(5),
			paletteRgba(7),
			NONE,
			// Half see-through or less is no pixel; an off colour goes to the nearest one (white).
			[255, 255, 255, 128],
			[250, 251, 252, 255],
			paletteRgba(1)
		];
		const target = await templateTarget(await share({ w: 3, h: 2, pixels, p: [10, 20] }));
		expect(target)
			.toMatchObject({ gx: 10, gy: 20, w: 3, h: 2, total: 4 });
		expect([...target!.grid])
			.toEqual([5, 7, 0, 0, 5, 1]);

		const hidden = await templateTarget(await share({ w: 3, h: 2, pixels, x: [5], plain: true }));
		expect(hidden!.total)
			.toBe(2);
		expect([...hidden!.grid])
			.toEqual([0, 7, 0, 0, 0, 1]);
	});

	it("has nothing to say about a share without a place, without pixels, resized, or over the bounds", async () => {
		const pixels: Rgba[] = [paletteRgba(5), paletteRgba(5)];
		expect(await templateTarget("not a share"))
			.toBeNull();
		expect(await templateTarget(await share({ w: 2, h: 1, pixels, p: null })))
			.toBeNull();
		expect(await templateTarget(await share({ w: 2, h: 1, pixels: [NONE, NONE] })))
			.toBeNull();
		expect(await templateTarget(await share({ w: 2, h: 1, pixels, x: [5] })))
			.toBeNull();
		expect(await templateTarget(await share({ w: 2, h: 1, pixels, size: [4, 2] })))
			.toBeNull();
		// One pixel wide, on more tiles than the bound.
		const tall = MAX_PROGRESS_TILES * 1000 + 1;
		expect(await templateTarget(await share({ w: 1, h: tall, pixels: Array.from({ length: tall }, () => paletteRgba(5)) })))
			.toBeNull();
		expect(MAX_PROGRESS_PIXELS)
			.toBe(4_000_000);
	});
});

describe("services/template-progress (the share service)", () => {
	const realFetch = globalThis.fetch;
	const savedUrl = process.env["EXTERNAL_URL"];

	afterEach(() => {
		globalThis.fetch = realFetch;
		if (savedUrl === undefined) delete process.env["EXTERNAL_URL"];
		else process.env["EXTERNAL_URL"] = savedUrl;
	});

	it("names this site when it reads a share: the service answers only the sites it knows", async () => {
		const calls: { url: string; origin: string | null }[] = [];
		globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
			const origin = new Headers(init?.headers)
				.get("origin");
			calls.push({ url: String(url), origin });
			return origin === "https://example.test" ? new Response("OPTT1J.e30") : new Response("{}", { status: 403 });
		}) as typeof fetch;

		process.env["EXTERNAL_URL"] = "https://example.test/some/path";
		expect(await realPayload("ABCDEFGHIJ"))
			.toBe("OPTT1J.e30");
		expect(calls[0]!.url)
			.toMatch(/\/v1\/share\/ABCDEFGHIJ$/);
		expect(calls[0]!.origin)
			.toBe("https://example.test");

		// Without a usable address no header is sent, and a refusal is "no share".
		process.env["EXTERNAL_URL"] = "not a url";
		expect(await realPayload("ABCDEFGHIJ"))
			.toBeNull();
		delete process.env["EXTERNAL_URL"];
		expect(await realPayload("ABCDEFGHIJ"))
			.toBeNull();
		expect(calls.slice(1)
			.map(call => call.origin))
			.toEqual([null, null]);
	});
});

describe("services/template-progress (the canvas)", () => {
	// A 4 x 2 template over the edge between tiles 1024 and 1025; tile 1025 was never painted.
	const GX = 1024 * 1000 + 998;
	const GY = 1024 * 1000 + 500;
	const template = () => share({
		w: 4, h: 2, p: [GX, GY],
		pixels: [
			paletteRgba(5),
			paletteRgba(7),
			paletteRgba(5),
			paletteRgba(5),
			paletteRgba(1),
			NONE,
			paletteRgba(5),
			NONE
		]
	});

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		const painter = await createUser();
		await ensureTileRow(1024, 1024);
		const pixel = (x: number, y: number, colorId: number) => ({ season: 0, tileX: 1024, tileY: 1024, x, y, colorId, paintedBy: painter.id });
		await prisma.pixel.createMany({
			data: [
				pixel(998, 500, 5), // right
				pixel(999, 500, 5), // wrong colour (red wanted)
				pixel(998, 501, 1), // right
				pixel(999, 501, 5), // no target here
				pixel(0, 0, 5) // elsewhere
			]
		});
		await new PixelService(prisma)
			.updatePixelTile(1024, 1024);
	});

	afterAll(() => {
		shareTransport.payload = realPayload;
	});

	it("counts the template pixels that have their colour, across tiles and missing tiles", async () => {
		const target = await templateTarget(await template());
		expect(target!.total)
			.toBe(6);
		expect(await countCorrect(prisma, target!))
			.toBe(2);
	});

	it("goes round the edge of the world: a template from tile 2047 continues at tile 0", async () => {
		const painter = await createUser();
		await ensureTileRow(2047, 10);
		await ensureTileRow(0, 10);
		const pixel = (tileX: number, x: number, colorId: number) => ({ season: 0, tileX, tileY: 10, x, y: 0, colorId, paintedBy: painter.id });
		await prisma.pixel.createMany({ data: [pixel(2047, 999, 5), pixel(0, 0, 7), pixel(0, 1, 1)] });
		const service = new PixelService(prisma);
		await service.updatePixelTile(2047, 10);
		await service.updatePixelTile(0, 10);
		// 3 x 1 from the last pixel of the world: wanted 5, 7, 5; painted 5, 7, 1.
		const target = await templateTarget(await share({ w: 3, h: 1, p: [2_047_999, 10_000], pixels: [paletteRgba(5), paletteRgba(7), paletteRgba(5)] }));
		expect(target!.total)
			.toBe(3);
		expect(await countCorrect(prisma, target!))
			.toBe(2);
	});

	it("answers by share code, and keeps the answer for the next asker", async () => {
		const payload = await template();
		let asked = 0;
		shareTransport.payload = async (code) => {
			asked++;
			return code === "ABCDEFGHIJ" ? payload : null;
		};
		const before = Date.now();
		const progress = await templateProgress(prisma, "ABCDEFGHIJ");
		expect(progress)
			.toMatchObject({ correct: 2, total: 6 });
		expect(progress!.at.getTime())
			.toBeGreaterThanOrEqual(before);
		expect(await templateProgress(prisma, "ABCDEFGHIJ"))
			.toBe(progress);
		expect(asked)
			.toBe(1);
	});

	it("has no answer for an unknown or malformed code or a failing share service, and never throws", async () => {
		let asked = 0;
		shareTransport.payload = async () => {
			asked++;
			return null;
		};
		expect(await templateProgress(prisma, "0000000000"))
			.toBeNull();
		expect(await templateProgress(prisma, "../../etc"))
			.toBeNull();
		expect(asked)
			.toBe(1);
		shareTransport.payload = async () => {
			throw new Error("down");
		};
		expect(await templateProgress(prisma, "1111111111"))
			.toBeNull();
		shareTransport.payload = async () => "OPTT1G.bm90IGd6aXA";
		expect(await templateProgress(prisma, "2222222222"))
			.toBeNull();
	});

	it("works on two templates at a time: a third asker goes without", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		shareTransport.payload = async () => {
			await gate;
			return null;
		};
		const first = templateProgress(prisma, "AAAAAAAAAA");
		const second = templateProgress(prisma, "BBBBBBBBBB");
		expect(await templateProgress(prisma, "CCCCCCCCCC"))
			.toBeNull();
		release();
		expect(await Promise.all([first, second]))
			.toEqual([null, null]);
		// Room again once they are done.
		const payload = await template();
		shareTransport.payload = async () => payload;
		expect(await templateProgress(prisma, "CCCCCCCCCC"))
			.toMatchObject({ correct: 2, total: 6 });
	});
});
