import { createHash, randomBytes } from "node:crypto";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { JSON_BODY_LIMIT } from "../../src/app.js";
import { TEMPLATE_LIMIT_REACHED, TEMPLATE_RATE_LIMITED, TEMPLATE_WRITE_LIMIT } from "../../src/routes/user-templates.js";
import { UserService } from "../../src/services/user.js";
import {
	decodeTemplateImage, hasImageMagic, IMAGE_TOO_LARGE, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_SIDE, MAX_TEMPLATES_PER_USER,
	normalizeTemplateInput, parseDisabled, TEMPLATE_BODY_LIMIT, TEMPLATE_LIMITS, TemplateInputError, WORLD_PIXELS
} from "../../src/services/user-templates.js";
import { loggedIn, withRateLimit } from "./helpers.js";

const dataUrl = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;
const sha256 = (bytes: Buffer) => createHash("sha256")
	.update(bytes)
	.digest("hex");

const PNG = solidPng(3, 2, [255, 0, 0, 255]);
const NOT_FOUND = { error: "Template not found", status: 404 };

/** A valid create body; `over` replaces fields. */
function body(over: Record<string, unknown> = {}) {
	return {
		name: "Castle",
		image: dataUrl(PNG),
		gx: 100,
		gy: 200,
		w: 30,
		h: 20,
		opacity: 0.7,
		visible: true,
		locked: false,
		aspectLock: true,
		easyPaint: false,
		disabled: [],
		...over
	};
}

const solid = (width: number, height: number, format: "png" | "jpeg" | "webp" | "gif") => sharp({ create: { width, height, channels: 4, background: "#336699" } })[format]()
	.toBuffer();

async function refusal(run: () => unknown): Promise<TemplateInputError> {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(TemplateInputError);
		return error as TemplateInputError;
	}
	throw new Error("expected a TemplateInputError");
}

describe("the limits", () => {
	it("are the agreed numbers", () => {
		expect(MAX_TEMPLATES_PER_USER).toBe(30);
		expect(MAX_IMAGE_BYTES).toBe(2_097_152);
		expect(MAX_IMAGE_PIXELS).toBe(4_000_000);
		expect(MAX_SIDE).toBe(4000);
		expect(WORLD_PIXELS).toBe(2_048_000);
		expect(TEMPLATE_LIMITS).toEqual({ maxTemplates: 30, maxImageBytes: 2_097_152, maxImagePixels: 4_000_000, maxSide: 4000 });
	});

	it("the body limit of the two picture routes holds the largest data URL; every other route keeps 1 MiB", () => {
		expect(JSON_BODY_LIMIT).toBe(1024 * 1024);
		expect(TEMPLATE_BODY_LIMIT).toBe(3 * 1024 * 1024);
		expect(dataUrl(Buffer.alloc(MAX_IMAGE_BYTES)).length + 4096).toBeLessThan(TEMPLATE_BODY_LIMIT);
	});
});

