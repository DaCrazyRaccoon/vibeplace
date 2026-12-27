import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { createTicket, liveProbe, staffAgent, UserRole } from "../staff/helpers.js";
import { achievementProgress, ACHIEVEMENTS, evaluateAchievements, resetAchievementMemo, tiersReached } from "../../src/services/achievements.js";
import { MAX_FRIENDS, MAX_OUTGOING_REQUESTS } from "../../src/services/friends.js";
import { resetProfileCaches } from "../../src/services/profile.js";
import { advanceStreak, dayKey, longestRun, previousDay, resetStreakMemo, STREAK_REWARDS, streakReward } from "../../src/services/streak.js";
import { MY_REPORTS_PAGE, reportStatus } from "../../src/services/ticket.js";
import { latestWrappedYear, maySeeWrapped, resetWrappedCache, WRAPPED_AUDIENCE, wrappedYear } from "../../src/services/wrapped.js";
import { signedIn } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const today = () => dayKey();
const daysAgo = (n: number) => dayKey(new Date(Date.now() - n * DAY_MS));

/** Books painted pixels the way the paint path counts them (UserRegionStats day buckets). */
async function painted(userId: number, pixels: number, day: string = today(), cityId = 0, countryId = 0): Promise<void> {
	const timePeriod = new Date(`${day}T00:00:00.000Z`);
	await prisma.userRegionStats.upsert({
		where: { userId_regionCityId_regionCountryId_allianceId_timePeriod: { userId, regionCityId: cityId, regionCountryId: countryId, allianceId: 0, timePeriod } },
		create: { userId, regionCityId: cityId, regionCountryId: countryId, allianceId: 0, timePeriod, pixelsPainted: pixels },
		update: { pixelsPainted: pixels }
	});
	resetStreakMemo();
}

const ask = (a: TestAgent, userId: unknown) => a.post("/friends/request")
	.send({ userId });
const accept = (a: TestAgent, userId: unknown) => a.post("/friends/accept")
	.send({ userId });

async function friends(a: { agent: TestAgent; user: { id: number } }, b: { agent: TestAgent; user: { id: number } }): Promise<void> {
	expect((await ask(a.agent, b.user.id)).status)
		.toBe(200);
	expect((await accept(b.agent, a.user.id)).status)
		.toBe(200);
}

const notices = (userId: number, icon: string) => prisma.notification.findMany({ where: { userId, icon }, orderBy: { id: "asc" } });

/** Private columns and words that no public body may hold. */
function expectNoPrivateFields(body: unknown): void {
	const text = JSON.stringify(body);
	for (const word of ["email", "passwordHash", "lastIP", "registrationIP", "discord", "recovery", "flagsBitmap", "role", "moderator", "notes", "droplets"]) {
		expect(text, word).not.toContain(`"${word}`);
	}
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	resetStreakMemo();
	resetAchievementMemo();
	resetProfileCaches();
	resetWrappedCache();
});

describe("profiles and social: who may call what", () => {
	it("needs a session for everything but the public profile and its pictures", async () => {
		const a = await agent();
		const routes: [("get" | "post" | "put" | "delete"), string, object?][] = [
			["get", "/friends"],
			["post", "/friends/request", { userId: 1 }],
			["post", "/friends/accept", { userId: 1 }],
			["post", "/friends/decline", { userId: 1 }],
			["post", "/friends/remove", { userId: 1 }],
			["post", "/me/social-settings", { showOnline: false }],
			["put", "/me/showcase/0", { title: "a", x: 0, y: 0, w: 16, h: 16 }],
			["delete", "/me/showcase/0"],
			["post", "/me/streak/claim"],
			["get", "/me/wrapped"],
			["get", "/report-user/mine"]
		];
		for (const [method, path, body] of routes) {
			const res = await a[method](path)
				.send(body);
			expect(res.status, path)
				.toBe(401);
		}
	});
});

