import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import {
	buildComponentEmbed, buildLinkPreview, embedFits, eventSpot, injectPreview, isPreviewCrawler, type LinkPreview, lngLatToWorld, MAX_EMBED_BYTES,
	plainText, PREVIEW_HEIGHT, PREVIEW_WIDTH, previewHeadTags, progressBar, queryNumber, resetLinkPreviewCaches, serializeEmbed,
	spotView, worldToLngLat
} from "../../src/services/link-preview.js";
import { PixelService } from "../../src/services/pixel.js";
import { shareTransport } from "../../src/services/template-progress.js";
import { decodePng, ensureTileRow, paletteRgba, rgbaAt } from "./helpers.js";

const DISCORD = "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)";
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const ORIGIN = "https://example.test";

/** Everything Discord allows in a link-preview component embed (docs: Component Embeds). */
const ALLOWED_TYPES = new Set([1, 2, 9, 10, 11, 12, 14, 17]);
const BUTTON_KEYS = new Set(["id", "type", "url", "style", "label", "emoji", "disabled"]);

function walk(component: Record<string, unknown>, visit: (c: Record<string, unknown>) => void): void {
	visit(component);
	for (const key of ["components", "accessory"]) {
		const child = component[key];
		if (Array.isArray(child)) for (const entry of child) walk(entry as Record<string, unknown>, visit);
		else if (child && typeof child === "object") walk(child as Record<string, unknown>, visit);
	}
}