describe("normalizeTemplateInput", () => {
	const base = { name: "T", gx: 0, gy: 0, w: 10, h: 10 };

	it("a new template: the required fields, and the defaults of the others", () => {
		expect(normalizeTemplateInput(base)).toEqual({
			name: "T", gx: 0, gy: 0, w: 10, h: 10, opacity: 1, visible: true, locked: false, aspectLock: true, easyPaint: false, disabled: "", sortOrder: 0
		});
		for (const missing of ["name", "gx", "gy", "w", "h"]) {
			const input: Record<string, unknown> = { ...base };
			delete input[missing];
			expect(refused(() => normalizeTemplateInput(input)).status, missing).toBe(400);
		}
		for (const bad of [null, undefined, "x", 4, []]) {
			expect(refused(() => normalizeTemplateInput(bad)).message).toBe("Invalid template");
		}
	});

	it("name: control characters become spaces, outer spaces go, 200 characters at most, never empty", () => {
		expect(normalizeTemplateInput({ ...base, name: "  My\tcastle\u0000\u0007 v2\n\u009F " }).name).toBe("My castle   v2");
		expect(normalizeTemplateInput({ ...base, name: "n".repeat(500) }).name).toHaveLength(200);
		// Whole characters: 200 emoji stay 200 emoji.
		expect([...normalizeTemplateInput({ ...base, name: "😀".repeat(300) }).name!]).toHaveLength(200);
		expect(normalizeTemplateInput({ ...base, name: `${"n".repeat(199)}   tail` }).name).toBe("n".repeat(199));
		for (const name of ["", "   ", "\n\t\u0000", 5, null, ["a"]]) {
			expect(refused(() => normalizeTemplateInput({ ...base, name })).status, JSON.stringify(name)).toBe(400);
		}
	});

	it("gx wraps around the world; gy is clamped so the template stays on it", () => {
		expect(normalizeTemplateInput({ ...base, gx: WORLD_PIXELS }).gx).toBe(0);
		expect(normalizeTemplateInput({ ...base, gx: WORLD_PIXELS + 5 }).gx).toBe(5);
		expect(normalizeTemplateInput({ ...base, gx: -1 }).gx).toBe(WORLD_PIXELS - 1);
		expect(normalizeTemplateInput({ ...base, gx: -3 * WORLD_PIXELS - 7 }).gx).toBe(WORLD_PIXELS - 7);
		expect(normalizeTemplateInput({ ...base, gx: WORLD_PIXELS - 1 }).gx).toBe(WORLD_PIXELS - 1);
		expect(normalizeTemplateInput({ ...base, gy: -50 }).gy).toBe(0);
		expect(normalizeTemplateInput({ ...base, gy: WORLD_PIXELS }).gy).toBe(WORLD_PIXELS - 10);
		expect(normalizeTemplateInput({ ...base, gy: WORLD_PIXELS - 10 }).gy).toBe(WORLD_PIXELS - 10);
		expect(normalizeTemplateInput({ ...base, h: 4000, gy: WORLD_PIXELS - 5 }).gy).toBe(WORLD_PIXELS - 4000);
		expect(normalizeTemplateInput({ ...base, gx: 10.4, gy: 20.6 })).toMatchObject({ gx: 10, gy: 21 });
		for (const bad of ["5", null, Number.NaN, Number.POSITIVE_INFINITY, true]) {
			expect(refused(() => normalizeTemplateInput({ ...base, gx: bad })).message).toBe("Invalid gx");
			expect(refused(() => normalizeTemplateInput({ ...base, gy: bad })).message).toBe("Invalid gy");
		}
	});

	it("w and h: 1 to 4000 each, 4,000,000 pixels together", () => {
		expect(normalizeTemplateInput({ ...base, w: 4000, h: 1000 })).toMatchObject({ w: 4000, h: 1000 });
		expect(normalizeTemplateInput({ ...base, w: 2000, h: 2000 })).toMatchObject({ w: 2000, h: 2000 });
		expect(normalizeTemplateInput({ ...base, w: 1, h: 1 })).toMatchObject({ w: 1, h: 1 });
		for (const side of [0, -1, 4001, 0.2, "10", null]) {
			expect(refused(() => normalizeTemplateInput({ ...base, w: side })).status, `w ${side}`).toBe(400);
			expect(refused(() => normalizeTemplateInput({ ...base, h: side })).status, `h ${side}`).toBe(400);
		}
		expect(refused(() => normalizeTemplateInput({ ...base, w: 2001, h: 2000 })).message).toBe("Template too large (max 4000000 pixels)");
		expect(refused(() => normalizeTemplateInput({ ...base, w: 4000, h: 4000 })).status).toBe(400);
	});

	it("opacity is clamped to 0..1", () => {
		expect(normalizeTemplateInput({ ...base, opacity: 0.35 }).opacity).toBe(0.35);
		expect(normalizeTemplateInput({ ...base, opacity: 7 }).opacity).toBe(1);
		expect(normalizeTemplateInput({ ...base, opacity: -2 }).opacity).toBe(0);
		for (const bad of ["0.5", null, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(refused(() => normalizeTemplateInput({ ...base, opacity: bad })).message).toBe("Invalid opacity");
		}
	});

	it("disabled: unique colour ids 1 to 255, ascending, stored joined with commas", () => {
		expect(normalizeTemplateInput({ ...base, disabled: [5, 3, 5, 63, 1, 3] }).disabled).toBe("1,3,5,63");
		expect(normalizeTemplateInput({ ...base, disabled: [] }).disabled).toBe("");
		expect(parseDisabled("1,3,5,63")).toEqual([1, 3, 5, 63]);
		expect(parseDisabled("")).toEqual([]);
		const all = Array.from({ length: 255 }, (_, i) => 255 - i);
		const stored = normalizeTemplateInput({ ...base, disabled: [...all, ...all] }).disabled!;
		expect(parseDisabled(stored)).toEqual([...all].reverse());
		expect(stored.length).toBeLessThanOrEqual(1024);
		for (const bad of [[0], [256], [-1], [1.5], ["3"], [null], "1,2", { 0: 1 }, null]) {
			expect(refused(() => normalizeTemplateInput({ ...base, disabled: bad })).status, JSON.stringify(bad)).toBe(400);
		}
	});

	it("the switches must be booleans; sortOrder a whole number that fits the column", () => {
		for (const key of ["visible", "locked", "aspectLock", "easyPaint"]) {
			expect(normalizeTemplateInput({ ...base, [key]: true })[key as "visible"]).toBe(true);
			expect(normalizeTemplateInput({ ...base, [key]: false })[key as "visible"]).toBe(false);
			for (const bad of [1, "true", null]) {
				expect(refused(() => normalizeTemplateInput({ ...base, [key]: bad })).message).toBe(`Invalid ${key}`);
			}
		}
		expect(normalizeTemplateInput({ ...base, sortOrder: -4 }).sortOrder).toBe(-4);
		for (const bad of ["1", null, 2 ** 31, Number.NaN]) {
			expect(refused(() => normalizeTemplateInput({ ...base, sortOrder: bad })).message).toBe("Invalid sortOrder");
		}
	});

	it("a change returns only the fields it names, and keeps the template on the world when the height grows", () => {
		const current = { gy: WORLD_PIXELS - 10, w: 10, h: 10 };
		expect(normalizeTemplateInput({}, current)).toEqual({});
		expect(normalizeTemplateInput({ opacity: 3 }, current)).toEqual({ opacity: 1 });
		expect(normalizeTemplateInput({ name: " new " }, current)).toEqual({ name: "new" });
		expect(normalizeTemplateInput({ h: 50 }, current)).toEqual({ h: 50, gy: WORLD_PIXELS - 50 });
		expect(normalizeTemplateInput({ h: 5 }, current)).toEqual({ h: 5 });
		expect(normalizeTemplateInput({ gy: WORLD_PIXELS }, current)).toEqual({ gy: WORLD_PIXELS - 10 });
		// The size limit counts the stored side with the new one.
		expect(refused(() => normalizeTemplateInput({ w: 4000 }, { gy: 0, w: 10, h: 1001 })).message).toBe("Template too large (max 4000000 pixels)");
		expect(refused(() => normalizeTemplateInput({ name: "" }, current)).message).toBe("Name is required");
	});
});

/** The TemplateInputError that `run` throws (synchronous code). */
function refused(run: () => unknown): TemplateInputError {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(TemplateInputError);
		return error as TemplateInputError;
	}
	throw new Error("expected a TemplateInputError");
}

