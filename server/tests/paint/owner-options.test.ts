import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// account-security.ts reads the key once, at import.
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { paintArea, tileInPaintArea } from "../../src/config/paint-area.js";
import { smtpConfigured } from "../../src/services/account-security.js";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { signedIn } from "../social/helpers.js";
import { paintPixels } from "../staff/helpers.js";

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	process.env["PAINT_AREA"] = "";
	process.env["EMAIL_ENABLED"] = "";
});

afterEach(() => {
	process.env["PAINT_AREA"] = "";
	process.env["EMAIL_ENABLED"] = "";
	vi.restoreAllMocks();
});

describe("PAINT_AREA", () => {
	it("reads the corners, goes round the edge of the world, and ignores a value it cannot read", () => {
		expect(paintArea())
			.toBeNull();
		process.env["PAINT_AREA"] = " 600, 700,605,702 ";
		const area = paintArea()!;
		expect(area)
			.toEqual({ x0: 600, y0: 700, x1: 605, y1: 702 });
		expect([tileInPaintArea(area, 600, 700), tileInPaintArea(area, 605, 702), tileInPaintArea(area, 606, 700), tileInPaintArea(area, 600, 703)])
			.toEqual([true, true, false, false]);
		const round = { x0: 2046, y0: 0, x1: 1, y1: 5 };
		expect([2045, 2046, 2047, 0, 1, 2].map(x => tileInPaintArea(round, x, 3)))
			.toEqual([false, true, true, true, true, false]);
		const warn = vi.spyOn(console, "warn")
			.mockReturnValue();
		for (const bad of ["1,2,3", "1,9,3,2", "0,0,2048,1", "a,b,c,d", "1,,2,3"]) {
			process.env["PAINT_AREA"] = bad;
			expect(paintArea())
				.toBeNull();
			paintArea();
		}
		expect(warn)
			.toHaveBeenCalledTimes(5);
	});

	it("refuses a player outside, lets them paint inside, and never binds an admin", async () => {
		process.env["PAINT_AREA"] = "600,700,600,700";
		const player = await signedIn();
		const admin = await signedIn({ role: "admin" });
		const body = { colors: [1], coords: [1, 1] };
		const outside = await player.agent.post("/s0/pixel/601/700")
			.send(body);
		expect([outside.status, outside.body.error])
			.toEqual([400, "Painting is only open inside the marked area."]);
		expect((await player.agent.post("/s0/pixel/600/700")
			.send(body)).status)
			.toBe(200);
		expect((await admin.agent.post("/s0/pixel/601/700")
			.send(body)).status)
			.toBe(200);
		expect((await (await agent()).get("/site/config")).body)
			.toEqual({ signupEmail: true, email: true, paintArea: { x0: 600, y0: 700, x1: 600, y1: 700 } });
	});
});

describe("EMAIL_ENABLED=false", () => {
	it("sends no mail, even with SMTP settings left behind", () => {
		vi.stubEnv("SMTP_HOST", "smtp.example.com");
		expect(smtpConfigured())
			.toBe(true);
		process.env["EMAIL_ENABLED"] = "false";
		expect(smtpConfigured())
			.toBe(false);
		vi.unstubAllEnvs();
	});

	const signup = async (name: string, email?: string) => (await agent()).post("/register")
		.send({ username: name, password: "password123", rulesAccepted: true, ageConfirmed: true, ...(email ? { email } : {}) });

	it("signs up without an address, stores none, and offers no link by email", async () => {
		expect((await signup("needs_mail")).status)
			.toBe(400);
		process.env["EMAIL_ENABLED"] = "false";
		const res = await signup("no_mail", "someone@example.com");
		expect(res.status)
			.toBe(200);
		expect(await prisma.user.findUniqueOrThrow({ where: { name: "no_mail" }, select: { email: true, emailHash: true } }))
			.toEqual({ email: null, emailHash: null });
		const a = await agent();
		expect((await a.get("/site/config")).body)
			.toEqual({ signupEmail: false, email: false, paintArea: null });
		expect((await a.get("/link/config")).body.methods.email)
			.toBe(false);
		const { agent: player } = await signedIn();
		expect((await player.post("/me/email")
			.send({ email: "later@example.com" })).status)
			.toBe(503);
	});
});

describe("the linked Discord account", () => {
	it("shows on the player's pixels until they hide it; staff and the player still see it", async () => {
		const painter = await signedIn();
		await prisma.user.update({ where: { id: painter.user.id }, data: { discord: "sam", discordUserId: "123456789012345678", pixelsPainted: 9 } });
		await paintPixels({ userId: painter.user.id, tileX: 610, tileY: 700, paintedAt: new Date(), pixels: [{ x: 1, y: 1 }] });
		const visitor = await agent();
		const staff = await signedIn({ role: "moderator" });
		const seen = async (a: typeof visitor) => {
			const { discord, discordUserId } = (await a.get("/s0/pixel/610/700?x=1&y=1")).body.paintedBy;
			return [discord, discordUserId];
		};
		const shown = ["sam", "123456789012345678"];
		const onBoard = async () => ((await visitor.get("/leaderboard/player/all-time")).body as { id: number; discord?: string }[])
			.find(row => row.id === painter.user.id);
		expect(await seen(visitor))
			.toEqual(shown);
		expect((await onBoard())?.discord)
			.toBe("sam");
		expect((await painter.agent.post("/me/social-settings")
			.send({ showDiscord: false })).body.social)
			.toEqual({ showOnline: true, allowFriendRequests: true, showDiscord: false });
		expect(await seen(visitor))
			.toEqual([null, null]);
		expect((await onBoard()))
			.not.toHaveProperty("discord");
		expect(await seen(staff.agent))
			.toEqual(shown);
		expect(await seen(painter.agent))
			.toEqual(shown);
	});
});

describe("GET /me", () => {
	it("is never kept by the browser: a restored tab would show an old charge count", async () => {
		const { agent: a } = await signedIn();
		expect((await a.get("/me")).headers["cache-control"])
			.toBe("private, no-store");
	});
});
