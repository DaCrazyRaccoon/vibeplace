import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["ANTIBOT_ENABLED"] = "1";
	process.env["TURNSTILE_SITE_KEY"] = "1x00000000000000000000AA";
	process.env["TURNSTILE_SECRET_KEY"] = "test-secret";
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { nextTile, paint } from "../paint/helpers.js";
import {
	closeFlagsOfBanned,
	forgetFlagCache,
	ipKey,
	purgePaintLog,
	raiseFlag,
	recordPaint,
	runBatchDetectors,
	SITEVERIFY_URL,
	turnstileTransport
} from "../../src/services/antibot.js";
import { encryptEmail, hashEmail } from "../../src/services/account-security.js";
import { UserRole } from "../../src/types/index.js";

/** Cloudflare stand-in: the token "pass" is valid, "down" means Cloudflare does not answer. */
const realFetch = turnstileTransport.fetch;
const siteverifyCalls: URLSearchParams[] = [];
beforeEach(() => {
	siteverifyCalls.length = 0;
	turnstileTransport.fetch = async (url: string, init: RequestInit) => {
		expect(url)
			.toBe(SITEVERIFY_URL);
		const body = init.body as URLSearchParams;
		siteverifyCalls.push(body);
		const token = body.get("response");
		if (token === "down") throw new Error("network down");
		const ok = token === "pass" && body.get("secret") === "test-secret";
		return Response.json({ success: ok, "error-codes": ok ? [] : ["invalid-input-response"] }, {
			status: 200,
			headers: { "content-type": "application/json" }
		});
	};
});
afterEach(() => {
	turnstileTransport.fetch = realFetch;
	delete process.env["ANTIBOT_PAINT_TICKET"];
});

let counter = 0;
const uniqueName = () => `ab${++counter}_${process.pid % 10_000}`;

/** Signs in through /login with a passing human check. */
async function signedIn(options: { ageHours?: number; role?: UserRole } = {}): Promise<{ agent: TestAgent; user: Awaited<ReturnType<typeof createUser>> }> {
	const user = await createUser({ ...(options.role ? { role: options.role } : {}), currentCharges: 1000, maxCharges: 1000 });
	await prisma.user.update({
		where: { id: user.id },
		data: {
			chargesCooldownMs: 1_000_000_000,
			createdAt: new Date(Date.now() - (options.ageHours ?? 48) * 3_600_000)
		}
	});
	const a = await agent();
	const res = await a.post("/login")
		.send({ username: user.name, password: user.password, turnstileToken: "pass" });
	expect(res.status)
		.toBe(200);
	return { agent: a, user };
}