function expectValidEmbed(embed: { component: Record<string, unknown> }): void {
	expect(Object.keys(embed))
		.toEqual(["component"]);
	expect(embed.component["type"])
		.toBe(17);
	let containers = 0;
	walk(embed.component, (c) => {
		expect(ALLOWED_TYPES.has(c["type"] as number), `type ${String(c["type"])}`)
			.toBe(true);
		if (c["type"] === 17) containers++;
		if (c["type"] === 2) {
			expect(c["style"])
				.toBe(5);
			for (const key of Object.keys(c)) expect(BUTTON_KEYS.has(key), `button key ${key}`)
				.toBe(true);
			expect(String(c["url"]))
				.toMatch(/^https:\/\//);
		}
	});
	expect(containers)
		.toBe(1);
	expect(embedFits(embed))
		.toBe(true);
	// House rules: no em or en dashes in anything a player reads.
	expect(JSON.stringify(embed)).not.toMatch(/[–—]/);
}

const base: LinkPreview = {
	title: "Montréal", description: "Pixel art on openplace", image: `${ORIGIN}/preview/spot.png?lat=1&lng=2&zoom=3`,
	url: `${ORIGIN}/?lat=1&lng=2&zoom=3`, buttons: [{ label: "Open map", url: `${ORIGIN}/?lat=1&lng=2&zoom=3` }], footnote: null, event: null, progress: null
};

describe("services/link-preview (pure)", () => {
	it("knows the preview crawlers and nobody else", () => {
		expect(isPreviewCrawler(DISCORD))
			.toBe(true);
		expect(isPreviewCrawler("Slackbot-LinkExpanding 1.0"))
			.toBe(true);
		expect(isPreviewCrawler(BROWSER))
			.toBe(false);
		expect(isPreviewCrawler(undefined))
			.toBe(false);
	});

	it("reads numbers from query values without taking empty for 0", () => {
		expect(queryNumber("45.5"))
			.toBe(45.5);
		expect(queryNumber(""))
			.toBeNull();
		expect(queryNumber(undefined))
			.toBeNull();
		expect(queryNumber("abc"))
			.toBeNull();
	});

	it("centres an event on both sides of the world's edge on that edge, not on the other side of the world", () => {
		const spot = eventSpot({ tiles: [{ x: 2047, y: 1024 }, { x: 0, y: 1024 }], locationLat: 0, locationLng: 0 });
		expect(Math.abs(spot.lng))
			.toBeCloseTo(180, 3);
		expect(spot.zoom)
			.toBeGreaterThan(5);
	});

	it("frames a running event: all its tiles, or its location when it names none", () => {
		const none = eventSpot({ tiles: [], locationLat: 12, locationLng: 34 });
		expect(none)
			.toEqual({ lat: 12, lng: 34, zoom: 12 });
		// One tile is 1000 world pixels: it fits whole in the 800 x 450 picture.
		const one = eventSpot({ tiles: [{ x: 1024, y: 1024 }], locationLat: 80, locationLng: 80 });
		const view = spotView(one.lat, one.lng, one.zoom);
		const size = 2 ** view.level;
		expect(view.left * size)
			.toBeLessThanOrEqual(1_024_000);
		expect(view.top * size)
			.toBeLessThanOrEqual(1_024_000);
		expect((view.left + view.width) * size)
			.toBeGreaterThanOrEqual(1_025_000);
		expect((view.top + view.height) * size)
			.toBeGreaterThanOrEqual(1_025_000);
		// A wide event zooms further out, and never past the floor.
		const wide = eventSpot({ tiles: [{ x: 1000, y: 1024 }, { x: 1040, y: 1030 }], locationLat: 0, locationLng: 0 });
		expect(wide.zoom)
			.toBeLessThan(one.zoom);
		expect(eventSpot({ tiles: [{ x: 0, y: 0 }, { x: 2047, y: 2047 }], locationLat: 0, locationLng: 0 }).zoom)
			.toBe(4);
	});

	it("turns a world pixel back into the place it came from", () => {
		const place = worldToLngLat(1_024_000, 1_024_000);
		expect(place.lat)
			.toBeCloseTo(0, 6);
		expect(place.lng)
			.toBeCloseTo(0, 6);
		const back = lngLatToWorld(worldToLngLat(300_000, 700_000).lng, worldToLngLat(300_000, 700_000).lat);
		expect(back.x)
			.toBeCloseTo(300_000, 3);
		expect(back.y)
			.toBeCloseTo(700_000, 3);
	});

	it("maps longitude and latitude onto the world like the app does", () => {
		expect(lngLatToWorld(0, 0))
			.toEqual({ x: 1_024_000, y: 1_024_000 });
		expect(lngLatToWorld(-180, 0).x)
			.toBe(0);
		expect(lngLatToWorld(0, 89).y)
			.toBe(0);
	});

	it("never blends pixels: whole-number enlargement zoomed in, an overview level zoomed out", () => {
		// z11 is close to 2 world pixels per screen pixel: overview level 1, cut 1:1.
		expect(spotView(0, 0, 11))
			.toMatchObject({ level: 1, scale: 1, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
		// z14: 4 screen pixels per world pixel.
		expect(spotView(0, 0, 14))
			.toMatchObject({ level: 0, scale: 4, width: 200, height: 113 });
		// Far in: the enlargement stops at 16. Far out: the highest live level.
		expect(spotView(0, 0, 22).scale)
			.toBe(16);
		expect(spotView(0, 0, 0).level)
			.toBe(7);
		// The view stays inside the world at its edge.
		const edge = spotView(89, -180, 12);
		expect(edge.left)
			.toBe(0);
		expect(edge.top)
			.toBe(0);
	});

	it("takes formatting, pings and links out of text for Discord", () => {
		expect(plainText("@everyone **hi** [x](http://a) <t:1:R>"))
			.toBe(String.raw`\@everyone \*\*hi\*\* \[x\]\(http\://a\) \<t\:1\:R\>`);
		expect(plainText("a\nb   c"))
			.toBe("a b c");
		expect(plainText("x".repeat(200)).length)
			.toBeLessThanOrEqual(80);
	});

	it("builds a valid embed with one way to open the link", () => {
		const embed = buildComponentEmbed(base);
		expectValidEmbed(embed);
		const json = JSON.stringify(embed);
		// The title is plain text, not a second link to the page (UI rule 1).
		expect(json).not.toContain("](");
		expect(json.match(/"type":2/g))
			.toHaveLength(1);
	});

	it("adds the running event with a live countdown and its own button", () => {
		const embed = buildComponentEmbed({
			...base, title: "openplace", footnote: "4,656 players · 31.2M pixels",
			event: { title: "Winter *mosaic*", endsAt: new Date(1_800_000_000_000), rewardDroplets: 500, url: `${ORIGIN}/?lat=1&lng=1&zoom=12.00` }
		});
		expectValidEmbed(embed);
		const json = JSON.stringify(embed);
		expect(json)
			.toContain("Ends <t:1800000000:R> · 500 droplets");
		expect(json)
			.toContain(String.raw`Winter \\*mosaic\\*`);
		expect(json)
			.toContain("Go to event");
	});

	it("draws the bar like the Discord bot: 16 blocks", () => {
		expect(progressBar(0))
			.toBe("░".repeat(16));
		expect(progressBar(100))
			.toBe("█".repeat(16));
		expect(progressBar(250))
			.toBe("█".repeat(16));
		expect(progressBar(-5))
			.toBe("░".repeat(16));
		expect(progressBar(19.8))
			.toBe("███░░░░░░░░░░░░░");
	});

	it("shows a template's progress once: heading, bar, percentage, count and when it was counted", () => {
		const at = new Date("2026-12-06T12:00:00Z");
		const preview: LinkPreview = { ...base, description: "A template to paint on openplace", progress: { correct: 1234, total: 6230, at } };
		const embed = buildComponentEmbed(preview);
		expectValidEmbed(embed);
		const texts: string[] = [];
		walk(embed.component, (c) => {
			if (c["type"] === 10) texts.push(String(c["content"]));
		});
		expect(texts)
			.toContain("**Progress**\n`███░░░░░░░░░░░░░` **19.8%**\n1,234 of 6,230 pixels, as of <t:1796558400:R>");
		expect(JSON.stringify(embed)
			.match(/19\.8%/g))
			.toHaveLength(1);
		// Open Graph has no bar: the number is in the description.
		expect(previewHeadTags(preview))
			.toContain(`<meta property="og:description" content="A template to paint on openplace · 19.8% painted" />`);
		// Finished, and never 100% before it is.
		expect(JSON.stringify(buildComponentEmbed({ ...preview, progress: { correct: 6230, total: 6230, at } })))
			.toContain("**100%**");
		expect(JSON.stringify(buildComponentEmbed({ ...preview, progress: { correct: 6229, total: 6230, at } })))
			.toContain("**99.9%**");
		expect(JSON.stringify(buildComponentEmbed(base))).not.toContain("Progress");
	});

	it("leaves the embed out when it would be over Discord's size limit, and keeps Open Graph", () => {
		const huge: LinkPreview = { ...base, buttons: Array.from({ length: 5 }, (_, i) => ({ label: `B${i}`, url: `${ORIGIN}/?x=${"y".repeat(700)}` })) };
		expect(Buffer.byteLength(serializeEmbed(buildComponentEmbed(huge))))
			.toBeGreaterThan(MAX_EMBED_BYTES);
		const tags = previewHeadTags(huge);
		expect(tags).not.toContain("discord:component-embed");
		expect(tags)
			.toContain("og:title");
	});

	it("writes tags that cannot break out of the page", () => {
		const html = injectPreview("<html><head><title>x</title></head><body></body></html>", { ...base, title: `"><script>alert(1)</script>`, description: "</script><b>" });
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).not.toContain("</script><b>");
		expect(html.match(/<\/script>/g))
			.toHaveLength(1);
		expect(html)
			.toContain(`<meta property="og:image:width" content="${PREVIEW_WIDTH}" />`);
		expect(html.indexOf("og:title"))
			.toBeLessThan(html.indexOf("</head>"));
		// The embed is still valid JSON after the escaping.
		const json = /<script id="discord:component-embed" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!;
		expectValidEmbed(JSON.parse(json) as { component: Record<string, unknown> });
	});
});

describe("link previews over HTTP", () => {
	let dir: string;
	let app: Parameters<typeof request>[0];
	let inviteId: string;
	const saved = process.env["EXTERNAL_URL"];
	const realPayload = shareTransport.payload;
	/** The share service of these tests: one known code. */
	let sharePayload: (code: string) => Promise<string | null> = async () => null;

	beforeAll(async () => {
		process.env["EXTERNAL_URL"] = ORIGIN;
		shareTransport.payload = code => sharePayload(code);
		dir = mkdtempSync(path.join(os.tmpdir(), "openplace-preview-test-"));
		mkdirSync(path.join(dir, "assets"));
		writeFileSync(path.join(dir, "index.html"), "<!doctype html><html><head><title>spa</title></head><body><div id=\"root\"></div></body></html>");
		writeFileSync(path.join(dir, "assets", "app.js"), "console.log(1)");
		writeFileSync(path.join(dir, "changelog.json"), JSON.stringify([
			{ date: "2026-12-18", added: ["Blind canvas event", "Kudos"], changed: ["Quieter theme", "Shorter labels"] },
			{ date: "2026-12-15", fixed: ["Old fix"] }
		]));
		app = (await createApp({ staticDir: dir })).attach as Parameters<typeof request>[0];

		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		resetLinkPreviewCaches();
		const painter = await createUser();
		// World pixel (1024000, 1024000) is lat 0, lng 0: pixel 0,0 of tile 1024,1024.
		await ensureTileRow(1024, 1024);
		await prisma.pixel.create({ data: { season: 0, tileX: 1024, tileY: 1024, x: 0, y: 0, colorId: 5, paintedBy: painter.id } });
		await new PixelService(prisma)
			.updatePixelTile(1024, 1024);
		const alliance = await prisma.alliance.create({ data: { name: "Raccoon *Squad*", pixelsPainted: 1_234_567 } });
		await prisma.user.update({ where: { id: painter.id }, data: { allianceId: alliance.id, pixelsPainted: 42 } });
		inviteId = (await prisma.allianceInvite.create({ data: { allianceId: alliance.id } })).id;
	});

	afterAll(() => {
		if (saved === undefined) delete process.env["EXTERNAL_URL"];
		else process.env["EXTERNAL_URL"] = saved;
		shareTransport.payload = realPayload;
		rmSync(dir, { recursive: true, force: true });
	});

	const embedOf = (html: string) => JSON.parse(/<script id="discord:component-embed" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!) as { component: Record<string, unknown> };

	it("leaves browsers on the static page", async () => {
		const res = await request(app)
			.get("/?lat=0&lng=0&zoom=14")
			.set("User-Agent", BROWSER)
			.set("Accept", "text/html");
		expect(res.status)
			.toBe(200);
		expect(res.text).not.toContain("og:title");
		expect(res.text).not.toContain("discord:component-embed");
	});

	it("gives a crawler the map link's place, picture and one button", async () => {
		const res = await request(app)
			.get("/?lat=0&lng=0&zoom=14")
			.set("User-Agent", DISCORD);
		expect(res.status)
			.toBe(200);
		expect(res.headers["content-type"])
			.toContain("text/html");
		expect(res.headers["cache-control"])
			.toBe("private, no-store");
		expect(res.text)
			.toContain(`<meta property="og:image" content="${ORIGIN}/preview/spot.png?lat=0.00000&amp;lng=0.00000&amp;zoom=14.00" />`);
		expect(res.text)
			.toContain("<div id=\"root\">");
		const embed = embedOf(res.text);
		expectValidEmbed(embed);
		expect(JSON.stringify(embed))
			.toContain("Open map");
	});

	it("turns a template link into a template preview, and ignores a malformed code", async () => {
		const ok = await request(app)
			.get("/?lat=0&lng=0&zoom=14&template=ABCDEFGHIJ")
			.set("User-Agent", DISCORD);
		expect(JSON.stringify(embedOf(ok.text)))
			.toContain("Open template");
		expect(ok.text)
			.toContain("template=ABCDEFGHIJ");
		const bad = await request(app)
			.get("/?lat=0&lng=0&zoom=14&template=%22%3E%3Cb%3E")
			.set("User-Agent", DISCORD);
		expect(JSON.stringify(embedOf(bad.text)))
			.toContain("Open map");
		expect(bad.text).not.toContain("template=");
	});

	it("adds how much of the template is painted, for crawlers only", async () => {
		// Two pixels at lat 0, lng 0: the painted white one, and a red one nobody painted.
		const png = await sharp(Buffer.from([...paletteRgba(5), ...paletteRgba(7)]), { raw: { width: 2, height: 1, channels: 4 } })
			.png()
			.toBuffer();
		const payload = `OPTT1J.${Buffer.from(JSON.stringify({ v: 3, n: "Two", d: `data:image/png;base64,${png.toString("base64")}`, w: 2, h: 1, x: [], p: [1_024_000, 1_024_000] }))
			.toString("base64url")}`;
		let asked = 0;
		sharePayload = async (code) => {
			asked++;
			return code === "TEMPLATE01" ? payload : null;
		};
		resetLinkPreviewCaches();
		const res = await request(app)
			.get("/?lat=0&lng=0&zoom=14&template=TEMPLATE01")
			.set("User-Agent", DISCORD);
		const embed = embedOf(res.text);
		expectValidEmbed(embed);
		expect(JSON.stringify(embed))
			.toContain("████████░░░░░░░░` **50%**\\n1 of 2 pixels, as of <t:");
		expect(res.text)
			.toContain("· 50% painted");
		expect(asked)
			.toBe(1);

		const browser = await request(app)
			.get("/?lat=0&lng=0&zoom=14&template=TEMPLATE01")
			.set("User-Agent", BROWSER)
			.set("Accept", "text/html");
		expect(browser.text).not.toContain("painted");
		expect(asked)
			.toBe(1);
	});

	it("does not keep a crawler waiting for a slow share service: the card goes without the bar", async () => {
		resetLinkPreviewCaches();
		let release!: () => void;
		sharePayload = () => new Promise((resolve) => {
			release = () => resolve(null);
		});
		const started = Date.now();
		const res = await request(app)
			.get("/?lat=0&lng=0&zoom=14&template=SLOWSLOW01")
			.set("User-Agent", DISCORD);
		expect(Date.now() - started)
			.toBeLessThan(6000);
		expect(JSON.stringify(embedOf(res.text)))
			.toContain("Open template");
		expect(res.text).not.toContain("Progress");
		release();
		sharePayload = async () => null;
	});

	it("gives the changelog its own card: the newest release's date and first changes", async () => {
		const res = await request(app)
			.get("/changelog")
			.set("User-Agent", DISCORD);
		expect(res.status)
			.toBe(200);
		expect(res.text)
			.toContain("What&#39;s new on");
		expect(res.text)
			.toContain("December 18, 2026 · Blind canvas event, Kudos, Quieter theme and 1 more");
		const json = JSON.stringify(embedOf(res.text));
		expect(json)
			.toContain("Read the changelog");
		expect(json)
			.not.toContain("Old fix");
		// The card lists the release in sections, with counts and the site's picture.
		expect(json)
			.toContain("December 18, 2026 · 2 new · 2 changed");
		expect(json)
			.toContain(String.raw`**New**\n- Blind canvas event\n- Kudos`);
		expect(json)
			.toContain(String.raw`**Changed**\n- Quieter theme\n- Shorter labels`);
		expect(json)
			.not.toContain("**Fixed**");
	});

	it("gives a password reset or email check link no card at all", async () => {
		for (const page of ["/login/reset?token=secret-token", "/verify-email?token=secret-token", "/login/reset/"]) {
			const res = await request(app)
				.get(page)
				.set("User-Agent", DISCORD);
			expect(res.status)
				.toBe(200);
			expect(res.text)
				.not.toMatch(/og:|twitter:|<title>/);
			expect(res.text)
				.not.toContain("secret-token");
		}
	});

	it("shows the site, its totals and a picture for any other page", async () => {
		const res = await request(app)
			.get("/login")
			.set("User-Agent", DISCORD);
		expect(res.status)
			.toBe(200);
		const embed = embedOf(res.text);
		expectValidEmbed(embed);
		const json = JSON.stringify(embed);
		expect(json)
			.toContain("Play");
		expect(json)
			.toContain("players · 42 pixels");
		expect(json)
			.toContain("/preview/spot.png?lat=");
	});

	it("shows the alliance behind an invite, and the site for an unknown one", async () => {
		const res = await request(app)
			.get(`/join?invite=${inviteId}`)
			.set("User-Agent", DISCORD);
		const json = JSON.stringify(embedOf(res.text));
		expect(json)
			.toContain(String.raw`Join Raccoon \\*Squad\\*`);
		expect(json)
			.toContain("1 member · 1.2M pixels");
		expect(json)
			.toContain("\"label\":\"Join\"");
		const unknown = await request(app)
			.get("/join?invite=00000000-0000-4000-8000-000000000000")
			.set("User-Agent", DISCORD);
		expect(JSON.stringify(embedOf(unknown.text)))
			.toContain("Play");
	});

	it("pictures an invite's alliance HQ only when the alliance made it public", async () => {
		const alliance = await prisma.alliance.create({ data: { name: "Hidden HQ", hqLatitude: 10, hqLongitude: 20 } });
		const invite = (await prisma.allianceInvite.create({ data: { allianceId: alliance.id } })).id;
		const fetchCard = async () => JSON.stringify(embedOf((await request(app)
			.get(`/join?invite=${invite}`)
			.set("User-Agent", DISCORD)).text));
		expect(await fetchCard())
			.not.toContain("/preview/spot.png");
		await prisma.allianceExtra.create({ data: { allianceId: alliance.id, hqPublic: true } });
		expect(await fetchCard())
			.toContain("/preview/spot.png?lat=10");
	});

	it("does not touch files or API routes for a crawler", async () => {
		const file = await request(app)
			.get("/assets/app.js")
			.set("User-Agent", DISCORD);
		expect(file.text)
			.toBe("console.log(1)");
		const api = await request(app)
			.get("/event/active")
			.set("User-Agent", DISCORD);
		expect(api.body)
			.toEqual({ events: [] });
	});

	it("renders the picture of a spot with exact, enlarged pixels", async () => {
		const res = await request(app)
			.get("/preview/spot.png?lat=0&lng=0&zoom=14");
		expect(res.status)
			.toBe(200);
		expect(res.headers["content-type"])
			.toBe("image/png");
		expect(res.headers["cache-control"])
			.toBe("public, max-age=300");
		const image = await decodePng(res.body as Buffer);
		expect(image.width)
			.toBe(PREVIEW_WIDTH);
		expect(image.height)
			.toBe(PREVIEW_HEIGHT);
		// The view is 200 x 113 world pixels around (1024000, 1024000), each 4 x 4 in the picture.
		const view = spotView(0, 0, 14);
		const px = (1_024_000 - view.left) * 4;
		const py = (1_024_000 - view.top) * 4;
		expect(rgbaAt(image, px, py))
			.toEqual(paletteRgba(5));
		expect(rgbaAt(image, px + 3, py + 3))
			.toEqual(paletteRgba(5));
		// Next to it: the plain background, fully opaque.
		expect(rgbaAt(image, px + 4, py))
			.toEqual([0x38, 0x43, 0x5C, 255]);
	});

	it("keeps a lone pixel visible in a zoomed-out picture", async () => {
		const res = await request(app)
			.get("/preview/spot.png?lat=0&lng=0&zoom=6");
		const image = await decodePng(res.body as Buffer);
		const view = spotView(0, 0, 6);
		expect(view.level)
			.toBe(6);
		expect(rgbaAt(image, 1_024_000 / 64 - view.left, 1_024_000 / 64 - view.top))
			.toEqual(paletteRgba(5));
	});

	it("rejects a picture request without a valid place", async () => {
		for (const url of ["/preview/spot.png", "/preview/spot.png?lat=&lng=", "/preview/spot.png?lat=91&lng=0", "/preview/spot.png?lat=0&lng=0&zoom=23"]) {
			expect((await request(app)
				.get(url)).status, url)
				.toBe(400);
		}
	});

	it("pictures the busiest tile of the last day on the site card, not the latest one", async () => {
		const painter = await prisma.user.findFirstOrThrow({ where: { pixelsPainted: 42 } });
		const log = (tileX: number, tileY: number, pixels: number, createdAt: Date) =>
			({ userId: painter.id, tileX, tileY, pixels, minX: 0, minY: 0, maxX: 1, maxY: 1, createdAt });
		const now = Date.now();
		await prisma.paintEvent.createMany({
			data: [
				log(300, 700, 50, new Date(now - 3_600_000)),
				log(300, 700, 60, new Date(now - 7_200_000)),
				log(900, 900, 100, new Date(now - 60_000)),
				// Older than a day: does not count, however large.
				log(500, 500, 9000, new Date(now - 2 * 86_400_000))
			]
		});
		resetLinkPreviewCaches();
		const busy = await buildLinkPreview(prisma, ORIGIN, "/", new URLSearchParams());
		const place = worldToLngLat(300_500, 700_500);
		expect(busy!.image)
			.toBe(`${ORIGIN}/preview/spot.png?lat=${place.lat.toFixed(5)}&lng=${place.lng.toFixed(5)}&zoom=10.00`);
		// Nothing logged in the last day: back to the tile painted most recently.
		await prisma.paintEvent.deleteMany({});
		resetLinkPreviewCaches();
		const quiet = await buildLinkPreview(prisma, ORIGIN, "/", new URLSearchParams());
		const latest = worldToLngLat(1_024_500, 1_024_500);
		expect(quiet!.image)
			.toBe(`${ORIGIN}/preview/spot.png?lat=${latest.lat.toFixed(5)}&lng=${latest.lng.toFixed(5)}&zoom=10.00`);
	});

	it("builds the same preview without a request", async () => {
		const preview = await buildLinkPreview(prisma, ORIGIN, "/", new URLSearchParams("lat=0&lng=0"));
		expect(preview!.buttons)
			.toEqual([{ label: "Open map", url: `${ORIGIN}/?lat=0.00000&lng=0.00000&zoom=11.00` }]);
	});
});