describe("decodeTemplateImage", () => {
	it("reads PNG, JPEG, WebP and GIF: the bytes as sent, their hash and the real size", async () => {
		for (const format of ["png", "jpeg", "webp", "gif"] as const) {
			const bytes = await solid(7, 5, format);
			const image = await decodeTemplateImage(dataUrl(bytes, `image/${format}`));
			expect(image.mime).toBe(`image/${format}`);
			expect(image.bytes.equals(bytes), format).toBe(true);
			expect(image.hash).toBe(sha256(bytes));
			expect([image.naturalW, image.naturalH], format).toEqual([7, 5]);
		}
	});

	it("an animated GIF counts as its first frame", async () => {
		const frames = await sharp({ create: { width: 4, height: 9, channels: 4, background: "#ff0000" } })
			.gif()
			.toBuffer();
		// Three frames of 4 x 9 in three colours, one under the other.
		const strip = Buffer.alloc(4 * 27 * 4, 255);
		for (let pixel = 0; pixel < 4 * 27; pixel++) {
			strip[pixel * 4 + Math.floor(pixel / 36)] = 0;
		}
		const animated = await sharp(strip, { raw: { width: 4, height: 27, channels: 4, pageHeight: 9 } })
			.gif({ loop: 0, delay: [100, 100, 100] })
			.toBuffer();
		expect((await sharp(animated).metadata()).pages).toBe(3);
		expect(await decodeTemplateImage(dataUrl(frames, "image/gif"))).toMatchObject({ naturalW: 4, naturalH: 9 });
		expect(await decodeTemplateImage(dataUrl(animated, "image/gif"))).toMatchObject({ naturalW: 4, naturalH: 9 });
	});

	it("a JPEG turned by its EXIF orientation has the size a browser shows", async () => {
		const turned = await sharp({ create: { width: 8, height: 3, channels: 3, background: "#336699" } })
			.withMetadata({ orientation: 6 })
			.jpeg()
			.toBuffer();
		expect(await decodeTemplateImage(dataUrl(turned, "image/jpeg"))).toMatchObject({ naturalW: 3, naturalH: 8 });
	});

	it("400 for anything that is not a base64 data URL of the four types", async () => {
		const b64 = PNG.toString("base64");
		for (const bad of [
			undefined, null, 5, {}, "", "hello", b64,
			`data:image/svg+xml;base64,${b64}`, `data:image/bmp;base64,${b64}`, `data:text/html;base64,${b64}`,
			`data:image/jpg;base64,${b64}`, `data:image/png,${b64}`, `data:image/png;charset=utf-8;base64,${b64}`,
			` data:image/png;base64,${b64}`, "data:image/png;base64,",
			`data:image/png;base64,${b64.slice(0, -4)}!!!!`, `data:image/png;base64,${b64}\n`, `data:image/png;base64,${b64}=`, `data:image/png;base64,${b64.slice(0, 10)} ${b64.slice(10)}`
		]) {
			const error = await refusal(() => decodeTemplateImage(bad))
				.catch(() => null);
			expect(error?.status, `${String(bad)
				.slice(0, 40)} … ${String(bad)
				.slice(-8)}`).toBe(400);
		}
	});

	it("400 for base64 that is not the one standard spelling of its bytes (the data URL must rebuild exactly)", async () => {
		// A zero byte after the picture so the text ends in "A==": "B==" decodes
		// to the same bytes, but no encoder writes it.
		const padded = Buffer.concat([PNG, Buffer.alloc(3 - (PNG.length % 3) + 1)]);
		const text = padded.toString("base64");
		expect(text.endsWith("AA==")).toBe(true);
		expect((await decodeTemplateImage(`data:image/png;base64,${text}`)).bytes.equals(padded)).toBe(true);
		const other = `${text.slice(0, -3)}B==`;
		expect(Buffer.from(other, "base64")
			.equals(padded)).toBe(true);
		expect((await refusal(() => decodeTemplateImage(`data:image/png;base64,${other}`))).message).toBe("Image is not valid base64");
		expect((await refusal(() => decodeTemplateImage(`data:image/png;base64,${text.replaceAll("=", "")}`))).message).toBe("Image is not valid base64");
	});

	it("413 over 2 MiB of decoded bytes; exactly 2 MiB passes the size check", async () => {
		const over = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES + 1 - PNG.length, 7)]);
		const error = await refusal(() => decodeTemplateImage(dataUrl(over)));
		expect(error.status).toBe(413);
		expect(error.message).toBe(IMAGE_TOO_LARGE);
		expect(IMAGE_TOO_LARGE).toBe("Image too large (max 2 MB)");
		// Far over the limit: refused by its length, before any decoding.
		expect((await refusal(() => decodeTemplateImage(`data:image/png;base64,${"A".repeat(8 * 1024 * 1024)}`))).status).toBe(413);

		// A real PNG padded after its end to exactly the limit (decoders stop at IEND).
		const exact = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES - PNG.length)]);
		expect(exact.length).toBe(MAX_IMAGE_BYTES);
		expect(await decodeTemplateImage(dataUrl(exact))).toMatchObject({ naturalW: 3, naturalH: 2, hash: sha256(exact) });
	});

	it("400 when the first bytes do not fit the named type", async () => {
		const jpeg = await solid(4, 4, "jpeg");
		const gif = await solid(4, 4, "gif");
		const webp = await solid(4, 4, "webp");
		for (const [bytes, mime] of [
			[jpeg, "image/png"], [PNG, "image/jpeg"], [PNG, "image/gif"], [PNG, "image/webp"], [gif, "image/webp"], [webp, "image/gif"],
			[Buffer.from("<html><script>alert(1)</script></html>"), "image/png"],
			[Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), "image/png"],
			[Buffer.from("RIFF1234WAVEfmt "), "image/webp"],
			[Buffer.from("GIF90a"), "image/gif"],
			[Buffer.from([0x89, 0x50, 0x4E, 0x47]), "image/png"]
		] as const) {
			expect((await refusal(() => decodeTemplateImage(dataUrl(bytes, mime)))).message, mime).toBe("Image content does not match its type");
		}
		expect(hasImageMagic(PNG, "image/png")).toBe(true);
		expect(hasImageMagic(jpeg, "image/jpeg")).toBe(true);
		expect(hasImageMagic(gif, "image/gif")).toBe(true);
		expect(hasImageMagic(webp, "image/webp")).toBe(true);
	});

	it("400 when the signature is right but no picture follows (sharp cannot read it)", async () => {
		const fakes: [Buffer, string][] = [
			[Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from("<script>alert(1)</script>".repeat(4))]), "image/png"],
			[Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64, 1)]), "image/jpeg"],
			[Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.alloc(3, 0xFF)]), "image/gif"],
			[Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4, 0), Buffer.from("WEBP", "ascii"), Buffer.alloc(20, 1)]), "image/webp"]
		];
		for (const [bytes, mime] of fakes) {
			const error = await refusal(() => decodeTemplateImage(dataUrl(bytes, mime)));
			expect(error.status, mime).toBe(400);
			expect(error.message, mime).toBe("Image could not be read");
		}
	});

	it("400 over 4000 pixels on a side or 4,000,000 pixels; the limits themselves pass", async () => {
		const tooLarge = "Image dimensions too large (max 4000 per side and 4000000 pixels)";
		for (const [w, h] of [[4001, 1], [1, 4001], [2001, 2000], [4000, 1001]] as const) {
			const error = await refusal(async () => decodeTemplateImage(dataUrl(await solid(w, h, "png"))));
			expect(error.status, `${w}x${h}`).toBe(400);
			expect(error.message, `${w}x${h}`).toBe(tooLarge);
		}
		for (const [w, h] of [[4000, 1], [1, 4000], [2000, 2000], [4000, 1000]] as const) {
			expect(await decodeTemplateImage(dataUrl(await solid(w, h, "png")))).toMatchObject({ naturalW: w, naturalH: h });
		}
	});
});

