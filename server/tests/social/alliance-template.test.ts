import { createHash } from "node:crypto";
import type TestAgent from "supertest/lib/agent.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { encodePng } from "../helpers/png.js";
import { paletteRgba } from "../paint/helpers.js";
import { ALLIANCE_TEMPLATE_BOARD_SIZE, resetAllianceTemplateCache } from "../../src/services/alliance-template.js";
import { addMembers, createAllianceVia, ensureTile, inviteFor, joinVia, paintPixel, signedIn } from "./helpers.js";

type Rgba = [number, number, number, number];
const NONE: Rgba = [0, 0, 0, 0];
const FORBIDDEN = { error: "Forbidden", status: 403 };

const png = (w: number, h: number, pixels: Rgba[]) => encodePng(Uint8Array.from(pixels.flat()), w, h);
const sha256 = (bytes: Buffer) => createHash("sha256")
	.update(bytes)
	.digest("hex");

/** Saves an account template through the real route; returns its id. */
async function saveTemplate(a: TestAgent, image: Buffer, place: { gx: number; gy: number; w: number; h: number }, name = "Castle"): Promise<number> {
	const res = await a.post("/me/templates")
		.send({
			name,
			image: `data:image/png;base64,${image.toString("base64")}`,
			...place,
			opacity: 0.7,
			visible: true,
			locked: false,
			aspectLock: true,
			easyPaint: false,
			disabled: []
		});
	if (res.status !== 201) throw new Error(`save template failed: ${res.status} ${res.text}`);
	return res.body.template.id as number;
}

// A 4 x 2 template over the edge between tiles 1030 and 1031: six wanted pixels.
const TX = 1030;
const TY = 1030;
const PLACE = { gx: TX * 1000 + 998, gy: TY * 1000 + 500, w: 4, h: 2 };
const IMAGE = png(4, 2, [
	paletteRgba(5),
	paletteRgba(7),
	paletteRgba(5),
	paletteRgba(5),
	paletteRgba(1),
	NONE,
	paletteRgba(5),
	NONE
]);

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	resetAllianceTemplateCache();
});

describe("alliance template: who may do what", () => {
	it("needs a session", async () => {
		const a = await agent();
		expect((await a.get("/alliance/template")).status)
			.toBe(401);
		expect((await a.get("/alliance/template/image")).status)
			.toBe(401);
		expect((await a.put("/alliance/template")
			.send({ templateId: 1 })).status)
			.toBe(401);
		expect((await a.delete("/alliance/template")).status)
			.toBe(401);
	});

	it("answers 403 to a player in no alliance", async () => {
		const { agent: a } = await signedIn();
		const templateId = await saveTemplate(a, IMAGE, PLACE);
		for (const res of [
			await a.get("/alliance/template"),
			await a.get("/alliance/template/image"),
			await a.put("/alliance/template")
				.send({ templateId }),
			await a.delete("/alliance/template")
		]) {
			expect(res.status)
				.toBe(403);
			expect(res.body)
				.toEqual(FORBIDDEN);
		}
	});

	it("lets only an alliance admin set and remove it", async () => {
		const { agent: admin } = await signedIn();
		const allianceId = await createAllianceVia(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, await inviteFor(admin));

		expect((await member.get("/alliance/template")).body)
			.toEqual({ template: null });
		expect((await member.get("/alliance/template/image")).status)
			.toBe(404);
		expect((await member.get("/alliance")).body)
			.not.toHaveProperty("template");

		const memberTemplate = await saveTemplate(member, IMAGE, PLACE);
		const refused = await member.put("/alliance/template")
			.send({ templateId: memberTemplate });
		expect(refused.status)
			.toBe(403);
		expect(await prisma.allianceTemplate.count({ where: { allianceId } }))
			.toBe(0);

		// Only the caller's own account templates can be copied.
		for (const templateId of [memberTemplate, 999_999_999]) {
			const res = await admin.put("/alliance/template")
				.send({ templateId });
			expect(res.status)
				.toBe(404);
			expect(res.body)
				.toEqual({ error: "Template not found", status: 404 });
		}
		expect((await admin.put("/alliance/template")
			.send({ templateId: "x" })).status)
			.toBe(400);

		const adminTemplate = await saveTemplate(admin, IMAGE, PLACE);
		const set = await admin.put("/alliance/template")
			.send({ templateId: adminTemplate });
		expect(set.status)
			.toBe(200);
		expect(set.body)
			.toEqual({ success: true });

		expect((await member.delete("/alliance/template")).status)
			.toBe(403);
		expect(await prisma.allianceTemplate.count({ where: { allianceId } }))
			.toBe(1);

		expect((await admin.delete("/alliance/template")).body)
			.toEqual({ success: true });
		expect(await prisma.allianceTemplate.count({ where: { allianceId } }))
			.toBe(0);
		expect((await member.get("/alliance/template")).body)
			.toEqual({ template: null });
	});
});