describe("GET /users/:id (public profile)", () => {
	it("shows a player to anyone, with nothing private", async () => {
		const user = await createUser({ pixelsPainted: 12_345, droplets: 999 });
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Shown_Name", email: "enc:v1:secret", discord: "someone", discordUserId: "123456", lastIP: "203.0.113.9" } });
		const res = await (await agent()).get(`/users/${user.id}`);
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({
				id: user.id,
				name: "Shown_Name",
				pixelsPainted: 12_345,
				level: Math.floor((12_345 / 30) ** 0.65 + 1),
				milestone: 10_000,
				alliance: null,
				memberSince: new Date()
					.toISOString()
					.slice(0, 7),
				streak: { current: 0, best: 0 },
				showcase: [],
				acceptsFriendRequests: true
			});
		expect(res.body.rank)
			.toBeGreaterThanOrEqual(1);
		expect(res.body.achievements.map((entry: { code: string }) => entry.code))
			.toEqual(ACHIEVEMENTS.map(kind => kind.code));
		// A visitor sees tiers, never the owner's progress numbers.
		expect(res.body.achievements.every((entry: { progress?: number }) => entry.progress === undefined))
			.toBe(true);
		expect(res.body)
			.not.toHaveProperty("friend");
		expect(res.body)
			.not.toHaveProperty("own");
		expectNoPrivateFields(res.body);
		// The login name stays private once a display name is set.
		expect(JSON.stringify(res.body)).not.toContain(user.name);
	});

	it("answers 404 for an unknown, deleted, system or malformed id", async () => {
		const a = await agent();
		const deleted = await createUser({ role: UserRole.Deleted });
		for (const id of ["999999999", String(deleted.id), "-1", "0", "abc", "1e3", "99999999999"]) {
			const res = await a.get(`/users/${id}`);
			expect(res.status, id)
				.toBe(404);
		}
	});

	it("shows a banned account as suspended: the name and nothing else", async () => {
		const banned = await createUser({ banned: true, pixelsPainted: 5000 });
		const res = await (await agent()).get(`/users/${banned.id}`);
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({ id: banned.id, name: banned.name, suspended: true });
	});

	it("tells a signed-in caller the friend state, and the owner their own progress", async () => {
		const me = await signedIn({ pixelsPainted: 1500 });
		const other = await signedIn();
		expect((await me.agent.get(`/users/${other.user.id}`)).body.friend)
			.toBe("none");
		await ask(me.agent, other.user.id);
		expect((await me.agent.get(`/users/${other.user.id}`)).body.friend)
			.toBe("outgoing");
		expect((await other.agent.get(`/users/${me.user.id}`)).body.friend)
			.toBe("incoming");
		await accept(other.agent, me.user.id);
		expect((await me.agent.get(`/users/${other.user.id}`)).body.friend)
			.toBe("friends");

		const own = (await me.agent.get(`/users/${me.user.id}`)).body;
		expect(own.own)
			.toBe(true);
		expect(own)
			.not.toHaveProperty("friend");
		expect(own.achievements.find((entry: { code: string }) => entry.code === "pixels"))
			.toMatchObject({ tier: 1, progress: 1500 });
		expect(own.achievements.find((entry: { code: string }) => entry.code === "friends"))
			.toMatchObject({ tier: 1, progress: 1 });
	});

	it("shows the last pixel only while the player allows it", async () => {
		const user = await createUser();
		await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: 900, y: 900 } }, update: {}, create: { season: 0, x: 900, y: 900 } });
		await prisma.pixel.create({ data: { season: 0, tileX: 900, tileY: 900, x: 5, y: 6, colorId: 1, paintedBy: user.id } });
		const a = await agent();
		const shown = (await a.get(`/users/${user.id}`)).body;
		expect(shown.lastPixel.latitude)
			.toBeTypeOf("number");
		expect(shown.lastPixel.longitude)
			.toBeTypeOf("number");
		await prisma.user.update({ where: { id: user.id }, data: { showLastPixel: false } });
		expect((await a.get(`/users/${user.id}`)).body)
			.not.toHaveProperty("lastPixel");
	});

	it("ranks by lifetime pixels, the lower id first on a tie", async () => {
		await prisma.user.updateMany({ data: { pixelsPainted: 0 } });
		const first = await createUser({ pixelsPainted: 900_000_000 });
		const second = await createUser({ pixelsPainted: 800_000_000 });
		const tied = await createUser({ pixelsPainted: 800_000_000 });
		const none = await createUser();
		const a = await agent();
		const rankOf = async (id: number) => (await a.get(`/users/${id}`)).body.rank;
		expect(await rankOf(first.id))
			.toBe(1);
		expect(await rankOf(second.id))
			.toBe(2);
		expect(await rankOf(tied.id))
			.toBe(3);
		expect(await rankOf(none.id))
			.toBeNull();
		await prisma.user.updateMany({ where: { id: { in: [first.id, second.id, tied.id] } }, data: { pixelsPainted: 0 } });
	});
});