describe("/me/templates", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("401 without a session on every route, and nothing is stored", async () => {
		const { agent: owner } = await loggedIn();
		const id = (await owner.post("/me/templates")
			.send(body())).body.template.id as number;
		const before = await prisma.userTemplate.count();
		const anon = await agent();
		const answers = [
			await anon.get("/me/templates"),
			await anon.get(`/me/templates/${id}/image`),
			await anon.post("/me/templates")
				.send(body()),
			await anon.put(`/me/templates/${id}`)
				.send({ name: "x" }),
			await anon.delete(`/me/templates/${id}`)
		];
		for (const res of answers) {
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
		}
		expect(await prisma.userTemplate.count()).toBe(before);
		expect((await prisma.userTemplate.findUniqueOrThrow({ where: { id } })).name).toBe("Castle");
	});

	it("an account without templates gets an empty list and the limits", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.get("/me/templates");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ templates: [], limits: { maxTemplates: 30, maxImageBytes: 2_097_152, maxImagePixels: 4_000_000, maxSide: 4000 } });
	});

	it("POST creates the template: 201 with its meta, the row holds the bytes as sent", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/templates")
			.send(body({ disabled: [9, 2, 9], sortOrder: 3, easyPaint: true }));
		expect(res.status).toBe(201);
		expect(res.body).toEqual({
			template: {
				id: expect.any(Number),
				name: "Castle",
				imageHash: sha256(PNG),
				imageMime: "image/png",
				naturalW: 3,
				naturalH: 2,
				gx: 100,
				gy: 200,
				w: 30,
				h: 20,
				opacity: 0.7,
				visible: true,
				locked: false,
				aspectLock: true,
				easyPaint: true,
				disabled: [2, 9],
				sortOrder: 3,
				updatedAt: expect.any(String)
			}
		});
		expect(new Date(res.body.template.updatedAt).toISOString()).toBe(res.body.template.updatedAt);
		const row = await prisma.userTemplate.findUniqueOrThrow({ where: { id: res.body.template.id } });
		expect(row).toMatchObject({ userId: user.id, name: "Castle", disabled: "2,9", imageHash: sha256(PNG), imageMime: "image/png" });
		expect(Buffer.from(row.image)
			.equals(PNG)).toBe(true);

		const list = await a.get("/me/templates");
		expect(list.body.templates).toEqual([res.body.template]);
		expect(JSON.stringify(list.body)).not.toContain(PNG.toString("base64"));
		expect(list.body.templates[0]).not.toHaveProperty("image");
		expect(list.body.templates[0]).not.toHaveProperty("userId");
	});

	it("POST normalises what it stores: name, wrapped gx, clamped gy and opacity, sorted unique disabled", async () => {
		const { agent: a } = await loggedIn();
		const res = await a.post("/me/templates")
			.send(body({ name: "  My\tcastle\u0000 ", gx: WORLD_PIXELS + 12, gy: WORLD_PIXELS + 5, w: 40, h: 25, opacity: 4, disabled: [63, 1, 63, 7] }));
		expect(res.status).toBe(201);
		expect(res.body.template).toMatchObject({ name: "My castle", gx: 12, gy: WORLD_PIXELS - 25, opacity: 1, disabled: [1, 7, 63], sortOrder: 0 });
		const negative = await a.post("/me/templates")
			.send(body({ gx: -1, gy: -9, opacity: -1 }));
		expect(negative.body.template).toMatchObject({ gx: WORLD_PIXELS - 1, gy: 0, opacity: 0 });
	});

	it("POST answers 400 with the reason for a refused field, and stores nothing", async () => {
		const { user, agent: a } = await loggedIn();
		const cases: [Record<string, unknown>, string][] = [
			[{ name: "   " }, "Name is required"],
			[{ name: 12 }, "Invalid name"],
			[{ gx: "1" }, "Invalid gx"],
			[{ w: 0 }, "Invalid w (1 to 4000)"],
			[{ h: 4001 }, "Invalid h (1 to 4000)"],
			[{ w: 2001, h: 2000 }, "Template too large (max 4000000 pixels)"],
			[{ opacity: "1" }, "Invalid opacity"],
			[{ visible: "yes" }, "Invalid visible"],
			[{ disabled: [0] }, "Invalid disabled (colour ids 1 to 255)"],
			[{ disabled: "1" }, "Invalid disabled"],
			[{ sortOrder: "first" }, "Invalid sortOrder"],
			[{ image: undefined }, "Image is required (a PNG, JPEG, WebP or GIF data URL)"],
			[{ image: "https://example.com/a.png" }, "Image must be a base64 data URL of a PNG, JPEG, WebP or GIF picture"],
			[{ image: dataUrl(Buffer.from("<html></html>")) }, "Image content does not match its type"],
			[{ image: dataUrl(Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(40, 3)])) }, "Image could not be read"]
		];
		for (const [over, message] of cases) {
			const res = await a.post("/me/templates")
				.send(body(over));
			expect(res.status, message).toBe(400);
			expect(res.body, message).toEqual({ error: message, status: 400 });
		}
		const empty = await a.post("/me/templates");
		expect(empty.status).toBe(400);
		expect(empty.body).toEqual({ error: "Invalid template", status: 400 });
		expect(await prisma.userTemplate.count({ where: { userId: user.id } })).toBe(0);
	});

	it("POST answers 400 for a picture over the dimension limits", async () => {
		const { user, agent: a } = await loggedIn();
		for (const [w, h] of [[4001, 2], [2001, 2000]] as const) {
			const res = await a.post("/me/templates")
				.send(body({ image: dataUrl(await solid(w, h, "png")) }));
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Image dimensions too large (max 4000 per side and 4000000 pixels)", status: 400 });
		}
		expect(await prisma.userTemplate.count({ where: { userId: user.id } })).toBe(0);
	});

	it("GET image: the bytes as uploaded, as a download of the stored type that is cached privately", async () => {
		const { agent: a } = await loggedIn();
		for (const format of ["png", "jpeg", "webp", "gif"] as const) {
			const bytes = await solid(6, 4, format);
			const created = await a.post("/me/templates")
				.send(body({ image: dataUrl(bytes, `image/${format}`) }));
			expect(created.status, format).toBe(201);
			expect(created.body.template).toMatchObject({ imageMime: `image/${format}`, imageHash: sha256(bytes), naturalW: 6, naturalH: 4 });

			const res = await a.get(`/me/templates/${created.body.template.id}/image?h=${created.body.template.imageHash}`)
				.buffer(true)
				.parse((response, done) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () => done(null, Buffer.concat(chunks)));
				});
			expect(res.status).toBe(200);
			expect((res.body as Buffer).equals(bytes), format).toBe(true);
			expect(res.headers["content-type"]).toBe(`image/${format}`);
			expect(res.headers["x-content-type-options"]).toBe("nosniff");
			expect(res.headers["content-disposition"]).toBe("attachment");
			expect(res.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
			expect(res.headers["content-length"]).toBe(String(bytes.length));
			// The data URL the client builds from the answer is the one it sent.
			expect(dataUrl(res.body as Buffer, res.headers["content-type"])).toBe(dataUrl(bytes, `image/${format}`));

			// The hash in the query is only a cache key.
			const plain = await a.get(`/me/templates/${created.body.template.id}/image`);
			expect(plain.status).toBe(200);
			const wrong = await a.get(`/me/templates/${created.body.template.id}/image?h=nonsense`);
			expect(wrong.status).toBe(200);
		}
	});

	it("a picture larger than the 1 MiB body limit of other routes is stored and comes back byte for byte", async () => {
		const { agent: a } = await loggedIn();
		// Noise does not compress: about 1.4 MB of PNG.
		const big = await sharp(randomBytes(600 * 600 * 4), { raw: { width: 600, height: 600, channels: 4 } })
			.png({ compressionLevel: 0 })
			.toBuffer();
		expect(big.length).toBeGreaterThan(JSON_BODY_LIMIT);
		expect(big.length).toBeLessThan(MAX_IMAGE_BYTES);
		const created = await a.post("/me/templates")
			.send(body({ image: dataUrl(big), w: 600, h: 600 }));
		expect(created.status).toBe(201);
		expect(created.body.template).toMatchObject({ naturalW: 600, naturalH: 600, imageHash: sha256(big) });
		const res = await a.get(`/me/templates/${created.body.template.id}/image`)
			.buffer(true)
			.parse((response, done) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => done(null, Buffer.concat(chunks)));
			});
		expect((res.body as Buffer).equals(big)).toBe(true);

		// The same body through the /api prefix of frontend2, and as a change.
		const viaApi = await a.post("/api/me/templates")
			.send(body({ image: dataUrl(big), w: 600, h: 600 }));
		expect(viaApi.status).toBe(201);
		const changed = await a.put(`/me/templates/${created.body.template.id}`)
			.send({ image: dataUrl(big) });
		expect(changed.status).toBe(200);
	});

	it("413 for a picture over 2 MiB (the route's answer), and for a body over 3 MiB (the parser's answer)", async () => {
		const { user, agent: a } = await loggedIn();
		const over = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES + 1 - PNG.length, 7)]);
		const res = await a.post("/me/templates")
			.send(body({ image: dataUrl(over) }));
		expect(res.status).toBe(413);
		expect(res.body).toEqual({ error: "Image too large (max 2 MB)", status: 413 });

		const huge = await a.post("/me/templates")
			.send(body({ image: dataUrl(Buffer.alloc(3 * 1024 * 1024, 7)) }));
		expect(huge.status).toBe(413);
		expect(huge.body).toEqual({ error: "Payload too large" });

		const existing = (await a.post("/me/templates")
			.send(body())).body.template;
		const put = await a.put(`/me/templates/${existing.id}`)
			.send({ image: dataUrl(over) });
		expect(put.status).toBe(413);
		expect(put.body).toEqual({ error: "Image too large (max 2 MB)", status: 413 });
		expect(await prisma.userTemplate.count({ where: { userId: user.id } })).toBe(1);
		expect((await prisma.userTemplate.findUniqueOrThrow({ where: { id: existing.id } })).imageHash).toBe(sha256(PNG));
	});

	it("the larger body limit is for these two routes only", async () => {
		const { agent: a } = await loggedIn();
		const padding = "x".repeat(JSON_BODY_LIMIT + 1024);
		for (const [method, path] of [
			["post", "/me/update"], ["post", "/favorite-location"], ["post", "/me/templates/1/image"], ["post", "/me/templates/x"], ["delete", "/me/templates/1"], ["post", "/me/templatesx"]
		] as const) {
			const res = await a[method](path)
				.send({ padding });
			expect(res.status, path).toBe(413);
			expect(res.body, path).toEqual({ error: "Payload too large" });
		}
	});

	it("the list is ordered by sortOrder, then id", async () => {
		const { agent: a } = await loggedIn();
		const ids: Record<string, number> = {};
		for (const [name, sortOrder] of [["c", 2], ["a", 0], ["d", 2], ["b", 1], ["z", -1]] as const) {
			ids[name] = (await a.post("/me/templates")
				.send(body({ name, sortOrder }))).body.template.id;
		}
		const list = await a.get("/me/templates");
		expect(list.body.templates.map((t: { name: string }) => t.name)).toEqual(["z", "a", "b", "c", "d"]);
		expect(ids["c"]!).toBeLessThan(ids["d"]!);
	});

	it("PUT changes only the fields it names and answers the new meta", async () => {
		const { agent: a } = await loggedIn();
		const created = (await a.post("/me/templates")
			.send(body({ disabled: [4] }))).body.template;

		const renamed = await a.put(`/me/templates/${created.id}`)
			.send({ name: "  Tower\n" });
		expect(renamed.status).toBe(200);
		expect(renamed.body).toEqual({ template: { ...created, name: "Tower", updatedAt: expect.any(String) } });

		const moved = await a.put(`/me/templates/${created.id}`)
			.send({ gx: -5, gy: WORLD_PIXELS, opacity: 9, visible: false, locked: true, aspectLock: false, easyPaint: true, disabled: [8, 8, 1], sortOrder: 6, w: 50, h: 60 });
		expect(moved.status).toBe(200);
		expect(moved.body.template).toEqual({
			...created,
			name: "Tower",
			gx: WORLD_PIXELS - 5,
			gy: WORLD_PIXELS - 60,
			w: 50,
			h: 60,
			opacity: 1,
			visible: false,
			locked: true,
			aspectLock: false,
			easyPaint: true,
			disabled: [1, 8],
			sortOrder: 6,
			updatedAt: expect.any(String)
		});
		expect(Date.parse(moved.body.template.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));

		// A taller template at the bottom edge is moved up to stay on the world.
		const taller = await a.put(`/me/templates/${created.id}`)
			.send({ h: 100 });
		expect(taller.body.template).toMatchObject({ h: 100, gy: WORLD_PIXELS - 100 });

		// An empty change is fine and changes nothing but the time.
		const nothing = await a.put(`/me/templates/${created.id}`)
			.send({});
		expect(nothing.status).toBe(200);
		expect(nothing.body.template).toEqual({ ...taller.body.template, updatedAt: expect.any(String) });
		expect((await a.get("/me/templates")).body.templates).toEqual([nothing.body.template]);
	});

	it("PUT with an image replaces the picture, its type, hash and size; without one the picture stays", async () => {
		const { agent: a } = await loggedIn();
		const created = (await a.post("/me/templates")
			.send(body())).body.template;
		const jpeg = await solid(9, 11, "jpeg");
		const res = await a.put(`/me/templates/${created.id}`)
			.send({ image: dataUrl(jpeg, "image/jpeg") });
		expect(res.status).toBe(200);
		expect(res.body.template).toEqual({ ...created, imageMime: "image/jpeg", imageHash: sha256(jpeg), naturalW: 9, naturalH: 11, updatedAt: expect.any(String) });
		const image = await a.get(`/me/templates/${created.id}/image`)
			.buffer(true)
			.parse((response, done) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => done(null, Buffer.concat(chunks)));
			});
		expect(image.headers["content-type"]).toBe("image/jpeg");
		expect((image.body as Buffer).equals(jpeg)).toBe(true);

		await a.put(`/me/templates/${created.id}`)
			.send({ name: "Still the jpeg" });
		expect((await prisma.userTemplate.findUniqueOrThrow({ where: { id: created.id } })).imageHash).toBe(sha256(jpeg));
	});

	it("PUT answers 400 for a refused field or picture and leaves the row as it was", async () => {
		const { agent: a } = await loggedIn();
		const created = (await a.post("/me/templates")
			.send(body())).body.template;
		const cases: [Record<string, unknown>, string][] = [
			[{ name: "" }, "Name is required"],
			[{ w: 5000 }, "Invalid w (1 to 4000)"],
			[{ name: "ok", opacity: null }, "Invalid opacity"],
			[{ disabled: [256] }, "Invalid disabled (colour ids 1 to 255)"],
			[{ name: "ok", image: "data:image/png;base64,AAAA" }, "Image content does not match its type"],
			[{ image: null }, "Image is required (a PNG, JPEG, WebP or GIF data URL)"]
		];
		for (const [change, message] of cases) {
			const res = await a.put(`/me/templates/${created.id}`)
				.send(change);
			expect(res.status, message).toBe(400);
			expect(res.body, message).toEqual({ error: message, status: 400 });
		}
		expect((await a.get("/me/templates")).body.templates).toEqual([created]);
	});

	it("DELETE removes the template; a second delete, and any unknown id, is 404", async () => {
		const { agent: a } = await loggedIn();
		const created = (await a.post("/me/templates")
			.send(body())).body.template;
		const res = await a.delete(`/me/templates/${created.id}`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.userTemplate.findUnique({ where: { id: created.id } })).toBeNull();
		expect((await a.get("/me/templates")).body.templates).toEqual([]);

		for (const id of [created.id, 999_999_999, "abc", "1e3", "-1", "99999999999999999999"]) {
			for (const answer of [
				await a.delete(`/me/templates/${id}`),
				await a.put(`/me/templates/${id}`)
					.send({ name: "x" }),
				await a.get(`/me/templates/${id}/image`)
			]) {
				expect(answer.status, String(id)).toBe(404);
				expect(answer.body, String(id)).toEqual(NOT_FOUND);
			}
		}
	});

	it("a template of another account does not exist for the caller: no list entry, 404 on image, change and delete", async () => {
		const { user: alice, agent: a } = await loggedIn();
		const { user: bob, agent: b } = await loggedIn();
		const mine = (await a.post("/me/templates")
			.send(body({ name: "Alice's" }))).body.template;
		const theirs = (await b.post("/me/templates")
			.send(body({ name: "Bob's", image: dataUrl(await solid(5, 5, "png")) }))).body.template;

		expect((await a.get("/me/templates")).body.templates).toEqual([mine]);
		expect((await b.get("/me/templates")).body.templates).toEqual([theirs]);

		const image = await b.get(`/me/templates/${mine.id}/image?h=${mine.imageHash}`);
		expect(image.status).toBe(404);
		expect(image.body).toEqual(NOT_FOUND);
		const put = await b.put(`/me/templates/${mine.id}`)
			.send({ name: "Stolen", image: dataUrl(await solid(2, 2, "png")), gx: 1 });
		expect(put.status).toBe(404);
		expect(put.body).toEqual(NOT_FOUND);
		const del = await b.delete(`/me/templates/${mine.id}`);
		expect(del.status).toBe(404);
		expect(del.body).toEqual(NOT_FOUND);

		const row = await prisma.userTemplate.findUniqueOrThrow({ where: { id: mine.id } });
		expect(row).toMatchObject({ userId: alice.id, name: "Alice's", gx: 100, imageHash: sha256(PNG) });
		expect(await prisma.userTemplate.count({ where: { userId: bob.id } })).toBe(1);
		// A body cannot name another owner.
		const sneaky = await b.put(`/me/templates/${theirs.id}`)
			.send({ userId: alice.id, id: mine.id, name: "Bob's 2" });
		expect(sneaky.status).toBe(200);
		expect(await prisma.userTemplate.findUniqueOrThrow({ where: { id: theirs.id } })).toMatchObject({ userId: bob.id, name: "Bob's 2" });
		const sneakyPost = await b.post("/me/templates")
			.send(body({ userId: alice.id, id: 123_456 }));
		expect(await prisma.userTemplate.findUniqueOrThrow({ where: { id: sneakyPost.body.template.id } })).toMatchObject({ userId: bob.id });
		expect(sneakyPost.body.template.id).not.toBe(123_456);
	});

	it("409 at 30 templates, also for parallel requests; deleting one frees a slot; another account is not affected", async () => {
		const { user, agent: a } = await loggedIn();
		const { agent: b } = await loggedIn();
		await prisma.userTemplate.createMany({
			data: Array.from({ length: MAX_TEMPLATES_PER_USER - 1 }, (_, i) => ({
				userId: user.id, name: `seed ${i}`, imageMime: "image/png", image: new Uint8Array(PNG), imageHash: sha256(PNG), naturalW: 3, naturalH: 2,
				gx: 0, gy: 0, w: 3, h: 2, opacity: 1, visible: true, locked: false, aspectLock: true, disabled: ""
			}))
		});
		// One slot left, five requests at once: exactly one gets it.
		const answers = await Promise.all(Array.from({ length: 5 }, () => a.post("/me/templates")
			.send(body())));
		expect(answers.map(res => res.status)
			.sort()).toEqual([201, 409, 409, 409, 409]);
		expect(await prisma.userTemplate.count({ where: { userId: user.id } })).toBe(MAX_TEMPLATES_PER_USER);

		const full = await a.post("/me/templates")
			.send(body());
		expect(full.status).toBe(409);
		expect(full.body).toEqual({ error: "Template limit reached (max 30)", status: 409 });
		expect(TEMPLATE_LIMIT_REACHED).toBe("Template limit reached (max 30)");

		// A full account can still change and read what it has.
		const first = (await a.get("/me/templates")).body.templates[0];
		expect((await a.put(`/me/templates/${first.id}`)
			.send({ name: "renamed" })).status).toBe(200);
		expect((await b.post("/me/templates")
			.send(body())).status).toBe(201);

		expect((await a.delete(`/me/templates/${first.id}`)).status).toBe(200);
		expect((await a.post("/me/templates")
			.send(body())).status).toBe(201);
		expect((await a.post("/me/templates")
			.send(body())).status).toBe(409);
	});

	it("a banned account still reads and manages its templates, like its favourite locations", async () => {
		const { user, agent: a } = await loggedIn();
		const created = (await a.post("/me/templates")
			.send(body())).body.template;
		await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing" } });
		expect((await a.get("/me/templates")).body.templates).toHaveLength(1);
		expect((await a.get(`/me/templates/${created.id}/image`)).status).toBe(200);
		expect((await a.put(`/me/templates/${created.id}`)
			.send({ name: "still mine" })).status).toBe(200);
		expect((await a.post("/me/templates")
			.send(body())).status).toBe(201);
		expect((await a.delete(`/me/templates/${created.id}`)).status).toBe(200);
	});

	it("429 after 60 creates and changes in a minute, per account; reads and deletes are not counted", async () => {
		await withRateLimit(async () => {
			const { agent: a } = await loggedIn();
			const { agent: b } = await loggedIn();
			const created = await a.post("/me/templates")
				.send(body());
			expect(created.status).toBe(201);
			for (let i = 1; i < TEMPLATE_WRITE_LIMIT; i++) {
				const res = await a.put(`/me/templates/${created.body.template.id}`)
					.send({ gx: i });
				expect(res.status, `write ${i + 1}`).toBe(200);
			}
			for (const res of [
				await a.put(`/me/templates/${created.body.template.id}`)
					.send({ gx: 999 }),
				await a.post("/me/templates")
					.send(body())
			]) {
				expect(res.status).toBe(429);
				expect(res.body).toEqual({ error: TEMPLATE_RATE_LIMITED, status: 429 });
			}
			expect(TEMPLATE_RATE_LIMITED).toBe("Too many template changes. Please try again later.");
			expect((await prisma.userTemplate.findUniqueOrThrow({ where: { id: created.body.template.id } })).gx).toBe(TEMPLATE_WRITE_LIMIT - 1);
			expect((await a.get("/me/templates")).status).toBe(200);
			expect((await b.post("/me/templates")
				.send(body())).status).toBe(201);
			expect((await a.delete(`/me/templates/${created.body.template.id}`)).status).toBe(200);
		});
	});

	it("deleting the account deletes its templates and nobody else's", async () => {
		const { user, agent: a } = await loggedIn();
		const { user: other, agent: b } = await loggedIn();
		await a.post("/me/templates")
			.send(body());
		await a.post("/me/templates")
			.send(body());
		await b.post("/me/templates")
			.send(body());
		await new UserService(prisma).deleteAccount(user.id);
		expect(await prisma.userTemplate.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.userTemplate.count({ where: { userId: other.id } })).toBe(1);
	});
});