describe("alliance template: progress and board", () => {
	let admin: Awaited<ReturnType<typeof signedIn>>;
	let member: Awaited<ReturnType<typeof signedIn>>;
	let outsider: Awaited<ReturnType<typeof signedIn>>;
	let allianceId: number;
	let templateId: number;

	beforeAll(async () => {
		admin = await signedIn();
		allianceId = await createAllianceVia(admin.agent);
		member = await signedIn();
		await joinVia(member.agent, await inviteFor(admin.agent));
		outsider = await signedIn();
		templateId = await saveTemplate(admin.agent, IMAGE, PLACE, "Shared castle");

		await paintPixel(admin.user.id, { tileX: TX, tileY: TY, x: 998, y: 500, colorId: 5 }); // right
		await paintPixel(member.user.id, { tileX: TX, tileY: TY, x: 999, y: 500, colorId: 7 }); // right
		await paintPixel(member.user.id, { tileX: TX + 1, tileY: TY, x: 0, y: 500, colorId: 5 }); // right, next tile
		await paintPixel(outsider.user.id, { tileX: TX + 1, tileY: TY, x: 1, y: 500, colorId: 5 }); // right, not a member
		await paintPixel(admin.user.id, { tileX: TX, tileY: TY, x: 998, y: 501, colorId: 5 }); // wrong colour
		await paintPixel(admin.user.id, { tileX: TX, tileY: TY, x: 999, y: 501, colorId: 5 }); // no template pixel
		await paintPixel(member.user.id, { tileX: TX, tileY: TY, x: 997, y: 500, colorId: 5 }); // beside it
	});

	it("shows the copy, the shared progress and the standing pixels by painter", async () => {
		expect((await admin.agent.put("/alliance/template")
			.send({ templateId })).status)
			.toBe(200);
		const row = await prisma.allianceTemplate.findUniqueOrThrow({ where: { allianceId } });

		const res = await member.agent.get("/alliance/template");
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({
				template: {
					name: "Shared castle",
					...PLACE,
					naturalW: 4,
					naturalH: 2,
					imageHash: sha256(IMAGE),
					imageMime: "image/png",
					setAt: row.setAt.toISOString(),
					setBy: { id: admin.user.id, name: admin.user.name }
				},
				progress: { total: 6, correct: 4, percent: 66 },
				board: [
					{ userId: member.user.id, name: member.user.name, pixels: 2, percent: 33.3 },
					{ userId: admin.user.id, name: admin.user.name, pixels: 1, percent: 16.6 }
				],
				others: 1
			});

		const view = await member.agent.get("/alliance");
		expect(view.body.template)
			.toEqual({ name: "Shared castle", imageHash: sha256(IMAGE), setAt: row.setAt.toISOString() });
	});

	it("serves the picture to members only, privately", async () => {
		const res = await member.agent.get(`/alliance/template/image?h=${sha256(IMAGE)}`)
			.buffer(true)
			.parse((response, done) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => done(null, Buffer.concat(chunks)));
			});
		expect(res.status)
			.toBe(200);
		expect(res.headers["content-type"])
			.toBe("image/png");
		expect(res.headers["cache-control"])
			.toBe("private, max-age=31536000, immutable");
		expect(res.headers["x-content-type-options"])
			.toBe("nosniff");
		expect(Buffer.compare(res.body as Buffer, IMAGE))
			.toBe(0);
		expect((await member.agent.get("/alliance/template/image")).headers["cache-control"])
			.toBe("private, no-cache");
		expect((await outsider.agent.get("/alliance/template/image")).status)
			.toBe(403);
		expect((await outsider.agent.get("/alliance/template")).status)
			.toBe(403);
	});

	it("keeps the count for a minute and counts again when the template is set", async () => {
		expect((await admin.agent.get("/alliance/template")).body.progress.correct)
			.toBe(4);
		await paintPixel(admin.user.id, { tileX: TX + 1, tileY: TY, x: 0, y: 501, colorId: 5 }); // right
		expect((await admin.agent.get("/alliance/template")).body.progress.correct)
			.toBe(4);

		await admin.agent.put("/alliance/template")
			.send({ templateId });
		const res = await admin.agent.get("/alliance/template");
		expect(res.body.progress)
			.toEqual({ total: 6, correct: 5, percent: 83 });
		// Equal pixels: the lower user id first.
		expect(res.body.board.map((entry: { userId: number; pixels: number }) => [entry.userId, entry.pixels]))
			.toEqual([[admin.user.id, 2], [member.user.id, 2]]);
		expect(res.body.others)
			.toBe(1);
	});

	it("stops counting a pixel that was painted over", async () => {
		await prisma.pixel.updateMany({
			where: { tileX: TX, tileY: TY, x: 999, y: 500 },
			data: { colorId: 9, paintedBy: outsider.user.id }
		});
		const res = await member.agent.get("/alliance/template");
		expect(res.body.progress.correct)
			.toBe(4);
		expect(res.body.board)
			.toEqual([
				{ userId: admin.user.id, name: admin.user.name, pixels: 2, percent: 33.3 },
				{ userId: member.user.id, name: member.user.name, pixels: 1, percent: 16.6 }
			]);
	});

	it("keeps working when the source template is deleted", async () => {
		expect((await admin.agent.delete(`/me/templates/${templateId}`)).status)
			.toBe(200);
		const res = await member.agent.get("/alliance/template");
		expect(res.body.template.name)
			.toBe("Shared castle");
		expect(res.body.progress.total)
			.toBe(6);
		expect((await member.agent.get("/alliance/template/image")).status)
			.toBe(200);
	});

	it("drops a member who left from the board; their pixels count as others", async () => {
		expect((await member.agent.post("/alliance/leave")).status)
			.toBe(200);
		expect((await member.agent.get("/alliance/template")).status)
			.toBe(403);
		const res = await admin.agent.get("/alliance/template");
		expect(res.body.board.map((entry: { userId: number }) => entry.userId))
			.toEqual([admin.user.id]);
		expect(res.body.others)
			.toBe(2);
	});

	it("is removed with the alliance", async () => {
		expect(await prisma.allianceTemplate.count({ where: { allianceId } }))
			.toBe(1);
		// The last member out removes the alliance.
		expect((await admin.agent.post("/alliance/leave")).status)
			.toBe(200);
		expect(await prisma.alliance.count({ where: { id: allianceId } }))
			.toBe(0);
		expect(await prisma.allianceTemplate.count({ where: { allianceId } }))
			.toBe(0);
	});
});