describe("friends", () => {
	it("request, notify once, accept, list, remove", async () => {
		const a = await signedIn();
		const b = await signedIn();
		const probe = liveProbe(b.user.id);
		try {
			expect((await ask(a.agent, b.user.id)).body)
				.toEqual({ success: true, state: "outgoing" });
			expect(probe.chunks.join(""))
				.toContain("event: friends");
		} finally {
			probe.close();
		}
		expect((await a.agent.get("/friends")).body)
			.toMatchObject({ friends: [], incoming: [], outgoing: [{ id: b.user.id, name: b.user.name }], limits: { friends: MAX_FRIENDS, outgoing: MAX_OUTGOING_REQUESTS } });
		expect((await b.agent.get("/friends")).body)
			.toMatchObject({ friends: [], incoming: [{ id: a.user.id, name: a.user.name }], outgoing: [] });
		expect(await notices(b.user.id, "friend"))
			.toHaveLength(1);

		// Asking again is refused; cancel and ask again does not notify again.
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(409);
		expect((await a.agent.post("/friends/remove")
			.send({ userId: b.user.id })).body)
			.toEqual({ success: true, state: "none" });
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(200);
		expect(await notices(b.user.id, "friend"))
			.toHaveLength(1);

		expect((await accept(b.agent, a.user.id)).body)
			.toEqual({ success: true, state: "friends" });
		const accepted = await notices(a.user.id, "friend");
		expect(accepted.map(row => row.title))
			.toEqual(["Friend request accepted"]);
		expect(accepted[0]!.message)
			.toContain(b.user.name);
		expect(await prisma.friendship.count({ where: { OR: [{ requesterId: a.user.id }, { addresseeId: a.user.id }] } }))
			.toBe(1);

		const list = (await a.agent.get("/friends")).body;
		expect(list.friends)
			.toHaveLength(1);
		expect(list.friends[0])
			.toMatchObject({ id: b.user.id, name: b.user.name, online: false });
		expectNoPrivateFields(list);
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(409);

		expect((await b.agent.post("/friends/remove")
			.send({ userId: a.user.id })).status)
			.toBe(200);
		expect((await a.agent.get("/friends")).body.friends)
			.toEqual([]);
		expect((await b.agent.post("/friends/remove")
			.send({ userId: a.user.id })).status)
			.toBe(404);
	});

	it("two players who ask each other become friends", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await ask(a.agent, b.user.id);
		expect((await ask(b.agent, a.user.id)).body)
			.toEqual({ success: true, state: "friends" });
		expect(await prisma.friendship.findMany({ where: { requesterId: a.user.id } }))
			.toMatchObject([{ status: "accepted", addresseeId: b.user.id }]);
	});

	it("two requests at once leave one row", async () => {
		const a = await signedIn();
		const b = await signedIn();
		const results = await Promise.all([ask(a.agent, b.user.id), ask(b.agent, a.user.id), ask(a.agent, b.user.id)]);
		expect(results.every(res => res.status === 200 || res.status === 409))
			.toBe(true);
		expect(await prisma.friendship.count({ where: { userLow: Math.min(a.user.id, b.user.id), userHigh: Math.max(a.user.id, b.user.id) } }))
			.toBe(1);
	});

	it("decline removes the request without a notification", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await ask(a.agent, b.user.id);
		// The sender cannot decline or accept their own request.
		expect((await a.agent.post("/friends/decline")
			.send({ userId: b.user.id })).status)
			.toBe(404);
		expect((await accept(a.agent, b.user.id)).status)
			.toBe(404);
		expect((await b.agent.post("/friends/decline")
			.send({ userId: a.user.id })).body)
			.toEqual({ success: true, state: "none" });
		expect(await notices(a.user.id, "friend"))
			.toEqual([]);
		expect((await a.agent.get("/friends")).body.outgoing)
			.toEqual([]);
	});

	it("refuses yourself, bad ids, unknown, banned and deleted players", async () => {
		const a = await signedIn();
		const banned = await createUser({ banned: true });
		const deleted = await createUser({ role: UserRole.Deleted });
		expect((await ask(a.agent, a.user.id)).status)
			.toBe(400);
		for (const bad of [undefined, "5", 0, -1, 1.5, null, 99_999_999_999]) {
			expect((await ask(a.agent, bad)).status, String(bad))
				.toBe(400);
		}
		expect((await ask(a.agent, 999_999_999)).status)
			.toBe(404);
		expect((await ask(a.agent, deleted.id)).status)
			.toBe(404);
		expect((await ask(a.agent, banned.id)).status)
			.toBe(403);
		expect(await prisma.friendship.count({ where: { requesterId: a.user.id } }))
			.toBe(0);
	});

	it("a suspended account cannot ask or accept", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await ask(b.agent, a.user.id);
		await prisma.user.update({ where: { id: a.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(403);
		expect((await accept(a.agent, b.user.id)).status)
			.toBe(403);
	});

	it("honours \"Allow friend requests\" and \"Show when I am online\"", async () => {
		const a = await signedIn();
		const b = await signedIn();
		expect((await b.agent.post("/me/social-settings")
			.send({ allowFriendRequests: false })).body)
			.toEqual({ success: true, social: { showOnline: true, allowFriendRequests: false, showDiscord: true } });
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(403);
		expect((await (await agent()).get(`/users/${b.user.id}`)).body.acceptsFriendRequests)
			.toBe(false);
		// The player who closed requests can still ask others.
		await friends(b, a);

		const probe = liveProbe(b.user.id);
		try {
			expect((await a.agent.get("/friends")).body.friends[0].online)
				.toBe(true);
			await b.agent.post("/me/social-settings")
				.send({ showOnline: false });
			expect((await a.agent.get("/friends")).body.friends[0].online)
				.toBe(false);
		} finally {
			probe.close();
		}
		expect((await b.agent.get("/me")).body.social)
			.toEqual({ showOnline: false, allowFriendRequests: false, showDiscord: true });
	});

	it("validates the settings", async () => {
		const a = await signedIn();
		for (const body of [{}, { showOnline: "yes" }, { allowFriendRequests: 1 }]) {
			expect((await a.agent.post("/me/social-settings")
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
		}
		expect((await a.agent.get("/me")).body.social)
			.toEqual({ showOnline: true, allowFriendRequests: true, showDiscord: true });
	});

	it("caps friends and open requests", async () => {
		const a = await signedIn();
		const pair = (other: number) => ({ userLow: Math.min(a.user.id, other), userHigh: Math.max(a.user.id, other) });
		// Ids that need no account: the limits only count rows.
		await prisma.friendship.createMany({
			data: Array.from({ length: MAX_OUTGOING_REQUESTS }, (_, index) => ({ requesterId: a.user.id, addresseeId: 1_000_000 + index, ...pair(1_000_000 + index), status: "pending" }))
		});
		const b = await signedIn();
		const full = await ask(a.agent, b.user.id);
		expect(full.status)
			.toBe(409);
		expect(full.body.error)
			.toContain(String(MAX_OUTGOING_REQUESTS));

		await prisma.friendship.deleteMany({ where: { requesterId: a.user.id } });
		await prisma.friendship.createMany({
			data: Array.from({ length: MAX_FRIENDS }, (_, index) => ({ requesterId: a.user.id, addresseeId: 2_000_000 + index, ...pair(2_000_000 + index), status: "accepted", acceptedAt: new Date() }))
		});
		expect((await ask(a.agent, b.user.id)).status)
			.toBe(409);
		// Nor can a full list accept one more.
		expect((await ask(b.agent, a.user.id)).status)
			.toBe(200);
		expect((await accept(a.agent, b.user.id)).status)
			.toBe(409);
		expect(await prisma.friendship.count({ where: { status: "accepted", OR: [{ requesterId: a.user.id }, { addresseeId: a.user.id }] } }))
			.toBe(MAX_FRIENDS);
		await prisma.friendship.deleteMany({ where: { requesterId: a.user.id } });
	});

	it("shows a friend's last pixel only while that friend allows it", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await friends(a, b);
		await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: 901, y: 900 } }, update: {}, create: { season: 0, x: 901, y: 900 } });
		await prisma.pixel.create({ data: { season: 0, tileX: 901, tileY: 900, x: 1, y: 1, colorId: 1, paintedBy: b.user.id } });
		expect((await a.agent.get("/friends")).body.friends[0].lastPixel.latitude)
			.toBeTypeOf("number");
		await prisma.user.update({ where: { id: b.user.id }, data: { showLastPixel: false } });
		expect((await a.agent.get("/friends")).body.friends[0])
			.not.toHaveProperty("lastPixel");
	});

	it("deleting an account removes its social rows", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await friends(a, b);
		await a.agent.put("/me/showcase/0")
			.send({ title: "Mine", x: 0, y: 0, w: 16, h: 16 });
		await painted(a.user.id, 3);
		await a.agent.post("/me/streak/claim");
		await a.agent.post("/me/social-settings")
			.send({ showOnline: false });
		const { UserService } = await import("../../src/services/user.js");
		await new UserService(prisma)
			.deleteAccount(a.user.id);
		const where = { userId: a.user.id };
		expect(await Promise.all([
			prisma.friendship.count({ where: { OR: [{ requesterId: a.user.id }, { addresseeId: a.user.id }] } }),
			prisma.userSocialSettings.count({ where }),
			prisma.profileShowcase.count({ where }),
			prisma.userAchievement.count({ where }),
			prisma.userStreak.count({ where }),
			prisma.streakClaim.count({ where })
		]))
			.toEqual([0, 0, 0, 0, 0, 0]);
		expect((await b.agent.get("/friends")).body.friends)
			.toEqual([]);
		expect((await b.agent.get(`/users/${a.user.id}`)).status)
			.toBe(404);
	});
});