describe("anti-bot layer (enabled)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	describe("GET /antibot/config and /antibot/ticket", () => {
		it("gives the public site key and the switches, never the secret", async () => {
			const res = await (await agent()).get("/antibot/config");
			expect(res.status)
				.toBe(200);
			expect(res.body)
				.toEqual({ turnstileSiteKey: "1x00000000000000000000AA", stepUp: true, paintTicket: false });
			expect(res.text).not.toContain("test-secret");
		});

		it("gives a ticket only to a signed-in session", async () => {
			expect((await (await agent()).get("/antibot/ticket")).status)
				.toBe(401);
			const { agent: a } = await signedIn();
			const res = await a.get("/antibot/ticket");
			expect(res.status)
				.toBe(200);
			expect(res.body.ticket)
				.toMatch(/^\d+\.\d+\.[\w-]+$/);
		});
	});

	describe("signup", () => {
		const body = (extra: Record<string, unknown> = {}) => ({
			username: uniqueName(),
			password: "preview1234",
			email: `${uniqueName()}@example.org`,
			rulesAccepted: true, ageConfirmed: true,
			...extra
		});

		it("refuses a signup without a passing human check", async () => {
			const a = await agent();
			const missing = await a.post("/register")
				.send(body());
			expect(missing.status)
				.toBe(400);
			expect(missing.body.code)
				.toBe("turnstile");
			const wrong = await a.post("/register")
				.send(body({ turnstileToken: "forged" }));
			expect(wrong.status)
				.toBe(400);
		});

		it("fails closed when Cloudflare does not answer", async () => {
			const res = await (await agent()).post("/register")
				.send(body({ turnstileToken: "down" }));
			expect(res.status)
				.toBe(503);
			expect(res.body.code)
				.toBe("turnstile");
		});

		it("makes the account, sets the device cookie and stores only hashed signals", async () => {
			const input = body({ turnstileToken: "pass" });
			const res = await (await agent()).post("/register")
				.set("cf-connecting-ip", "198.51.100.77")
				.send(input);
			expect(res.status)
				.toBe(200);
			const cookies = [res.headers["set-cookie"] ?? []].flat();
			expect(cookies.some(c => c.startsWith("j=")))
				.toBe(true);
			const device = cookies.find(c => c.startsWith("opd="));
			expect(device)
				.toMatch(/^opd=[\w-]{22}; HttpOnly; Path=\/; Max-Age=\d+; SameSite=Lax/);
			expect(siteverifyCalls.at(-1)
				?.get("remoteip"))
				.toBe("198.51.100.77");
			const user = await prisma.user.findUniqueOrThrow({ where: { name: input.username } });
			const signal = await prisma.accountSignal.findUniqueOrThrow({ where: { userId: user.id } });
			expect(signal.registrationIpKey)
				.toBe(ipKey("198.51.100.77"));
			expect(signal.registrationDeviceId)
				.toBe(device!.slice(4, 26));
			expect(signal.emailCanonHash)
				.toMatch(/^[\da-f]{64}$/);
		});

		it("refuses a Gmail dot or +tag variant of an inbox that has an account", async () => {
			const first = body({ email: "farm.owner@gmail.com", turnstileToken: "pass" });
			expect((await (await agent()).post("/register")
				.send(first)).status)
				.toBe(200);
			const variant = await (await agent()).post("/register")
				.send(body({ email: "farmowner+77@googlemail.com", turnstileToken: "pass" }));
			expect(variant.status)
				.toBe(409);
		});

		it("checks the variant against /me/email too", async () => {
			const { agent: a } = await signedIn();
			const res = await a.post("/me/email")
				.send({ email: "F.a.r.m.Owner@gmail.com" });
			expect(res.status)
				.toBe(409);
		});
	});

	describe("login", () => {
		it("refuses a login without the human check and lets it through when Cloudflare is down", async () => {
			const user = await createUser();
			const missing = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password });
			expect(missing.status)
				.toBe(400);
			expect(missing.body.code)
				.toBe("turnstile");
			const down = await (await agent()).post("/login")
				.send({ username: user.name, password: user.password, turnstileToken: "down" });
			expect(down.status)
				.toBe(200);
		});
	});

	describe("paint step-up and paint log", () => {
		it("logs each accepted paint with a hashed address, device and commit id", async () => {
			const { agent: a, user } = await signedIn();
			const tile = nextTile();
			const res = await paint(a, tile, [5, 5], [3, 4, 10, 2], { "x-paint-commit": "commit-1", "cf-connecting-ip": "203.0.113.50" });
			expect(res.status)
				.toBe(200);
			await expect.poll(() => prisma.paintEvent.count({ where: { userId: user.id } }))
				.toBe(1);
			const event = await prisma.paintEvent.findFirstOrThrow({ where: { userId: user.id } });
			expect(event)
				.toMatchObject({ tileX: tile.x, tileY: tile.y, pixels: 2, minX: 3, minY: 2, maxX: 10, maxY: 4, commitId: "commit-1", ipKey: ipKey("203.0.113.50") });
			expect(JSON.stringify(event, (_k, v) => typeof v === "bigint" ? Number(v) : v)).not.toContain("203.0.113");
		});

		it("asks a flagged account for the human check, and lets it paint after a pass", async () => {
			const { agent: a, user } = await signedIn();
			// The login check counts as a pass for the window; a later flag
			// does not undo it. A fresh session without the window is needed:
			const other = await createUser({ currentCharges: 1000, maxCharges: 1000 });
			await prisma.user.update({ where: { id: other.id }, data: { createdAt: new Date(Date.now() - 72 * 3_600_000), chargesCooldownMs: 1_000_000_000 } });
			await raiseFlag(prisma, other.id, "cadence", { test: true });
			// Signed in while Cloudflare was down: no pass recorded.
			const b = await agent();
			expect((await b.post("/login")
				.send({ username: other.name, password: other.password, turnstileToken: "down" })).status)
				.toBe(200);
			const blocked = await paint(b, nextTile(), [5], [1, 1]);
			expect(blocked.status)
				.toBe(428);
			expect(blocked.body)
				.toMatchObject({ code: "challenge", siteKey: "1x00000000000000000000AA" });
			expect((await b.post("/antibot/verify")
				.send({ token: "forged" })).status)
				.toBe(400);
			const verified = await b.post("/antibot/verify")
				.send({ token: "pass" });
			expect(verified.status)
				.toBe(200);
			expect(verified.body.verifiedUntil)
				.toBeGreaterThan(Date.now());
			expect((await paint(b, nextTile(), [5], [1, 1])).status)
				.toBe(200);
			// The first account (passed at login) paints without a new check.
			expect((await paint(a, nextTile(), [5], [1, 1])).status)
				.toBe(200);
			expect(user.id).not.toBe(other.id);
		});

		it("asks a brand-new account that has not passed a check", async () => {
			const fresh = await createUser({ currentCharges: 100, maxCharges: 100 });
			const a = await agent();
			expect((await a.post("/login")
				.send({ username: fresh.name, password: fresh.password, turnstileToken: "down" })).status)
				.toBe(200);
			const res = await paint(a, nextTile(), [5], [1, 1]);
			expect(res.status)
				.toBe(428);
		});

		it("never asks staff", async () => {
			const { agent: a, user } = await signedIn({ role: UserRole.Moderator, ageHours: 1 });
			await raiseFlag(prisma, user.id, "cadence", { test: true });
			forgetFlagCache(user.id);
			expect((await paint(a, nextTile(), [5], [1, 1])).status)
				.toBe(200);
		});

		it("needs a paint ticket when ANTIBOT_PAINT_TICKET is on", async () => {
			const { agent: a } = await signedIn();
			process.env["ANTIBOT_PAINT_TICKET"] = "1";
			const without = await paint(a, nextTile(), [5], [1, 1]);
			expect(without.status)
				.toBe(428);
			expect(without.body.code)
				.toBe("ticket");
			const { ticket } = (await a.get("/antibot/ticket")).body;
			expect((await paint(a, nextTile(), [5], [1, 1], { "x-paint-ticket": ticket })).status)
				.toBe(200);
			const { agent: b } = await signedIn();
			expect((await paint(b, nextTile(), [5], [1, 1], { "x-paint-ticket": ticket })).status)
				.toBe(428);
		});
	});

	describe("detectors write flags, never bans", () => {
		it("a fixed-cadence stream opens one cadence flag with hits", async () => {
			const user = await createUser();
			const start = Date.now();
			for (let i = 0; i < 40; i++) {
				await recordPaint(prisma, { userId: user.id, role: "user", ip: "198.51.100.1", deviceId: null, commitId: `s${i}`, tileX: 5, tileY: 5, coords: Array.from({ length: 40 }, (_, k) => k), pixels: 20 }, start + i * 1050);
			}
			const flags = await prisma.botFlag.findMany({ where: { userId: user.id } });
			expect(flags)
				.toHaveLength(1);
			expect(flags[0])
				.toMatchObject({ kind: "cadence", status: "open" });
			const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
			expect(after.banned)
				.toBe(false);
			expect(await prisma.bannedIP.count())
				.toBe(0);
		});

		it("the batch job finds a rotation ring and a registration farm, and skips staff", async () => {
			const ring = await Promise.all([createUser(), createUser(), createUser()]);
			const staff = await createUser({ role: UserRole.Admin });
			const key = ipKey("198.51.100.200");
			const base = Date.now() - 3_600_000;
			const order = [ring[0], ring[1], ring[2], staff, ring[0], ring[1], ring[2], ring[0]];
			await prisma.paintEvent.createMany({
				data: order.map((user, i) => ({ userId: user!.id, createdAt: new Date(base + i * 40_000), tileX: 900, tileY: 900, pixels: 30, minX: 0, minY: 0, maxX: 5, maxY: 5, ipKey: key }))
			});
			const farm = await Promise.all(Array.from({ length: 5 }, () => createUser()));
			await prisma.accountSignal.createMany({
				data: farm.map((user, i) => ({ userId: user.id, registrationIpKey: ipKey("192.0.2.5"), createdAt: new Date(base + i * 120_000) }))
			});
			const result = await runBatchDetectors(prisma);
			expect(result.rings)
				.toBeGreaterThanOrEqual(1);
			for (const user of ring) {
				expect(await prisma.botFlag.count({ where: { userId: user.id, kind: "ring", status: "open" } }))
					.toBe(1);
			}
			expect(await prisma.botFlag.count({ where: { userId: staff.id } }))
				.toBe(0);
			for (const user of farm) {
				expect(await prisma.botFlag.count({ where: { userId: user.id, kind: "farm" } }))
					.toBe(1);
			}
			const details = JSON.parse((await prisma.botFlag.findFirstOrThrow({ where: { userId: ring[0]!.id, kind: "ring" } })).details!);
			expect(details.partners)
				.toEqual(expect.arrayContaining([ring[1]!.id, ring[2]!.id]));
		});

		it("purges paint log rows older than the log window", async () => {
			const user = await createUser();
			await prisma.paintEvent.createMany({
				data: [40, 1].map(days => ({ userId: user.id, createdAt: new Date(Date.now() - days * 86_400_000), tileX: 1, tileY: 1, pixels: 1, minX: 0, minY: 0, maxX: 0, maxY: 0 }))
			});
			expect(await purgePaintLog(prisma))
				.toBeGreaterThanOrEqual(1);
			expect(await prisma.paintEvent.count({ where: { userId: user.id } }))
				.toBe(1);
		});
	});

	describe("staff review queue", () => {
		it("lists open flags for staff only and resolves them once", async () => {
			const suspect = await createUser({ currentCharges: 100, maxCharges: 100 });
			await prisma.user.update({ where: { id: suspect.id }, data: { createdAt: new Date(Date.now() - 72 * 3_600_000), chargesCooldownMs: 1_000_000_000 } });
			await raiseFlag(prisma, suspect.id, "probe", { probesToday: 7 });
			const { agent: player } = await signedIn();
			expect((await player.get("/moderator/bot-flags")).status)
				.toBe(403);

			const { agent: mod, user: moderator } = await signedIn({ role: UserRole.Moderator });
			const list = await mod.get("/moderator/bot-flags?status=open");
			expect(list.status)
				.toBe(200);
			const row = list.body.flags.find((f: { user: { id: number } }) => f.user.id === suspect.id);
			expect(row)
				.toMatchObject({ kind: "probe", status: "open", details: { probesToday: 7 }, location: null, user: { name: suspect.name, banned: false } });
			// Once the account has painted, the flag says where its newest pixel is.
			await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: 1024, y: 1024 } }, update: {}, create: { season: 0, x: 1024, y: 1024 } });
			await prisma.pixel.create({ data: { season: 0, tileX: 1024, tileY: 1024, x: 12, y: 34, colorId: 5, paintedBy: suspect.id } });
			const placed = (await mod.get("/moderator/bot-flags?status=open")).body.flags.find((f: { user: { id: number } }) => f.user.id === suspect.id);
			expect(placed.location)
				.toMatchObject({ tileX: 1024, tileY: 1024, x: 12, y: 34, latitude: expect.any(Number), longitude: expect.any(Number) });
			expect((await mod.get("/moderator/bot-flags/count")).body.open)
				.toBeGreaterThanOrEqual(1);
			expect((await mod.get("/moderator/bot-flags?status=weird")).status)
				.toBe(400);

			// The suspect is held at the human check until staff clear the flag.
			const b = await agent();
			await b.post("/login")
				.send({ username: suspect.name, password: suspect.password, turnstileToken: "down" });
			expect((await paint(b, nextTile(), [5], [1, 1])).status)
				.toBe(428);

			const resolved = await mod.post(`/moderator/bot-flags/${row.id}/resolve`)
				.send({ status: "cleared", note: "Fast human, checked the canvas" });
			expect(resolved.status)
				.toBe(200);
			expect((await mod.post(`/moderator/bot-flags/${row.id}/resolve`)
				.send({ status: "actioned" })).status)
				.toBe(409);
			expect((await mod.post("/moderator/bot-flags/999999/resolve")
				.send({ status: "cleared" })).status)
				.toBe(404);
			expect((await paint(b, nextTile(), [5], [1, 1])).status)
				.toBe(200);
			const log = await prisma.moderationLog.findFirst({ where: { action: "botflag-clear", targetUserId: suspect.id } });
			expect(log?.actorId)
				.toBe(moderator.id);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: suspect.id } })).banned)
				.toBe(false);
		});
	});

	describe("dismissing and timing out", () => {
		const later = (minutes: number) => Date.now() + minutes * 60_000;

		it("dismisses with a staff note, and the same finding stays closed for a day", async () => {
			const [a, b, c] = [await createUser(), await createUser(), await createUser()];
			await raiseFlag(prisma, a.id, "ring", { partners: [b.id], handoffs: 10 });
			const flag = await prisma.botFlag.findFirstOrThrow({ where: { userId: a.id } });
			const { agent: mod, user: moderator } = await signedIn({ role: UserRole.Moderator });
			expect((await mod.post(`/moderator/bot-flags/${flag.id}/resolve`)
				.send({ status: "cleared", record: true, note: "Siblings" })).status)
				.toBe(200);
			const notes = await prisma.userNote.findMany({ where: { reportedUserId: a.id } });
			expect(notes)
				.toHaveLength(1);
			expect(notes[0])
				.toMatchObject({ userId: moderator.id, content: `Triggered the anti-bot system together with ${b.name} (#${b.id}): account ring. Dismissed, not confirmed as a bot. Siblings` });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).timeoutUntil.getTime())
				.toBeLessThanOrEqual(Date.now());

			// The next detector pass sees the same day of paints.
			const open = () => prisma.botFlag.count({ where: { userId: a.id, status: "open" } });
			await raiseFlag(prisma, a.id, "ring", { partners: [b.id], handoffs: 11 }, later(10));
			expect(await open())
				.toBe(0);
			// Another kind of finding, a new linked account, or a day later: worth a new look.
			await raiseFlag(prisma, a.id, "cadence", { requests: 64 }, later(10));
			expect(await open())
				.toBe(1);
			await raiseFlag(prisma, a.id, "ring", { partners: [b.id, c.id], handoffs: 12 }, later(20));
			expect(await open())
				.toBe(2);
			await prisma.botFlag.deleteMany({ where: { userId: a.id, status: "open" } });
			await raiseFlag(prisma, a.id, "ring", { partners: [b.id], handoffs: 10 }, later(25 * 60));
			expect(await open())
				.toBe(1);
		});

		it("dismisses without a note unless asked", async () => {
			const user = await createUser();
			await raiseFlag(prisma, user.id, "probe", { probesToday: 7 });
			const flag = await prisma.botFlag.findFirstOrThrow({ where: { userId: user.id } });
			const { agent: mod } = await signedIn({ role: UserRole.Moderator });
			await mod.post(`/moderator/bot-flags/${flag.id}/resolve`)
				.send({ status: "cleared" });
			expect(await prisma.userNote.count({ where: { reportedUserId: user.id } }))
				.toBe(0);
		});

		it("times out for three days with a staff note and closes the account's other flags", async () => {
			const user = await createUser();
			await raiseFlag(prisma, user.id, "cadence", { requests: 64 });
			await raiseFlag(prisma, user.id, "probe", { probesToday: 7 });
			const flag = await prisma.botFlag.findFirstOrThrow({ where: { userId: user.id } });
			const { agent: mod, user: moderator } = await signedIn({ role: UserRole.Moderator });
			const resolved = await mod.post(`/moderator/bot-flags/${flag.id}/resolve`)
				.send({ status: "timeout" });
			expect(resolved.body)
				.toMatchObject({ success: true, banned: false });
			const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
			expect(after.banned)
				.toBe(false);
			expect(after.timeoutUntil.getTime())
				.toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
			expect((await prisma.botFlag.findMany({ where: { userId: user.id } })).map(row => row.status))
				.toEqual(["timeout", "timeout"]);
			expect((await prisma.userNote.findFirst({ where: { reportedUserId: user.id } }))?.content)
				.toBe("Triggered the anti-bot system: machine rhythm. Timed out for 3 days.");
			expect((await prisma.moderationLog.findFirst({ where: { action: "timeout", targetUserId: user.id } }))?.actorId)
				.toBe(moderator.id);
			expect((await mod.get("/moderator/bot-flags?status=timeout")).body.flags.some((row: { user: { id: number } }) => row.user.id === user.id))
				.toBe(true);
		});

		it("never times out staff", async () => {
			const { user: admin } = await signedIn({ role: UserRole.Admin });
			await raiseFlag(prisma, admin.id, "cadence", { requests: 64 });
			const flag = await prisma.botFlag.findFirstOrThrow({ where: { userId: admin.id } });
			const { agent: mod } = await signedIn({ role: UserRole.Moderator });
			expect((await mod.post(`/moderator/bot-flags/${flag.id}/resolve`)
				.send({ status: "timeout" })).status)
				.toBe(403);
			expect((await prisma.botFlag.findUniqueOrThrow({ where: { id: flag.id } })).status)
				.toBe("open");
		});
	});

	describe("confirming a bot", () => {
		it("bans the account, bins its pixels and closes its other flags", async () => {
			const bot = await createUser();
			const tile = nextTile();
			await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: tile.x, y: tile.y } }, update: {}, create: { season: 0, x: tile.x, y: tile.y } });
			await prisma.pixel.createMany({ data: [1, 2, 3].map(x => ({ season: 0, tileX: tile.x, tileY: tile.y, x, y: 1, colorId: 5, paintedBy: bot.id })) });
			await raiseFlag(prisma, bot.id, "cadence", { requests: 64 });
			await raiseFlag(prisma, bot.id, "probe", { probesToday: 7 });
			const flags = await prisma.botFlag.findMany({ where: { userId: bot.id }, orderBy: { id: "asc" } });
			const { agent: mod, user: moderator } = await signedIn({ role: UserRole.Moderator });

			const resolved = await mod.post(`/moderator/bot-flags/${flags[0]!.id}/resolve`)
				.send({ status: "actioned", note: "Fixed rhythm for hours" });
			expect(resolved.status)
				.toBe(200);
			expect(resolved.body)
				.toMatchObject({ success: true, banned: true });
			expect(await prisma.user.findUniqueOrThrow({ where: { id: bot.id } }))
				.toMatchObject({ banned: true, suspensionReason: "bot" });
			expect((await prisma.botFlag.findMany({ where: { userId: bot.id } })).map(flag => flag.status))
				.toEqual(["actioned", "actioned"]);
			expect((await prisma.moderationLog.findFirst({ where: { action: "ban", targetUserId: bot.id } }))?.actorId)
				.toBe(moderator.id);
			await vi.waitFor(async () => {
				expect(await prisma.pixel.count({ where: { paintedBy: bot.id } }))
					.toBe(0);
				expect(await prisma.deletedPixel.count({ where: { paintedBy: bot.id } }))
					.toBe(3);
			}, { timeout: 10_000 });
			// Its pixels are in the bin: the flag still says where it painted.
			const closed = (await mod.get("/moderator/bot-flags?status=actioned")).body.flags.find((f: { user: { id: number } }) => f.user.id === bot.id);
			expect(closed.location)
				.toMatchObject({ tileX: tile.x, tileY: tile.y, y: 1 });
			// A banned account is not flagged again, and a flag left open on one is closed.
			await raiseFlag(prisma, bot.id, "farm", { test: true }, Date.now() + 120_000);
			expect(await prisma.botFlag.count({ where: { userId: bot.id, status: "open" } }))
				.toBe(0);
			await prisma.botFlag.create({ data: { userId: bot.id, kind: "farm", details: "{}" } });
			expect(await closeFlagsOfBanned(prisma))
				.toBe(1);
			// The second flag was closed with the first: nothing is left to confirm.
			expect((await mod.post(`/moderator/bot-flags/${flags[1]!.id}/resolve`)
				.send({ status: "actioned" })).status)
				.toBe(409);
		});

		it("refuses staff targets and leaves their flag open", async () => {
			const { user: admin } = await signedIn({ role: UserRole.Admin });
			const { user: otherMod } = await signedIn({ role: UserRole.Moderator });
			await raiseFlag(prisma, admin.id, "cadence", { requests: 64 });
			await raiseFlag(prisma, otherMod.id, "cadence", { requests: 64 });
			const { agent: mod } = await signedIn({ role: UserRole.Moderator });
			for (const target of [admin, otherMod]) {
				const flag = await prisma.botFlag.findFirstOrThrow({ where: { userId: target.id } });
				expect((await mod.post(`/moderator/bot-flags/${flag.id}/resolve`)
					.send({ status: "actioned" })).status)
					.toBe(403);
				expect((await prisma.botFlag.findUniqueOrThrow({ where: { id: flag.id } })).status)
					.toBe("open");
				expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).banned)
					.toBe(false);
			}
		});

		it("the one-time script bans accounts confirmed earlier, once", async () => {
			const { banConfirmedBots } = await import("../../scripts/ban-confirmed-bots.js");
			const bot = await createUser();
			const tile = nextTile();
			await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: tile.x, y: tile.y } }, update: {}, create: { season: 0, x: tile.x, y: tile.y } });
			await prisma.pixel.createMany({ data: [1, 2].map(x => ({ season: 0, tileX: tile.x, tileY: tile.y, x, y: 1, colorId: 5, paintedBy: bot.id })) });
			const { user: moderator } = await signedIn({ role: UserRole.Moderator });
			await prisma.botFlag.create({ data: { userId: bot.id, kind: "cadence", status: "actioned", resolvedById: moderator.id, resolvedAt: new Date() } });
			await prisma.botFlag.create({ data: { userId: moderator.id, kind: "cadence", status: "actioned", resolvedById: moderator.id, resolvedAt: new Date() } });
			const lines: string[] = [];
			const quiet = { log: (line: string) => void lines.push(line) };

			const dry = await banConfirmedBots(prisma, { apply: false, ...quiet });
			expect(dry.banned)
				.toBe(0);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: bot.id } })).banned)
				.toBe(false);

			await banConfirmedBots(prisma, { apply: true, ...quiet });
			expect(await prisma.user.findUniqueOrThrow({ where: { id: bot.id } }))
				.toMatchObject({ banned: true, suspensionReason: "bot" });
			expect(await prisma.pixel.count({ where: { paintedBy: bot.id } }))
				.toBe(0);
			expect(await prisma.deletedPixel.count({ where: { paintedBy: bot.id } }))
				.toBe(2);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: moderator.id } })).banned)
				.toBe(false);
			expect((await prisma.moderationLog.findFirst({ where: { action: "ban", targetUserId: bot.id } }))?.actorId)
				.toBe(moderator.id);
		}, 90_000);
	});

	it("keeps an existing email address usable (hash lookups unchanged)", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { email: encryptEmail("keep@example.org"), emailHash: hashEmail("keep@example.org") } });
		const res = await (await agent()).post("/register")
			.send({ username: uniqueName(), password: "preview1234", email: "keep@example.org", rulesAccepted: true, ageConfirmed: true, turnstileToken: "pass" });
		expect(res.status)
			.toBe(409);
	});
});