describe("alliance template: a long board and a resized template", () => {
	it("shows the top 50 and the caller's own row below the cut", async () => {
		const BX = 1040;
		const width = 120;
		const { agent: admin, user } = await signedIn();
		const allianceId = await createAllianceVia(admin);
		await addMembers(allianceId, ALLIANCE_TEMPLATE_BOARD_SIZE + 1);
		const others = await prisma.user.findMany({ where: { allianceId, id: { not: user.id } }, select: { id: true }, orderBy: { id: "asc" } });
		await ensureTile(BX, BX);
		// Two pixels for each of the 51 other members, one for the caller.
		await prisma.pixel.createMany({
			data: [
				...others.flatMap((other, i) => [0, 1].map(k => ({ season: 0, tileX: BX, tileY: BX, x: i * 2 + k, y: 0, colorId: 5, paintedBy: other.id }))),
				{ season: 0, tileX: BX, tileY: BX, x: 110, y: 0, colorId: 5, paintedBy: user.id }
			]
		});
		const templateId = await saveTemplate(admin, png(width, 1, Array.from({ length: width }, () => paletteRgba(5))), { gx: BX * 1000, gy: BX * 1000, w: width, h: 1 });
		await admin.put("/alliance/template")
			.send({ templateId });

		const res = await admin.get("/alliance/template");
		expect(res.body.progress)
			.toEqual({ total: 120, correct: 103, percent: 85 });
		expect(res.body.board)
			.toHaveLength(ALLIANCE_TEMPLATE_BOARD_SIZE);
		expect(res.body.board[0])
			.toMatchObject({ userId: others[0]!.id, pixels: 2, percent: 1.6 });
		expect(res.body.me)
			.toEqual({ rank: 52, userId: user.id, name: user.name, pixels: 1, percent: 0.8 });
		expect(res.body.others)
			.toBe(0);
	});

	it("counts a template placed at twice its size", async () => {
		const RX = 1050;
		const { agent: admin, user } = await signedIn();
		await createAllianceVia(admin);
		const templateId = await saveTemplate(admin, png(2, 2, Array.from({ length: 4 }, () => paletteRgba(5))), { gx: RX * 1000 + 10, gy: RX * 1000 + 10, w: 4, h: 4 });
		await paintPixel(user.id, { tileX: RX, tileY: RX, x: 13, y: 13, colorId: 5 });
		await admin.put("/alliance/template")
			.send({ templateId });
		const res = await admin.get("/alliance/template");
		expect(res.body.template)
			.toMatchObject({ w: 4, h: 4, naturalW: 2, naturalH: 2 });
		expect(res.body.progress)
			.toEqual({ total: 16, correct: 1, percent: 6 });
	});
});