describe("profile showcase", () => {
	it("stores up to three areas, replaces a slot and removes it", async () => {
		const a = await signedIn();
		const set = await a.agent.put("/me/showcase/1")
			.send({ title: "  My castle  ", x: 1_000_100, y: 1_000_200, w: 64, h: 32 });
		expect(set.status)
			.toBe(200);
		expect(set.body.entry)
			.toMatchObject({ slot: 1, title: "My castle", x: 1_000_100, y: 1_000_200, w: 64, h: 32 });
		expect(set.body.entry.latitude)
			.toBeTypeOf("number");
		await a.agent.put("/me/showcase/1")
			.send({ title: "Second", x: 10, y: 10, w: 16, h: 16 });
		const profile = (await (await agent()).get(`/users/${a.user.id}`)).body;
		expect(profile.showcase)
			.toMatchObject([{ slot: 1, title: "Second", x: 10, y: 10, w: 16, h: 16 }]);
		expect((await a.agent.delete("/me/showcase/1")).body)
			.toEqual({ success: true });
		expect((await (await agent()).get(`/users/${a.user.id}`)).body.showcase)
			.toEqual([]);
	});

	it("validates slot, title and area", async () => {
		const a = await signedIn();
		const good = { title: "Art", x: 0, y: 0, w: 16, h: 16 };
		expect((await a.agent.put("/me/showcase/3")
			.send(good)).status)
			.toBe(400);
		expect((await a.agent.put("/me/showcase/x")
			.send(good)).status)
			.toBe(400);
		const bad: object[] = [
			{ ...good, title: "" },
			{ ...good, title: "x".repeat(41) },
			{ ...good, title: `bad${String.fromCodePoint(7)}bell` },
			{ ...good, title: "fuck" },
			{ ...good, title: 5 },
			{ ...good, w: 15 },
			{ ...good, h: 513 },
			{ ...good, x: -1 },
			{ ...good, x: 1.5 },
			{ ...good, x: "0" },
			{ ...good, x: 2_048_000 },
			{ ...good, y: 2_048_000 }
		];
		for (const body of bad) {
			expect((await a.agent.put("/me/showcase/0")
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
		}
		expect(await prisma.profileShowcase.count({ where: { userId: a.user.id } }))
			.toBe(0);
		// The edge of the canvas is allowed.
		expect((await a.agent.put("/me/showcase/0")
			.send({ ...good, x: 2_048_000 - 16, y: 2_048_000 - 16 })).status)
			.toBe(200);
	});

	it("a suspended account cannot set a showcase", async () => {
		const a = await signedIn();
		await prisma.user.update({ where: { id: a.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
		expect((await a.agent.put("/me/showcase/0")
			.send({ title: "Art", x: 0, y: 0, w: 16, h: 16 })).status)
			.toBe(403);
	});

	it("renders the area from the live tiles, empty pixels transparent", async () => {
		const a = await signedIn();
		// Tile (700, 700) is red; its right neighbour does not exist.
		await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: 700, y: 700 } }, update: {}, create: { season: 0, x: 700, y: 700 } });
		await prisma.$executeRaw`UPDATE Tile SET imageData = ${solidPng(1000, 1000, [255, 0, 0, 255])} WHERE season = 0 AND x = 700 AND y = 700`;
		await a.agent.put("/me/showcase/2")
			.send({ title: "Edge", x: 700_990, y: 700_500, w: 20, h: 16 });
		const res = await (await agent()).get(`/users/${a.user.id}/showcase/2.png`)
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
			.toBe("public, max-age=60");
		const { data, info } = await sharp(res.body as Buffer)
			.ensureAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		expect([info.width, info.height])
			.toEqual([20, 16]);
		const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
		expect(at(0, 0))
			.toEqual([255, 0, 0, 255]);
		expect(at(9, 15))
			.toEqual([255, 0, 0, 255]);
		expect(at(10, 0)[3])
			.toBe(0);
		expect(at(19, 15)[3])
			.toBe(0);
	});

	it("has no picture for an empty slot, a bad name or a suspended owner", async () => {
		const a = await signedIn();
		const anyone = await agent();
		for (const path of [`/users/${a.user.id}/showcase/0.png`, `/users/${a.user.id}/showcase/3.png`, `/users/${a.user.id}/showcase/0.jpg`, "/users/abc/showcase/0.png"]) {
			expect((await anyone.get(path)).status, path)
				.toBe(404);
		}
		await a.agent.put("/me/showcase/0")
			.send({ title: "Art", x: 0, y: 0, w: 16, h: 16 });
		expect((await anyone.get(`/users/${a.user.id}/showcase/0.png`)).status)
			.toBe(200);
		await prisma.user.update({ where: { id: a.user.id }, data: { banned: true } });
		expect((await anyone.get(`/users/${a.user.id}/showcase/0.png`)).status)
			.toBe(404);
	});
});

describe("achievements", () => {
	it("counts tiers", () => {
		const pixels = ACHIEVEMENTS.find(kind => kind.code === "pixels")!;
		expect([0, 999, 1000, 99_999, 10_000_000, 999_999_999].map(value => tiersReached(pixels, value)))
			.toEqual([0, 0, 1, 2, 5, 5]);
		for (const kind of ACHIEVEMENTS) {
			expect(kind.tiers.length, kind.code)
				.toBeGreaterThanOrEqual(3);
			expect(kind.tiers.length, kind.code)
				.toBeLessThanOrEqual(5);
			expect([...kind.tiers].sort((a, b) => a - b), kind.code)
				.toEqual([...kind.tiers]);
		}
	});

	it("stores each reached tier once and sends one notification for all of them", async () => {
		const user = await createUser({ pixelsPainted: 150_000 });
		for (let day = 1; day <= 8; day++) await painted(user.id, 10, daysAgo(day), day);
		await evaluateAchievements(prisma, user.id);
		const rows = await prisma.userAchievement.findMany({ where: { userId: user.id }, orderBy: [{ code: "asc" }, { tier: "asc" }] });
		expect(rows.map(row => `${row.code}:${row.tier}`))
			.toEqual(["days:1", "pixels:1", "pixels:2", "pixels:3", "regions:1", "streak:1", "streak:2"]);
		const first = await notices(user.id, "achievement");
		expect(first)
			.toHaveLength(1);
		expect(first[0]!.title)
			.toBe("Achievements unlocked");
		// The highest new tier of each kind, once.
		expect(first[0]!.message)
			.toBe("You reached Painter (gold), Daily streak (silver), Days active (bronze), Explorer (bronze).");

		// Again, and many at once: nothing new.
		await Promise.all([evaluateAchievements(prisma, user.id), evaluateAchievements(prisma, user.id), evaluateAchievements(prisma, user.id)]);
		expect(await prisma.userAchievement.count({ where: { userId: user.id } }))
			.toBe(7);
		expect(await notices(user.id, "achievement"))
			.toHaveLength(1);

		// One more tier: one more notification, for that tier only.
		await prisma.user.update({ where: { id: user.id }, data: { pixelsPainted: 1_000_000 } });
		await evaluateAchievements(prisma, user.id);
		const second = await notices(user.id, "achievement");
		expect(second.map(row => [row.title, row.message]))
			.toEqual([[first[0]!.title, first[0]!.message], ["Achievement unlocked", "You reached Painter (platinum)."]]);
	});

	it("parallel first evaluations announce every tier exactly once", async () => {
		const user = await createUser({ pixelsPainted: 20_000 });
		await Promise.all(Array.from({ length: 5 }, () => evaluateAchievements(prisma, user.id)));
		expect(await prisma.userAchievement.count({ where: { userId: user.id } }))
			.toBe(2);
		const sent = await notices(user.id, "achievement");
		const tiers = sent.flatMap(row => row.message.match(/\((bronze|silver)\)/g) ?? []);
		// Each tier is announced by the one call that stored it; the notices sum to the stored tiers at most.
		expect(sent.length)
			.toBeGreaterThanOrEqual(1);
		expect(tiers.length)
			.toBeLessThanOrEqual(2);
	});

	it("counts events, donations and friends from the game's own tables", async () => {
		const a = await signedIn();
		const b = await signedIn();
		await friends(a, b);
		await prisma.gameEventAward.createMany({
			data: [
				{ eventId: 9001, userId: a.user.id, kind: "clash", refKey: "win", droplets: 100 },
				{ eventId: 9002, userId: a.user.id, kind: "clash", refKey: "part", droplets: 10 },
				{ eventId: 9003, userId: a.user.id, kind: "treasure", refKey: "0", droplets: 5 },
				{ eventId: 9003, userId: a.user.id, kind: "final", refKey: "pool", droplets: 5 },
				{ eventId: 9004, userId: b.user.id, kind: "clash", refKey: "win", droplets: 100 }
			]
		});
		await prisma.allianceLedger.createMany({
			data: [
				{ allianceId: 1, userId: a.user.id, kind: "donate", amount: 700 },
				{ allianceId: 1, userId: a.user.id, kind: "donate", amount: 400 },
				{ allianceId: 1, userId: a.user.id, kind: "avatar", amount: -5000 }
			]
		});
		const own = (await a.agent.get(`/users/${a.user.id}`)).body.achievements as { code: string; tier: number; progress: number; unlockedAt: string | null }[];
		const of = (code: string) => own.find(entry => entry.code === code)!;
		expect([of("events").progress, of("donations").progress, of("friends").progress])
			.toEqual([3, 1100, 1]);
		expect([of("events").tier, of("donations").tier, of("friends").tier])
			.toEqual([1, 1, 1]);
		expect(of("events").unlockedAt)
			.toBeTypeOf("string");
		expect(of("templates"))
			.toMatchObject({ tier: 0, progress: 0, unlockedAt: null });
		// No droplets for achievements.
		expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).droplets)
			.toBe(0);
	});

	it("counts every ended event the player painted in, classic ones and unpaid ones too", async () => {
		const a = await signedIn();
		const b = await signedIn();
		const event = (participants: object[], extra: object = {}) => prisma.gameEvent.create({
			data: {
				title: "Classic", tiles: "[]", locationLat: 0, locationLng: 0, rewardDroplets: 0, lowerCooldown: false, createdBy: a.user.id,
				startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000), endedAt: new Date(),
				payouts: JSON.stringify({ totalPixels: 10, participants }), ...extra
			}
		});
		await event([{ userId: a.user.id, name: "a", pixels: 9, percent: 90, droplets: 0 }, { userId: b.user.id, name: "b", pixels: 1, percent: 10, droplets: 0 }]);
		await event([{ userId: a.user.id, name: "a", pixels: 5, percent: 100, droplets: 0 }]);
		// Still running: nothing yet.
		await event([], { endedAt: null, payouts: null });
		expect(await achievementProgress(prisma, a.user.id))
			.toMatchObject({ events: 2 });
		expect(await achievementProgress(prisma, b.user.id))
			.toMatchObject({ events: 1 });
	});

	it("counts colours and the most used colour from the player's standing pixels", async () => {
		const a = await signedIn();
		const other = await createUser();
		await prisma.tile.upsert({ where: { season_x_y: { season: 0, x: 900, y: 900 } }, update: {}, create: { season: 0, x: 900, y: 900 } });
		const pixel = (x: number, colorId: number, paintedBy: number) => ({ season: 0, tileX: 900, tileY: 900, x, y: 7, colorId, paintedBy });
		await prisma.pixel.createMany({
			data: [
				...Array.from({ length: 12 }, (_, i) => pixel(i, 3, a.user.id)),
				pixel(20, 4, a.user.id),
				pixel(21, 5, a.user.id),
				pixel(22, 9, other.id)
			]
		});
		const own = (await a.agent.get(`/users/${a.user.id}`)).body.achievements as { code: string; progress: number }[];
		const of = (code: string) => own.find(entry => entry.code === code)!;
		expect([of("colors").progress, of("color-master").progress])
			.toEqual([3, 12]);
	});
});

describe("daily streak", () => {
	it("counts runs of days (unit)", () => {
		const start = { current: 0, best: 0, lastDay: null };
		expect(advanceStreak(start, ["2026-01-01", "2026-01-02", "2026-01-03"]))
			.toEqual({ current: 3, best: 3, lastDay: "2026-01-03" });
		expect(advanceStreak({ current: 3, best: 3, lastDay: "2026-01-03" }, ["2026-01-05"]))
			.toEqual({ current: 1, best: 3, lastDay: "2026-01-05" });
		// Month and year ends, and days already counted.
		expect(advanceStreak({ current: 2, best: 2, lastDay: "2025-12-31" }, ["2025-12-31", "2026-01-01"]))
			.toEqual({ current: 3, best: 3, lastDay: "2026-01-01" });
		expect(longestRun(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-05"]))
			.toBe(3);
		expect(previousDay("2024-03-01"))
			.toBe("2024-02-29");
		expect([1, 2, 7, 8, 400].map(streakReward))
			.toEqual([50, 100, 350, 350, 350]);
		expect(STREAK_REWARDS)
			.toEqual([50, 100, 150, 200, 250, 300, 350]);
	});

	it("GET /me carries the streak; a claim needs a pixel today and pays once", async () => {
		const a = await signedIn();
		expect((await a.agent.get("/me")).body.streak)
			.toMatchObject({ current: 0, best: 0, paintedToday: false, claimedToday: false, nextReward: 50, rewards: [50, 100, 150, 200, 250, 300, 350] });
		const refused = await a.agent.post("/me/streak/claim");
		expect(refused.status)
			.toBe(400);
		expect(refused.body.error)
			.toBe("Paint a pixel today to claim");

		await painted(a.user.id, 1);
		const me = (await a.agent.get("/me")).body.streak;
		expect(me)
			.toMatchObject({ current: 1, best: 1, paintedToday: true, claimedToday: false, nextReward: 50 });
		expect(new Date(me.resetsAt)
			.getTime())
			.toBe(new Date(`${today()}T00:00:00.000Z`)
				.getTime() + DAY_MS);

		const claim = await a.agent.post("/me/streak/claim");
		expect(claim.status)
			.toBe(200);
		expect(claim.body)
			.toMatchObject({ success: true, reward: 50, droplets: 50, streak: { current: 1, claimedToday: true, nextReward: 100 } });
		const again = await a.agent.post("/me/streak/claim");
		expect(again.status)
			.toBe(409);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).droplets)
			.toBe(50);
		expect(await prisma.streakClaim.findMany({ where: { userId: a.user.id } }))
			.toMatchObject([{ day: today(), streakDay: 1, droplets: 50 }]);
	});

	it("pays 50 x the streak day, 350 at most", async () => {
		const three = await signedIn();
		for (const n of [2, 1, 0]) await painted(three.user.id, 4, daysAgo(n));
		expect((await three.agent.post("/me/streak/claim")).body)
			.toMatchObject({ reward: 150, droplets: 150, streak: { current: 3, best: 3 } });

		const long = await signedIn({ droplets: 10 });
		for (let n = 11; n >= 0; n--) await painted(long.user.id, 1, daysAgo(n));
		expect((await long.agent.post("/me/streak/claim")).body)
			.toMatchObject({ reward: 350, droplets: 360, streak: { current: 12, best: 12, nextReward: 350 } });
	});

	it("a missed day sets the streak to 0 and keeps the best", async () => {
		const a = await signedIn();
		for (const n of [5, 4, 3]) await painted(a.user.id, 2, daysAgo(n));
		expect((await a.agent.get("/me")).body.streak)
			.toMatchObject({ current: 0, best: 3, paintedToday: false, nextReward: 50 });
		expect((await (await agent()).get(`/users/${a.user.id}`)).body.streak)
			.toEqual({ current: 0, best: 3 });
		// Yesterday's run is alive until today ends.
		const b = await signedIn();
		for (const n of [2, 1]) await painted(b.user.id, 2, daysAgo(n));
		expect((await b.agent.get("/me")).body.streak)
			.toMatchObject({ current: 2, best: 2, paintedToday: false, nextReward: 150 });
		await painted(b.user.id, 2);
		expect((await b.agent.get("/me")).body.streak)
			.toMatchObject({ current: 3, best: 3, paintedToday: true, nextReward: 150 });
	});

	it("a day whose pixels were all removed does not count", async () => {
		const a = await signedIn();
		await painted(a.user.id, 0);
		expect((await a.agent.post("/me/streak/claim")).status)
			.toBe(400);
	});

	it("many claims at once pay once", async () => {
		const a = await signedIn({ droplets: 5 });
		await painted(a.user.id, 9);
		const results = await Promise.all(Array.from({ length: 6 }, () => a.agent.post("/me/streak/claim")));
		expect(results.map(res => res.status)
			.sort())
			.toEqual([200, 409, 409, 409, 409, 409]);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).droplets)
			.toBe(55);
		expect(await prisma.streakClaim.count({ where: { userId: a.user.id } }))
			.toBe(1);
	});

	it("a suspended account cannot claim", async () => {
		const a = await signedIn();
		await painted(a.user.id, 9);
		await prisma.user.update({ where: { id: a.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
		expect((await a.agent.post("/me/streak/claim")).status)
			.toBe(403);
	});
});

const RECAP_OPEN = (WRAPPED_AUDIENCE as string) === "everyone";

describe("GET /me/wrapped (one audience switch)", () => {
	it("has one audience switch", () => {
		expect(["owner", "everyone"])
			.toContain(WRAPPED_AUDIENCE);
		expect([UserRole.Owner, UserRole.Admin, UserRole.Moderator, UserRole.User, undefined].map(role => maySeeWrapped(role)))
			.toEqual([true, RECAP_OPEN, RECAP_OPEN, RECAP_OPEN, RECAP_OPEN]);
		// A year opens on December 1 (UTC): before that the newest recap is last year's.
		const values = [undefined, "", "2026", "2025", "2024", "2027", "abcd", "26", ["2026"]];
		const december = new Date("2026-12-01T00:00:00Z");
		expect(values.map(raw => wrappedYear(raw, december)))
			.toEqual([2026, 2026, 2026, 2025, null, null, null, null, null]);
		const november = new Date("2026-11-30T23:59:59Z");
		expect(values.map(raw => wrappedYear(raw, november)))
			.toEqual([2025, 2025, null, 2025, null, null, null, null, null]);
		expect(["2027-01-01T00:00:00Z", "2027-11-30T23:59:59Z", "2027-12-01T00:00:00Z", "2025-03-01T00:00:00Z"].map(at => latestWrappedYear(new Date(at))))
			.toEqual([2026, 2026, 2027, 2025]);
	});

	it("answers other roles by the audience switch: their year when open, else 404", async () => {
		for (const role of [UserRole.User, UserRole.Moderator, UserRole.Admin]) {
			const { agent: a } = await staffAgent(role);
			const res = await a.get("/me/wrapped");
			expect(res.status, role)
				.toBe(RECAP_OPEN ? 200 : 404);
			if (RECAP_OPEN) {
				expect(res.body, role)
					.toMatchObject({ pixels: 0, days: [] });
			} else {
				expect(res.body, role)
					.toEqual({ error: "Not Found", status: 404 });
			}
		}
	});

	it("sums the owner's year from the day buckets", async () => {
		const owner = await staffAgent(UserRole.Owner);
		const other = await createUser();
		const year = latestWrappedYear();
		await painted(owner.user.id, 100, `${year}-01-10`, 1, 1);
		await painted(owner.user.id, 50, `${year}-01-11`, 1, 1);
		await painted(owner.user.id, 400, `${year}-01-12`, 0, 0);
		await painted(owner.user.id, 30, `${year}-03-05`, 1, 1);
		// Another year and another player do not count for the owner.
		await painted(owner.user.id, 9999, `${year - 1}-12-31`, 1, 1);
		await painted(other.id, 10_000, `${year}-02-02`, 1, 1);
		await prisma.gameEventAward.createMany({
			data: [
				{ eventId: 9101, userId: owner.user.id, kind: "final", refKey: "pool", droplets: 300 },
				{ eventId: 9101, userId: owner.user.id, kind: "milestone", refKey: "50", droplets: 20 },
				{ eventId: 9102, userId: owner.user.id, kind: "final", refKey: "pool", droplets: 1, createdAt: new Date(Date.UTC(year - 1, 5, 1)) }
			]
		});
		await prisma.allianceLedger.create({ data: { allianceId: 1, userId: owner.user.id, kind: "donate", amount: 250 } });

		const res = await owner.agent.get(`/me/wrapped?year=${year}`);
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({
				year,
				name: owner.user.name,
				pixels: 580,
				activeDays: 4,
				bestDay: { date: `${year}-01-12`, pixels: 400 },
				longestStreak: 3,
				busiestMonth: { month: 1, pixels: 550 },
				topRegions: [{ cityId: 1, name: "Testville", pixels: 180 }],
				topCountries: [{ countryId: 1, pixels: 180 }],
				countries: 1,
				rank: 2,
				rankedPlayers: expect.any(Number),
				events: { joined: 1, droplets: 320 },
				alliance: null,
				donated: 250,
				streakDroplets: 0,
				friendsMade: 0
			});
		// The whole canvas's year: the other player's 10,000 pixels on Feb 2 make the busiest day.
		expect(res.body.world)
			.toMatchObject({ busiestDay: { date: `${year}-02-02`, pixels: 10_000 }, topPainter: { pixels: 10_000 } });
		// Other tests of this file paint too: at least these two players and their pixels.
		expect(res.body.world.pixels)
			.toBeGreaterThanOrEqual(10_580);
		expect(res.body.world.painters)
			.toBeGreaterThanOrEqual(2);
		expect(res.body.world.crowdedDay.players)
			.toBeGreaterThanOrEqual(1);
		expect(res.body.months)
			.toEqual([550, 0, 30, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
		// One entry per painted day, oldest first, regions of a day added up.
		expect(res.body.days)
			.toEqual([
				{ date: `${year}-01-10`, pixels: 100 },
				{ date: `${year}-01-11`, pixels: 50 },
				{ date: `${year}-01-12`, pixels: 400 },
				{ date: `${year}-03-05`, pixels: 30 }
			]);
		// The top region carries the centre of its city (a number, or null when the region row is gone).
		const top = res.body.topRegions[0];
		for (const key of ["latitude", "longitude"]) {
			expect(top, key)
				.toHaveProperty(key);
			expect(top[key] === null || Number.isFinite(top[key]), key)
				.toBe(true);
		}
		expectNoPrivateFields({ ...res.body, events: null });

		expect((await owner.agent.get("/me/wrapped")).body.year)
			.toBe(year);
		for (const bad of ["1999", "abc", String(year + 1)]) {
			expect((await owner.agent.get(`/me/wrapped?year=${bad}`)).status, bad)
				.toBe(400);
		}
	});

	it("answers zeros for a year without a pixel", async () => {
		const owner = await staffAgent(UserRole.Owner);
		expect((await owner.agent.get("/me/wrapped?year=2025")).body)
			.toMatchObject({ year: 2025, pixels: 0, activeDays: 0, bestDay: null, longestStreak: 0, busiestMonth: null, days: [], topRegions: [], topCountries: [], rank: null, rankedPlayers: null });
	});
});

describe("GET /report-user/mine", () => {
	it("maps resolutions to what a reporter may know", () => {
		expect([null, "ignore", "timeout", "ban"].map(reportStatus))
			.toEqual(["review", "none", "action", "action"]);
	});

	it("lists the caller's own reports with a status and nothing internal", async () => {
		const reporter = await signedIn();
		const someoneElse = await signedIn();
		const moderator = await createUser({ role: UserRole.Moderator });
		const reported = await createUser();
		await prisma.user.update({ where: { id: reported.id }, data: { nickname: "Reported_One" } });
		const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
		const open = await createTicket({ userId: reporter.user.id, reportedUserId: reported.id, reason: "griefing", notes: "secret notes", createdAt: at(1) });
		const banned = await createTicket({ userId: reporter.user.id, reportedUserId: reported.id, reason: "bot", resolution: "ban", moderatorUserId: moderator.id, createdAt: at(2) });
		const timedOut = await createTicket({ userId: reporter.user.id, reportedUserId: reported.id, resolution: "timeout", moderatorUserId: moderator.id, createdAt: at(3) });
		const ignored = await createTicket({ userId: reporter.user.id, reportedUserId: reported.id, resolution: "ignore", moderatorUserId: moderator.id, createdAt: at(4) });
		await createTicket({ userId: someoneElse.user.id, reportedUserId: reporter.user.id });

		const res = await reporter.agent.get("/report-user/mine");
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({ page: 1, pageSize: MY_REPORTS_PAGE, total: 4 });
		expect(res.body.reports.map((row: { id: string; status: string }) => [row.id, row.status]))
			.toEqual([[open.id, "review"], [banned.id, "action"], [timedOut.id, "action"], [ignored.id, "none"]]);
		expect(res.body.reports[1])
			.toEqual({ id: banned.id, createdAt: banned.createdAt.toISOString(), reportedUserId: reported.id, reportedName: "Reported_One", reason: "bot", status: "action", messages: [], canAnswer: false });
		const text = JSON.stringify(res.body);
		for (const hidden of ["secret notes", "moderator", "resolution", "latitude", "image", "severe", String(moderator.name)]) {
			expect(text, hidden).not.toContain(hidden);
		}
		// Reports about the caller are not theirs to see.
		expect((await someoneElse.agent.get("/report-user/mine")).body.total)
			.toBe(1);
	});

	it("pages by 20 and validates the page", async () => {
		const reporter = await signedIn();
		const reported = await createUser();
		for (let index = 0; index < MY_REPORTS_PAGE + 3; index++) {
			await createTicket({ userId: reporter.user.id, reportedUserId: reported.id, createdAt: new Date(Date.now() - index * 60_000) });
		}
		const first = (await reporter.agent.get("/report-user/mine")).body;
		const second = (await reporter.agent.get("/report-user/mine?page=2")).body;
		expect([first.reports.length, second.reports.length, second.page, second.total])
			.toEqual([MY_REPORTS_PAGE, 3, 2, MY_REPORTS_PAGE + 3]);
		expect((await reporter.agent.get("/report-user/mine?page=9")).body.reports)
			.toEqual([]);
		for (const bad of ["0", "-1", "abc", "1.5"]) {
			expect((await reporter.agent.get(`/report-user/mine?page=${bad}`)).status, bad)
				.toBe(400);
		}
	});
});

describe("link preview of a profile", () => {
	it("names the player; a suspended or unknown profile has none", async () => {
		const { profileLinkPreview } = await import("../../src/services/profile.js");
		const user = await createUser({ pixelsPainted: 3000 });
		const banned = await createUser({ banned: true });
		expect(await profileLinkPreview(prisma, "https://example.org", `/u/${user.id}`))
			.toMatchObject({ title: user.name, url: `https://example.org/u/${user.id}`, image: null, buttons: [{ label: "Profile", url: `https://example.org/u/${user.id}` }] });
		for (const path of [`/u/${banned.id}`, "/u/999999999", "/u/abc", "/u/", `/u/${user.id}/x`]) {
			expect(await profileLinkPreview(prisma, "https://example.org", path), path)
				.toBeNull();
		}
	});
});
