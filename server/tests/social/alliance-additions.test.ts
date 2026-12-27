import { createHash } from "node:crypto";
import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { createPainter, getUser, paint } from "../paint/helpers.js";
import { staffAgent, UserRole, waitForLog } from "../staff/helpers.js";
import {
	ALLIANCE_COSTS,
	ALLIANCE_IMAGE_MAX_BYTES,
	HQ_BONUS,
	hqWorldPixel,
	missionPeriod,
	purgeOldMissionClaims,
	resetHqPixelCache,
	resetPublicHqCache,
	resetTopLevelCache
} from "../../src/services/alliance-additions.js";
import { ALLIANCE_LEVELS, TOP_LEVEL } from "../../src/services/alliance-levels.js";
import { dayBucket } from "../../src/utils/day-bucket.js";
import { addMembers, allianceName, createAllianceVia, inviteFor, joinVia, signedIn } from "./helpers.js";

const FORBIDDEN = { error: "Forbidden", status: 403 };
const COSTS = { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 };
const BONUS = { radius: 500, pixelsPerDroplet: 20 };
const DAY_MS = 24 * 60 * 60 * 1000;

const sha256 = (bytes: Buffer) => createHash("sha256")
	.update(bytes)
	.digest("hex");
const dataUrl = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;

/** Puts droplets into a treasury without a gift (no ledger row). */
async function fund(allianceId: number, treasury: number): Promise<void> {
	await prisma.allianceExtra.upsert({ where: { allianceId }, create: { allianceId, treasury }, update: { treasury } });
}

const treasuryOf = async (allianceId: number) => (await prisma.allianceExtra.findUnique({ where: { allianceId } }))?.treasury ?? 0;

/** Makes the player a member for longer than the 24 hours a claim needs. */
async function seasoned(userId: number): Promise<void> {
	await prisma.user.update({ where: { id: userId }, data: { allianceJoinedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
}

/** Books painted pixels the way the paint path counts them (UserRegionStats, the counter of the leaderboards). */
async function painted(userId: number, allianceId: number, pixels: number, day: Date = dayBucket()): Promise<void> {
	await prisma.userRegionStats.upsert({
		where: { userId_regionCityId_regionCountryId_allianceId_timePeriod: { userId, regionCityId: 0, regionCountryId: 0, allianceId, timePeriod: day } },
		create: { userId, regionCityId: 0, regionCountryId: 0, allianceId, timePeriod: day, pixelsPainted: pixels },
		update: { pixelsPainted: pixels }
	});
}

/** A leader with a fresh alliance, and a plain member of it. */
async function allianceWithMember() {
	const leader = await signedIn();
	const allianceId = await createAllianceVia(leader.agent);
	const member = await signedIn();
	await joinVia(member.agent, await inviteFor(leader.agent));
	return { leader, member, allianceId };
}

const claim = (a: TestAgent, key: unknown) => a.post("/alliance/progress/claim")
	.send({ key });

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	resetPublicHqCache();
	resetHqPixelCache();
});

describe("alliance additions: who may do what", () => {
	const routes: [("get" | "post" | "put" | "delete"), string, object?][] = [
		["post", "/alliance/treasury/donate", { amount: 1 }],
		["get", "/alliance/treasury"],
		["get", "/alliance/progress"],
		["post", "/alliance/progress/claim", { key: "members-10" }],
		["put", "/alliance/avatar", { image: dataUrl(solidPng(4, 4, [255, 0, 0, 255])) }],
		["put", "/alliance/banner", { image: dataUrl(solidPng(4, 4, [255, 0, 0, 255])) }],
		["delete", "/alliance/avatar"],
		["delete", "/alliance/banner"],
		["post", "/alliance/hq/show"],
		["post", "/alliance/hq/hide"]
	];

	it("needs a session", async () => {
		const a = await agent();
		for (const [method, path, body] of routes) {
			const res = await a[method](path)
				.send(body);
			expect(res.status, path)
				.toBe(401);
		}
	});

	it("answers 403 to a player in no alliance", async () => {
		const { agent: a } = await signedIn({ droplets: 10 });
		for (const [method, path, body] of routes) {
			const res = await a[method](path)
				.send(body);
			expect(res.status, path)
				.toBe(403);
			expect(res.body, path)
				.toEqual(FORBIDDEN);
		}
		// An unknown key is refused the same way: nothing is told to an outsider.
		expect((await claim(a, "nope")).body)
			.toEqual(FORBIDDEN);
	});

	it("keeps avatar, banner and showing the headquarters for the leader", async () => {
		const { member, allianceId } = await allianceWithMember();
		await fund(allianceId, 100_000);
		for (const [method, path, body] of routes.slice(4)) {
			const res = await member.agent[method](path)
				.send(body);
			expect(res.status, path)
				.toBe(403);
			expect(res.body, path)
				.toEqual(FORBIDDEN);
		}
		expect(await treasuryOf(allianceId))
			.toBe(100_000);
	});
});

describe("GET /alliance", () => {
	it("carries the treasury, the pictures, the prices and the cashback rule", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.get("/alliance");
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({ treasury: 0, hqPublic: false, avatarHash: null, bannerHash: null, costs: COSTS, hqBonus: BONUS });
		expect(ALLIANCE_COSTS)
			.toEqual(COSTS);
		expect(HQ_BONUS)
			.toEqual(BONUS);
	});
});

describe("treasury", () => {
	it("refuses an amount that is not a whole number of at least 1 (400) and more than the player has (403)", async () => {
		const { agent: a, user } = await signedIn({ droplets: 100 });
		const allianceId = await createAllianceVia(a);
		for (const amount of [0, -5, 1.5, "10", null, undefined, Number.NaN]) {
			const res = await a.post("/alliance/treasury/donate")
				.send({ amount });
			expect(res.status, String(amount))
				.toBe(400);
			expect(res.body)
				.toEqual({ error: "The amount must be a whole number of at least 1", status: 400 });
		}
		const tooMuch = await a.post("/alliance/treasury/donate")
			.send({ amount: 101 });
		expect(tooMuch.status)
			.toBe(403);
		expect(tooMuch.body)
			.toEqual({ error: "Not enough droplets", status: 403 });
		expect((await getUser(user.id)).droplets)
			.toBe(100);
		expect(await treasuryOf(allianceId))
			.toBe(0);
		expect(await prisma.allianceLedger.count({ where: { allianceId } }))
			.toBe(0);
	});

	it("moves droplets from the member to the treasury and writes the ledger, newest first", async () => {
		const { leader, member } = await allianceWithMember();
		await prisma.user.update({ where: { id: leader.user.id }, data: { droplets: 300 } });
		await prisma.user.update({ where: { id: member.user.id }, data: { droplets: 50, nickname: "Giver" } });

		const first = await leader.agent.post("/alliance/treasury/donate")
			.send({ amount: 120 });
		expect(first.status)
			.toBe(200);
		expect(first.body)
			.toEqual({ success: true, treasury: 120, droplets: 180 });
		// All of it is allowed.
		const second = await member.agent.post("/alliance/treasury/donate")
			.send({ amount: 50 });
		expect(second.body)
			.toEqual({ success: true, treasury: 170, droplets: 0 });
		expect((await getUser(leader.user.id)).droplets)
			.toBe(180);
		expect((await getUser(member.user.id)).droplets)
			.toBe(0);

		const view = await member.agent.get("/alliance/treasury");
		expect(view.status)
			.toBe(200);
		expect(view.body.treasury)
			.toBe(170);
		expect(view.body.entries)
			.toHaveLength(2);
		expect(view.body.entries[0])
			.toMatchObject({ userId: member.user.id, name: "Giver", kind: "donate", amount: 50 });
		expect(view.body.entries[1])
			.toMatchObject({ userId: leader.user.id, name: leader.user.name, kind: "donate", amount: 120 });
		expect(Object.keys(view.body.entries[0])
			.toSorted())
			.toEqual(["amount", "createdAt", "id", "kind", "name", "userId"]);
		expect(new Date(view.body.entries[0].createdAt)
			.toISOString())
			.toBe(view.body.entries[0].createdAt);
		expect((await leader.agent.get("/alliance")).body.treasury)
			.toBe(170);
	});

	it("gives every droplet once when two gifts of one player run together", async () => {
		const { agent: a, user } = await signedIn({ droplets: 100 });
		const allianceId = await createAllianceVia(a);
		const results = await Promise.all([70, 70].map(amount => a.post("/alliance/treasury/donate")
			.send({ amount })));
		expect(results.map(res => res.status)
			.toSorted())
			.toEqual([200, 403]);
		expect((await getUser(user.id)).droplets)
			.toBe(30);
		expect(await treasuryOf(allianceId))
			.toBe(70);
	});

	it("shows 50 ledger rows at most", async () => {
		const { agent: a, user } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await prisma.allianceLedger.createMany({ data: Array.from({ length: 55 }, (_, i) => ({ allianceId, userId: user.id, kind: "donate", amount: i + 1 })) });
		const view = await a.get("/alliance/treasury");
		expect(view.body.entries)
			.toHaveLength(50);
		expect(view.body.entries[0].amount)
			.toBe(55);
		expect(view.body.entries[49].amount)
			.toBe(6);
	});
});

describe("goals and missions", () => {
	it("lists the nine goals and two missions with their numbers", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 150_000 } });
		await painted(leader.user.id, allianceId, 1900);
		await painted(member.user.id, allianceId, 400);
		// Earlier this week (or last week on a Monday), and long ago.
		await painted(member.user.id, allianceId, 1000, new Date(dayBucket()
			.getTime() - DAY_MS));
		await painted(member.user.id, allianceId, 5000, new Date(dayBucket()
			.getTime() - 30 * DAY_MS));

		const res = await member.agent.get("/alliance/progress");
		expect(res.status)
			.toBe(200);
		expect(res.body.achievements)
			.toEqual([
				{ key: "pixels-100k", kind: "pixels", goal: 100_000, progress: 100_000, reward: 1000, done: true, claimed: false },
				{ key: "pixels-1m", kind: "pixels", goal: 1_000_000, progress: 150_000, reward: 4000, done: false, claimed: false },
				{ key: "pixels-10m", kind: "pixels", goal: 10_000_000, progress: 150_000, reward: 20_000, done: false, claimed: false },
				{ key: "members-10", kind: "members", goal: 10, progress: 2, reward: 400, done: false, claimed: false },
				{ key: "members-25", kind: "members", goal: 25, progress: 2, reward: 1000, done: false, claimed: false },
				{ key: "members-50", kind: "members", goal: 50, progress: 2, reward: 2000, done: false, claimed: false },
				{ key: "active-5", kind: "active", goal: 5, progress: 2, reward: 400, done: false, claimed: false },
				{ key: "active-15", kind: "active", goal: 15, progress: 2, reward: 1200, done: false, claimed: false },
				{ key: "active-30", kind: "active", goal: 30, progress: 2, reward: 3000, done: false, claimed: false }
			]);
		const monday = dayBucket()
			.getUTCDay() === 1;
		const week = 2300 + (monday ? 0 : 1000);
		expect(res.body.missions)
			.toEqual([
				// 2300 painted today: the progress stops at the goal.
				{ key: "daily-2k", period: "daily", goal: 2000, progress: 2000, reward: 500, myPixels: 400, minPixels: 50, done: true, claimed: false, endsAt: missionPeriod("daily").end.toISOString() },
				{ key: "weekly-20k", period: "weekly", goal: 20_000, progress: week, reward: 3000, myPixels: 400 + (monday ? 0 : 1000), minPixels: 300, done: false, claimed: false, endsAt: missionPeriod("weekly").end.toISOString() }
			]);
	});

	it("puts the day at UTC midnight and the week at Monday 00:00 UTC", () => {
		// Wednesday.
		const now = new Date("2026-12-09T15:30:00.000Z");
		expect(missionPeriod("daily", now))
			.toEqual({ start: new Date("2026-12-09T00:00:00.000Z"), end: new Date("2026-12-10T00:00:00.000Z"), key: "2026-12-09" });
		expect(missionPeriod("weekly", now))
			.toEqual({ start: new Date("2026-12-07T00:00:00.000Z"), end: new Date("2026-12-14T00:00:00.000Z"), key: "2026-12-07" });
		// A Sunday belongs to the week of the Monday before; a Monday starts its own.
		expect(missionPeriod("weekly", new Date("2026-12-13T23:59:59.000Z")).key)
			.toBe("2026-12-07");
		expect(missionPeriod("weekly", new Date("2026-12-14T00:00:00.000Z")).key)
			.toBe("2026-12-14");
	});

	it("counts as active only current members who painted in the last 7 days", async () => {
		const { agent: a, user } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await addMembers(allianceId, 5);
		const others = await prisma.user.findMany({ where: { allianceId, id: { not: user.id } }, orderBy: { id: "asc" } });
		const today = dayBucket();
		await painted(user.id, allianceId, 3);
		await painted(others[0]!.id, allianceId, 1, new Date(today.getTime() - 7 * DAY_MS));
		// Two days of one member count once.
		await painted(others[0]!.id, allianceId, 1, new Date(today.getTime() - 2 * DAY_MS));
		await painted(others[1]!.id, allianceId, 1, new Date(today.getTime() - 8 * DAY_MS));
		// A row whose pixels moderation took away again.
		await painted(others[2]!.id, allianceId, 0);
		// A player who is no longer a member.
		const { user: gone } = await signedIn();
		await painted(gone.id, allianceId, 9);
		const active = async () => (await a.get("/alliance/progress")).body.achievements.find((entry: { key: string }) => entry.key === "active-5");
		expect(await active())
			.toMatchObject({ progress: 2, done: false });
		for (const other of others.slice(1, 4)) await painted(other.id, allianceId, 2);
		expect(await active())
			.toMatchObject({ progress: 5, done: true });
	});

	it("refuses an unknown key and a goal that is not reached (400)", async () => {
		const { agent: a, user } = await signedIn();
		await createAllianceVia(a);
		await seasoned(user.id);
		for (const key of ["nope", "", 7, null, undefined]) {
			const res = await claim(a, key);
			expect(res.status, String(key))
				.toBe(400);
			expect(res.body)
				.toEqual({ error: "Unknown goal", status: 400 });
		}
		for (const key of ["pixels-100k", "members-10", "active-5", "daily-2k", "weekly-20k"]) {
			const res = await claim(a, key);
			expect(res.status, key)
				.toBe(400);
			expect(res.body)
				.toEqual({ error: "Not completed yet", status: 400 });
		}
		expect(await prisma.allianceClaim.count({ where: { userId: user.id } }))
			.toBe(0);
	});

	it("pays a reached goal once: 200 with the reward, then 409", async () => {
		const { agent: a, user } = await signedIn({ droplets: 7 });
		const allianceId = await createAllianceVia(a);
		await seasoned(user.id);
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 1_000_000 } });

		const first = await claim(a, "pixels-100k");
		expect(first.status)
			.toBe(200);
		expect(first.body)
			.toEqual({ success: true, reward: 1000, droplets: 1007 });
		const again = await claim(a, "pixels-100k");
		expect(again.status)
			.toBe(409);
		expect(again.body)
			.toEqual({ error: "Already claimed", status: 409 });
		expect((await claim(a, "pixels-1m")).body)
			.toEqual({ success: true, reward: 4000, droplets: 5007 });
		expect((await getUser(user.id)).droplets)
			.toBe(5007);

		const listed = (await a.get("/alliance/progress")).body.achievements;
		expect(listed.filter((entry: { claimed: boolean }) => entry.claimed)
			.map((entry: { key: string }) => entry.key))
			.toEqual(["pixels-100k", "pixels-1m"]);
		expect(await prisma.allianceClaim.findMany({ where: { userId: user.id }, orderBy: { id: "asc" }, select: { claimKey: true, period: true, allianceId: true, droplets: true } }))
			.toEqual([
				{ claimKey: "pixels-100k", period: "", allianceId, droplets: 1000 },
				{ claimKey: "pixels-1m", period: "", allianceId, droplets: 4000 }
			]);
	});

	it("pays once when two claims of one goal run together", async () => {
		const { agent: a, user } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await seasoned(user.id);
		await addMembers(allianceId, 9);
		const results = await Promise.all([1, 2, 3].map(() => claim(a, "members-10")));
		expect(results.map(res => res.status)
			.toSorted())
			.toEqual([200, 409, 409]);
		expect((await getUser(user.id)).droplets)
			.toBe(400);
	});

	it("pays every member of the alliance their own reward", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await seasoned(leader.user.id);
		await seasoned(member.user.id);
		await addMembers(allianceId, 8);
		expect((await claim(leader.agent, "members-10")).status)
			.toBe(200);
		expect((await claim(member.agent, "members-10")).body)
			.toEqual({ success: true, reward: 400, droplets: 400 });
	});

	it("never pays the same goal to one player from a second alliance", async () => {
		const player = await signedIn();
		const first = await createAllianceVia(player.agent);
		await seasoned(player.user.id);
		await addMembers(first, 9);
		expect((await claim(player.agent, "members-10")).status)
			.toBe(200);
		expect((await player.agent.post("/alliance/leave")).status)
			.toBe(200);

		const other = await signedIn();
		const second = await createAllianceVia(other.agent);
		await addMembers(second, 9);
		await joinVia(player.agent, await inviteFor(other.agent));
		await seasoned(player.user.id);
		expect((await getUser(player.user.id)).allianceId)
			.toBe(second);

		const progress = (await player.agent.get("/alliance/progress")).body.achievements.find((entry: { key: string }) => entry.key === "members-10");
		expect(progress)
			.toMatchObject({ progress: 10, done: true, claimed: true });
		const again = await claim(player.agent, "members-10");
		expect(again.status)
			.toBe(409);
		expect(again.body)
			.toEqual({ error: "Already claimed", status: 409 });
		expect((await getUser(player.user.id)).droplets)
			.toBe(400);
		// The alliance's own leader has not been paid it yet.
		await seasoned(other.user.id);
		expect((await claim(other.agent, "members-10")).status)
			.toBe(200);
	});

	it("needs 24 hours of membership in the current alliance; a member without a join date is old enough", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await addMembers(allianceId, 8);
		const early = await claim(member.agent, "members-10");
		expect(early.status)
			.toBe(403);
		expect(early.body)
			.toEqual({ error: "Rewards can be claimed after 24 hours in the alliance", status: 403 });
		const joined = new Date(Date.now() - 23 * 60 * 60 * 1000);
		await prisma.user.update({ where: { id: member.user.id }, data: { allianceJoinedAt: joined } });
		expect((await claim(member.agent, "members-10")).status)
			.toBe(403);
		// The progress says when claims open, so the Claim button can wait for it.
		expect((await member.agent.get("/alliance/progress")).body.claimFrom)
			.toBe(new Date(joined.getTime() + 24 * 60 * 60 * 1000).toISOString());
		expect((await getUser(member.user.id)).droplets)
			.toBe(0);
		expect(await prisma.allianceClaim.count({ where: { userId: member.user.id } }))
			.toBe(0);
		await seasoned(member.user.id);
		expect((await member.agent.get("/alliance/progress")).body.claimFrom)
			.toBeNull();
		expect((await claim(member.agent, "members-10")).status)
			.toBe(200);
		// The founder too waits 24 hours; a row from before the join date existed does not.
		expect((await claim(leader.agent, "members-10")).status)
			.toBe(403);
		await prisma.user.update({ where: { id: leader.user.id }, data: { allianceJoinedAt: null } });
		expect((await claim(leader.agent, "members-10")).status)
			.toBe(200);
	});

	it("pays a mission to a member with a share of at least minPixels, once per period", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await seasoned(leader.user.id);
		await seasoned(member.user.id);
		await painted(leader.user.id, allianceId, 1960);
		await painted(member.user.id, allianceId, 49);

		const small = await claim(member.agent, "daily-2k");
		expect(small.status)
			.toBe(403);
		expect(small.body)
			.toEqual({ error: "Paint at least 50 pixels in this period to claim", status: 403 });
		await painted(member.user.id, allianceId, 50);
		expect((await claim(member.agent, "daily-2k")).body)
			.toEqual({ success: true, reward: 500, droplets: 500 });
		const again = await claim(member.agent, "daily-2k");
		expect(again.status)
			.toBe(409);
		expect((await claim(leader.agent, "daily-2k")).body)
			.toEqual({ success: true, reward: 500, droplets: 500 });
		expect((await member.agent.get("/alliance/progress")).body.missions[0])
			.toMatchObject({ key: "daily-2k", done: true, claimed: true, myPixels: 50 });

		// The claim of an earlier day does not block today's.
		const today = missionPeriod("daily").key;
		expect(await prisma.allianceClaim.findFirst({ where: { userId: member.user.id }, select: { claimKey: true, period: true, droplets: true } }))
			.toEqual({ claimKey: "daily-2k", period: today, droplets: 500 });
		await prisma.allianceClaim.updateMany({ where: { userId: member.user.id, claimKey: "daily-2k" }, data: { period: "2020-01-01" } });
		expect((await member.agent.get("/alliance/progress")).body.missions[0].claimed)
			.toBe(false);
		expect((await claim(member.agent, "daily-2k")).status)
			.toBe(200);
		expect((await getUser(member.user.id)).droplets)
			.toBe(1000);
	});

	it("counts for the missions only the pixels painted after joining", async () => {
		const { agent: leader } = await signedIn();
		await createAllianceVia(leader);
		const invite = await inviteFor(leader);
		const newcomer = await createPainter({ currentCharges: 100, maxCharges: 100 });
		await paint(newcomer.agent, { x: 1300, y: 700 }, [1, 1, 1], [0, 0, 1, 0, 2, 0]);
		await joinVia(newcomer.agent, invite);
		let mission = (await newcomer.agent.get("/alliance/progress")).body.missions[0];
		expect(mission)
			.toMatchObject({ key: "daily-2k", progress: 0, myPixels: 0 });
		await paint(newcomer.agent, { x: 1300, y: 700 }, [2, 2], [5, 0, 6, 0]);
		mission = (await newcomer.agent.get("/alliance/progress")).body.missions[0];
		expect(mission)
			.toMatchObject({ progress: 2, myPixels: 2 });
	});

	it("pays the weekly mission with its own share rule", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await seasoned(leader.user.id);
		await seasoned(member.user.id);
		await painted(leader.user.id, allianceId, 19_800);
		await painted(member.user.id, allianceId, 299);
		expect((await claim(member.agent, "weekly-20k")).body)
			.toEqual({ error: "Paint at least 300 pixels in this period to claim", status: 403 });
		expect((await claim(leader.agent, "weekly-20k")).body)
			.toEqual({ success: true, reward: 3000, droplets: 3000 });
		expect((await claim(leader.agent, "weekly-20k")).status)
			.toBe(409);
		expect(await prisma.allianceClaim.findFirst({ where: { userId: leader.user.id, claimKey: "weekly-20k" }, select: { period: true } }))
			.toEqual({ period: missionPeriod("weekly").key });
	});

	it("the clean-up drops old mission claims and keeps goal claims", async () => {
		const { user } = await signedIn();
		const old = new Date(Date.now() - 61 * DAY_MS);
		await prisma.allianceClaim.createMany({
			data: [
				{ userId: user.id, claimKey: "daily-2k", period: "2020-01-01", allianceId: 1, droplets: 50, createdAt: old },
				{ userId: user.id, claimKey: "daily-2k", period: missionPeriod("daily").key, allianceId: 1, droplets: 50 },
				{ userId: user.id, claimKey: "members-10", period: "", allianceId: 1, droplets: 100, createdAt: old }
			]
		});
		expect(await purgeOldMissionClaims(prisma))
			.toBeGreaterThanOrEqual(1);
		expect((await prisma.allianceClaim.findMany({ where: { userId: user.id }, orderBy: { id: "asc" }, select: { claimKey: true, period: true } })))
			.toEqual([{ claimKey: "daily-2k", period: missionPeriod("daily").key }, { claimKey: "members-10", period: "" }]);
	});
});

describe("avatar and banner", () => {
	const AVATAR = solidPng(256, 256, [10, 200, 30, 255]);
	const BANNER = solidPng(960, 320, [10, 20, 230, 255]);

	it("stores the picture as sent, pays from the treasury on every upload and serves it by hash to anyone", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await fund(allianceId, 21_000);

		const avatar = await leader.agent.put("/alliance/avatar")
			.send({ image: dataUrl(AVATAR) });
		expect(avatar.status)
			.toBe(200);
		expect(avatar.body)
			.toEqual({ success: true, hash: sha256(AVATAR), treasury: 16_000 });
		const banner = await leader.agent.put("/alliance/banner")
			.send({ image: dataUrl(BANNER) });
		expect(banner.body)
			.toEqual({ success: true, hash: sha256(BANNER), treasury: 6000 });
		expect((await leader.agent.get("/alliance")).body)
			.toMatchObject({ treasury: 6000, avatarHash: sha256(AVATAR), bannerHash: sha256(BANNER) });

		// Public: no session.
		const visitor = await agent();
		const served = await visitor.get(`/alliance/image/${sha256(AVATAR)}`)
			.buffer(true)
			.parse((res, done) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => done(null, Buffer.concat(chunks)));
			});
		expect(served.status)
			.toBe(200);
		expect(served.headers["content-type"])
			.toBe("image/png");
		expect(served.headers["cache-control"])
			.toBe("public, max-age=31536000, immutable");
		expect(served.headers["x-content-type-options"])
			.toBe("nosniff");
		expect(Buffer.compare(served.body as Buffer, AVATAR))
			.toBe(0);

		// A second upload replaces the first and is paid again.
		const next = solidPng(32, 32, [1, 2, 3, 255]);
		const replaced = await leader.agent.put("/alliance/avatar")
			.send({ image: dataUrl(next) });
		expect(replaced.body)
			.toEqual({ success: true, hash: sha256(next), treasury: 1000 });
		expect((await visitor.get(`/alliance/image/${sha256(AVATAR)}`)).status)
			.toBe(404);
		expect((await visitor.get(`/alliance/image/${sha256(next)}`)).status)
			.toBe(200);
		expect(await prisma.allianceImage.count({ where: { allianceId } }))
			.toBe(2);

		const ledger = (await leader.agent.get("/alliance/treasury")).body.entries;
		expect(ledger.map((entry: { kind: string; amount: number; userId: number }) => [entry.kind, entry.amount, entry.userId]))
			.toEqual([["avatar", -5000, leader.user.id], ["banner", -10_000, leader.user.id], ["avatar", -5000, leader.user.id]]);
	});

	it("accepts JPEG and WebP", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await fund(allianceId, 10_000);
		const raw = { create: { width: 64, height: 64, channels: 3 as const, background: { r: 200, g: 100, b: 0 } } };
		const jpeg = await sharp(raw)
			.jpeg()
			.toBuffer();
		const webp = await sharp(raw)
			.webp()
			.toBuffer();
		expect((await a.put("/alliance/avatar")
			.send({ image: dataUrl(jpeg, "image/jpeg") })).body)
			.toMatchObject({ success: true, hash: sha256(jpeg) });
		expect((await a.put("/alliance/avatar")
			.send({ image: dataUrl(webp, "image/webp") })).body)
			.toMatchObject({ success: true, hash: sha256(webp), treasury: 0 });
		const served = await (await agent()).get(`/alliance/image/${sha256(webp)}`);
		expect(served.headers["content-type"])
			.toBe("image/webp");
	});

	it("answers 403 with the price when the treasury is too low, and stores nothing", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await fund(allianceId, 4999);
		const avatar = await a.put("/alliance/avatar")
			.send({ image: dataUrl(AVATAR) });
		expect(avatar.status)
			.toBe(403);
		expect(avatar.body)
			.toEqual({ error: "The treasury needs 5000 droplets to set the avatar", status: 403 });
		await fund(allianceId, 9999);
		const banner = await a.put("/alliance/banner")
			.send({ image: dataUrl(BANNER) });
		expect(banner.body)
			.toEqual({ error: "The treasury needs 10000 droplets to set the banner", status: 403 });
		expect(await treasuryOf(allianceId))
			.toBe(9999);
		expect(await prisma.allianceImage.count({ where: { allianceId } }))
			.toBe(0);
		expect(await prisma.allianceLedger.count({ where: { allianceId } }))
			.toBe(0);
	});

	it("refuses a bad image with 400 and takes nothing from the treasury", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await fund(allianceId, 50_000);
		// Noise does not compress: above 300 KB inside the banner's size (and below the 1 MB of a JSON body).
		const noise = Buffer.alloc(480 * 320 * 4);
		for (let i = 0; i < noise.length; i++) noise[i] = (i * 2_654_435_761 + (i >> 3) * 40_503) % 251;
		const heavy = await sharp(noise, { raw: { width: 480, height: 320, channels: 4 } })
			.png({ compressionLevel: 0 })
			.toBuffer();
		expect(heavy.length)
			.toBeGreaterThan(ALLIANCE_IMAGE_MAX_BYTES);
		const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
		const cut = AVATAR.subarray(0, 60);
		const cases: [string, string, unknown, string][] = [
			["avatar", "no image", undefined, "Image is required (a PNG, JPEG, WebP or GIF data URL)"],
			["avatar", "not a data URL", "hello", "Image must be a base64 data URL of a PNG, JPEG, WebP or GIF picture"],
			["avatar", "a GIF", dataUrl(gif, "image/gif"), "Image must be a PNG, JPEG or WebP picture"],
			["avatar", "another type than named", dataUrl(AVATAR, "image/jpeg"), "Image content does not match its type"],
			["avatar", "a cut file", dataUrl(cut), "Image could not be read"],
			["avatar", "257 wide", dataUrl(solidPng(257, 256, [0, 0, 0, 255])), "Image dimensions too large (max 256x256)"],
			["avatar", "257 high", dataUrl(solidPng(256, 257, [0, 0, 0, 255])), "Image dimensions too large (max 256x256)"],
			["banner", "961 wide", dataUrl(solidPng(961, 320, [0, 0, 0, 255])), "Image dimensions too large (max 960x320)"],
			["banner", "321 high", dataUrl(solidPng(960, 321, [0, 0, 0, 255])), "Image dimensions too large (max 960x320)"],
			["banner", "over 300 KB", dataUrl(heavy), "Image too large (max 300 KB)"]
		];
		for (const [kind, label, image, error] of cases) {
			const res = await a.put(`/alliance/${kind}`)
				.send({ image });
			expect(res.status, label)
				.toBe(400);
			expect(res.body, label)
				.toEqual({ error, status: 400 });
		}
		expect(await treasuryOf(allianceId))
			.toBe(50_000);
		expect(await prisma.allianceImage.count({ where: { allianceId } }))
			.toBe(0);
	});

	it("lets the leader remove a picture for free, without a refund", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await fund(allianceId, 15_000);
		await leader.agent.put("/alliance/avatar")
			.send({ image: dataUrl(AVATAR) });
		await leader.agent.put("/alliance/banner")
			.send({ image: dataUrl(BANNER) });
		expect((await member.agent.delete("/alliance/avatar")).status)
			.toBe(403);
		const removed = await leader.agent.delete("/alliance/avatar");
		expect(removed.status)
			.toBe(200);
		expect(removed.body)
			.toEqual({ success: true });
		expect((await leader.agent.get("/alliance")).body)
			.toMatchObject({ treasury: 0, avatarHash: null, bannerHash: sha256(BANNER) });
		expect((await leader.agent.delete("/alliance/banner")).body)
			.toEqual({ success: true });
		// Nothing left: still a success.
		expect((await leader.agent.delete("/alliance/banner")).body)
			.toEqual({ success: true });
		expect(await prisma.allianceImage.count({ where: { allianceId } }))
			.toBe(0);
	});

	it("answers 404 for a hash nobody uses and for text that is no hash", async () => {
		const a = await agent();
		for (const hash of ["0".repeat(64), "abc", "Z".repeat(64)]) {
			const res = await a.get(`/alliance/image/${hash}`);
			expect(res.status, hash)
				.toBe(404);
			expect(res.body)
				.toEqual({ error: "Not Found", status: 404 });
		}
	});

	it("staff remove a picture with POST /admin/alliances/image-delete (logged, no refund)", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await fund(allianceId, 15_000);
		await leader.agent.put("/alliance/avatar")
			.send({ image: dataUrl(AVATAR) });
		await leader.agent.put("/alliance/banner")
			.send({ image: dataUrl(BANNER) });
		const { agent: admin, user: adminUser } = await staffAgent(UserRole.Admin);
		const { agent: mod } = await staffAgent(UserRole.Moderator);
		const del = (a: TestAgent, body: object) => a.post("/admin/alliances/image-delete")
			.send(body);

		expect((await del(await agent(), { allianceId, kind: "avatar" })).status)
			.toBe(401);
		expect((await del(leader.agent, { allianceId, kind: "avatar" })).status)
			.toBe(403);
		expect((await del(mod, { allianceId, kind: "avatar" })).status)
			.toBe(403);
		for (const body of [{}, { allianceId }, { allianceId, kind: "logo" }, { allianceId: "x", kind: "avatar" }, { allianceId: 0, kind: "banner" }]) {
			const res = await del(admin, body);
			expect(res.status)
				.toBe(400);
			expect(res.body)
				.toEqual({ error: "Bad Request", status: 400 });
		}
		expect((await del(admin, { allianceId: 9_999_999, kind: "avatar" })).body)
			.toEqual({ error: "Alliance not found", status: 404 });

		expect((await admin.get(`/admin/alliances/${allianceId}/full`)).body)
			.toMatchObject({ treasury: 0, hqPublic: false, avatarHash: sha256(AVATAR), bannerHash: sha256(BANNER) });
		const removed = await del(admin, { allianceId, kind: "avatar" });
		expect(removed.status)
			.toBe(200);
		expect(removed.body)
			.toEqual({ success: true });
		expect((await leader.agent.get("/alliance")).body)
			.toMatchObject({ treasury: 0, avatarHash: null, bannerHash: sha256(BANNER) });
		expect((await (await agent()).get(`/alliance/image/${sha256(AVATAR)}`)).status)
			.toBe(404);
		const log = await waitForLog("alliance-image-delete", { actorId: adminUser.id });
		expect(JSON.parse(log.details))
			.toMatchObject({ allianceId, kind: "avatar", hash: sha256(AVATAR) });
		// Gone already.
		expect((await del(admin, { allianceId, kind: "avatar" })).body)
			.toEqual({ error: "Image not found", status: 404 });
		expect((await del(admin, { allianceId: String(allianceId), kind: "banner" })).status)
			.toBe(200);
		expect(await prisma.allianceLedger.count({ where: { allianceId, amount: { gt: 0 } } }))
			.toBe(0);
	});
});

describe("headquarters", () => {
	const hq = (a: TestAgent, latitude: number, longitude: number) => a.post("/alliance/update-headquarters")
		.send({ latitude, longitude });

	it("the first headquarters is free; moving it is paid from the treasury", async () => {
		const { agent: a, user } = await signedIn();
		const allianceId = await createAllianceVia(a);
		const first = await hq(a, 10, 20);
		expect(first.status)
			.toBe(200);
		expect(first.body)
			.toEqual({ success: true, treasury: 0 });

		const poor = await hq(a, 11, 21);
		expect(poor.status)
			.toBe(403);
		expect(poor.body)
			.toEqual({ error: "The treasury needs 5000 droplets to move the headquarters", status: 403 });
		expect((await a.get("/alliance")).body.hq)
			.toEqual({ latitude: 10, longitude: 20 });

		await fund(allianceId, 5001);
		// The same place again costs nothing.
		expect((await hq(a, 10, 20)).body)
			.toEqual({ success: true, treasury: 5001 });
		const moved = await hq(a, 11, 21);
		expect(moved.body)
			.toEqual({ success: true, treasury: 1 });
		expect((await a.get("/alliance")).body)
			.toMatchObject({ hq: { latitude: 11, longitude: 21 }, treasury: 1 });
		expect((await hq(a, 12, 22)).status)
			.toBe(403);
		expect(await prisma.allianceLedger.findMany({ where: { allianceId }, select: { kind: true, amount: true, userId: true } }))
			.toEqual([{ kind: "hq-move", amount: -5000, userId: user.id }]);
	});

	it("POST /alliance/hq/show: 400 without a headquarters, 403 without the droplets, then paid once and 409", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await fund(allianceId, 25_000);
		const none = await a.post("/alliance/hq/show");
		expect(none.status)
			.toBe(400);
		expect(none.body)
			.toEqual({ error: "Set a headquarters first", status: 400 });

		await hq(a, 48.85, 2.35);
		await fund(allianceId, 9999);
		const poor = await a.post("/alliance/hq/show");
		expect(poor.status)
			.toBe(403);
		expect(poor.body)
			.toEqual({ error: "The treasury needs 10000 droplets to show the headquarters", status: 403 });
		expect((await a.get("/alliance")).body.hqPublic)
			.toBe(false);

		await fund(allianceId, 25_000);
		const shown = await a.post("/alliance/hq/show");
		expect(shown.status)
			.toBe(200);
		expect(shown.body)
			.toEqual({ success: true, treasury: 15_000 });
		expect((await a.get("/alliance")).body)
			.toMatchObject({ hqPublic: true, treasury: 15_000 });
		const again = await a.post("/alliance/hq/show");
		expect(again.status)
			.toBe(409);
		expect(again.body)
			.toEqual({ error: "The headquarters is already shown", status: 409 });
		expect(await treasuryOf(allianceId))
			.toBe(15_000);
		expect((await a.get("/alliance/treasury")).body.entries.map((entry: { kind: string; amount: number }) => [entry.kind, entry.amount]))
			.toEqual([["hq-show", -10_000]]);
	});

	it("POST /alliance/hq/hide takes it off the map, and showing it again is free", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		const listed = async () => ((await a.get("/alliances/hq")).body as { id: number }[]).some(entry => entry.id === allianceId);
		await hq(a, 40, 3);
		await fund(allianceId, 10_000);
		expect((await a.get("/alliance")).body)
			.toMatchObject({ hqPublic: false, hqPaid: false });
		expect((await a.post("/alliance/hq/show")).status)
			.toBe(200);
		expect(await listed())
			.toBe(true);
		expect((await a.post("/alliance/hq/hide")).body)
			.toEqual({ success: true });
		expect(await listed())
			.toBe(false);
		expect((await a.get("/alliance")).body)
			.toMatchObject({ hqPublic: false, hqPaid: true, treasury: 0 });
		expect((await a.post("/alliance/hq/show")).body)
			.toEqual({ success: true, treasury: 0 });
		expect(await listed())
			.toBe(true);

		const member = await signedIn();
		await prisma.user.update({ where: { id: member.user.id }, data: { allianceId, allianceRole: "member" } });
		expect((await member.agent.post("/alliance/hq/hide")).status)
			.toBe(403);
	});

	it("GET /alliances/hq lists the shown headquarters to anyone", async () => {
		const visitor = await agent();
		const idsOf = async () => ((await visitor.get("/alliances/hq")).body as { id: number }[]).map(entry => entry.id);

		const name = allianceName();
		const shown = await signedIn();
		const shownId = await createAllianceVia(shown.agent, name);
		const hidden = await signedIn();
		const hiddenId = await createAllianceVia(hidden.agent);
		await hq(shown.agent, 45.5, -73.5);
		await hq(hidden.agent, 1, 1);
		await fund(shownId, 30_000);
		expect(await idsOf())
			.not.toContain(shownId);

		expect((await shown.agent.post("/alliance/hq/show")).status)
			.toBe(200);
		const res = await visitor.get("/alliances/hq");
		expect(res.status)
			.toBe(200);
		expect(res.headers["cache-control"])
			.toBe("public, max-age=60");
		expect((res.body as { id: number }[]).find(entry => entry.id === shownId))
			.toEqual({ id: shownId, name, latitude: 45.5, longitude: -73.5, avatarHash: null });
		expect(await idsOf())
			.not.toContain(hiddenId);

		// The avatar and a paid move show up; the place stays public.
		const avatar = solidPng(8, 8, [9, 9, 9, 255]);
		await shown.agent.put("/alliance/avatar")
			.send({ image: dataUrl(avatar) });
		await hq(shown.agent, 46, -74);
		expect(((await visitor.get("/alliances/hq")).body as { id: number }[]).find(entry => entry.id === shownId))
			.toEqual({ id: shownId, name, latitude: 46, longitude: -74, avatarHash: sha256(avatar) });

		// An alliance that is gone is off the list.
		expect((await shown.agent.post("/alliance/leave")).status)
			.toBe(200);
		expect(await idsOf())
			.not.toContain(shownId);
	});
});

describe("headquarters cashback", () => {
	// Latitude 0, longitude 0 is the corner of four tiles: world pixel (1024000, 1024000).
	const HQ = hqWorldPixel(0, 0);
	const TILE = { x: 1024, y: 1024 };

	/** `count` pixels of a row of tile 1024/1024, from x = `from`. */
	function row(count: number, y: number, from = 0, colorId = 1) {
		const colors: number[] = [];
		const coords: number[] = [];
		for (let i = 0; i < count; i++) {
			colors.push(colorId);
			coords.push(from + i, y);
		}
		return { colors, coords };
	}

	/** An alliance with its headquarters at (0, 0) and a member who can paint 1000 pixels without a level reward. */
	async function memberNearHq(withHq = true) {
		const place = withHq ? { latitude: 0, longitude: 0 } : null;
		const alliance = await prisma.alliance.create({ data: { name: allianceName(), description: "", hqLatitude: place?.latitude ?? null, hqLongitude: place?.longitude ?? null } });
		const painter = await createPainter({ currentCharges: 1000, maxCharges: 1000, droplets: 0, pixelsPainted: 1_000_000, level: 900, allianceId: alliance.id, allianceJoinedAt: new Date() });
		return { alliance, ...painter };
	}

	const waiting = async (userId: number) => (await prisma.allianceCashback.findUnique({ where: { userId } }))?.pixels ?? null;

	it("maps a place to its world pixel", () => {
		expect(HQ)
			.toEqual({ x: 1_024_000, y: 1_024_000 });
		// Just west and north of (0, 0): the last pixel of the tiles before.
		expect(hqWorldPixel(0.000_01, -0.000_01))
			.toEqual({ x: 1_023_999, y: 1_023_999 });
		expect(hqWorldPixel(90, -180))
			.toEqual({ x: 0, y: 0 });
		expect(hqWorldPixel(-90, 180).y)
			.toBe(2_047_999);
	});

	it("19 pixels pay nothing, the 20th pays 1 droplet, and the remainder is kept", async () => {
		const { agent: a, user } = await memberNearHq();
		const first = row(19, 0);
		expect((await paint(a, TILE, first.colors, first.coords)).body)
			.toEqual({ painted: 19 });
		// 1 droplet per pixel as always, nothing more.
		expect((await getUser(user.id)).droplets)
			.toBe(19);
		expect(await waiting(user.id))
			.toBe(19);

		expect((await paint(a, TILE, [1], [0, 1])).body)
			.toEqual({ painted: 1 });
		expect((await getUser(user.id)).droplets)
			.toBe(20 + 1);
		expect(await waiting(user.id))
			.toBe(0);

		// 47 more: 2 droplets, 7 wait.
		const more = row(47, 2);
		await paint(a, TILE, more.colors, more.coords);
		expect((await getUser(user.id)).droplets)
			.toBe(67 + 3);
		expect(await waiting(user.id))
			.toBe(7);
		// 13 more reach the next droplet.
		const rest = row(13, 3);
		await paint(a, TILE, rest.colors, rest.coords);
		expect((await getUser(user.id)).droplets)
			.toBe(80 + 4);
		expect(await waiting(user.id))
			.toBe(0);
	});

	it("pays a top-level alliance double: 20 pixels give 2 droplets", async () => {
		const { agent: a, user, alliance } = await memberNearHq();
		await prisma.alliance.update({ where: { id: alliance.id }, data: { pixelsPainted: ALLIANCE_LEVELS[TOP_LEVEL - 1]! } });
		resetTopLevelCache();
		const twenty = row(20, 0);
		await paint(a, TILE, twenty.colors, twenty.coords);
		expect((await getUser(user.id)).droplets)
			.toBe(20 + 2);
		expect(await waiting(user.id))
			.toBe(0);
		const top = await a.get("/alliance-levels/top");
		expect(top.body.alliances)
			.toContainEqual({ id: alliance.id, name: alliance.name });
		await prisma.alliance.update({ where: { id: alliance.id }, data: { pixelsPainted: 0 } });
		resetTopLevelCache();
	});

	it("counts the square of 500 pixels around the headquarters, across tiles, and nothing outside", async () => {
		const { agent: a, user } = await memberNearHq();
		// x 481..520 of the row y = 500: 481 to 500 are inside (20), 501 to 520 outside.
		const edge = row(40, 500, 481);
		expect((await paint(a, TILE, edge.colors, edge.coords)).body)
			.toEqual({ painted: 40 });
		expect((await getUser(user.id)).droplets)
			.toBe(40 + 1);
		expect(await waiting(user.id))
			.toBe(0);

		// One row too far down: nothing.
		const below = row(40, 501, 0);
		await paint(a, TILE, below.colors, below.coords);
		expect((await getUser(user.id)).droplets)
			.toBe(80 + 1);
		expect(await waiting(user.id))
			.toBe(0);

		// The tile to the north-west: its pixel (500, 500) is exactly 500 away, (499, 500) is 501 away.
		await paint(a, { x: 1023, y: 1023 }, [1, 1], [500, 500, 499, 500]);
		expect(await waiting(user.id))
			.toBe(1);

		// Far away.
		const far = row(30, 0);
		await paint(a, { x: 500, y: 500 }, far.colors, far.coords);
		expect(await waiting(user.id))
			.toBe(1);
		expect((await getUser(user.id)).droplets)
			.toBe(80 + 2 + 30 + 1);
	});

	it("does not count the eraser (colour 0)", async () => {
		const { agent: a, user } = await memberNearHq();
		const colours = row(10, 10);
		await paint(a, TILE, colours.colors, colours.coords);
		expect(await waiting(user.id))
			.toBe(10);
		const erased = row(15, 10, 0, 0);
		expect((await paint(a, TILE, erased.colors, erased.coords)).body)
			.toEqual({ painted: 15 });
		expect(await waiting(user.id))
			.toBe(10);
		// Mixed: only the colours count.
		await paint(a, TILE, [0, 1, 0, 1], [0, 11, 1, 11, 2, 11, 3, 11]);
		expect(await waiting(user.id))
			.toBe(12);
		expect((await getUser(user.id)).droplets)
			.toBe(10 + 15 + 4);
	});

	it("pays nothing to a player outside the alliance or to an alliance without a headquarters", async () => {
		await memberNearHq();
		const outsider = await createPainter({ currentCharges: 100, maxCharges: 100, pixelsPainted: 1_000_000, level: 900 });
		const pixels = row(40, 20);
		await paint(outsider.agent, TILE, pixels.colors, pixels.coords);
		expect((await getUser(outsider.user.id)).droplets)
			.toBe(40);
		expect(await waiting(outsider.user.id))
			.toBeNull();

		const homeless = await memberNearHq(false);
		const other = row(40, 21);
		await paint(homeless.agent, TILE, other.colors, other.coords);
		expect((await getUser(homeless.user.id)).droplets)
			.toBe(40);
		expect(await waiting(homeless.user.id))
			.toBeNull();
	});

	it("follows a moved headquarters", async () => {
		const leader = await createPainter({ currentCharges: 100, maxCharges: 100, pixelsPainted: 1_000_000, level: 900 });
		const allianceId = await createAllianceVia(leader.agent);
		await fund(allianceId, 5000);
		await leader.agent.post("/alliance/update-headquarters")
			.send({ latitude: 0, longitude: 0 });
		await paint(leader.agent, TILE, [1, 1, 1], [0, 30, 1, 30, 2, 30]);
		expect(await waiting(leader.user.id))
			.toBe(3);
		await leader.agent.post("/alliance/update-headquarters")
			.send({ latitude: 60, longitude: 100 });
		await paint(leader.agent, TILE, [1, 1], [0, 31, 1, 31]);
		expect(await waiting(leader.user.id))
			.toBe(3);
		const there = hqWorldPixel(60, 100);
		await paint(leader.agent, { x: Math.floor(there.x / 1000), y: Math.floor(there.y / 1000) }, [1, 1], [there.x % 1000, there.y % 1000, (there.x % 1000 + 1) % 1000, there.y % 1000]);
		expect(await waiting(leader.user.id))
			.toBeGreaterThanOrEqual(4);
	});

	it("leaving drops the waiting pixels; the last member out removes treasury, ledger and pictures but not the claims", async () => {
		const leader = await createPainter({ currentCharges: 100, maxCharges: 100, droplets: 500, pixelsPainted: 1_000_000, level: 900 });
		const allianceId = await createAllianceVia(leader.agent);
		const member = await createPainter({ currentCharges: 100, maxCharges: 100, pixelsPainted: 1_000_000, level: 900 });
		await joinVia(member.agent, await inviteFor(leader.agent));
		await leader.agent.post("/alliance/update-headquarters")
			.send({ latitude: 0, longitude: 0 });
		await leader.agent.post("/alliance/treasury/donate")
			.send({ amount: 500 });
		await fund(allianceId, 5500);
		await leader.agent.put("/alliance/avatar")
			.send({ image: dataUrl(solidPng(4, 4, [1, 1, 1, 255])) });
		await prisma.allianceClaim.create({ data: { userId: leader.user.id, claimKey: "members-10", period: "", allianceId, droplets: 100 } });
		await paint(member.agent, TILE, [1, 1, 1, 1, 1], [0, 40, 1, 40, 2, 40, 3, 40, 4, 40]);
		await paint(leader.agent, TILE, [1, 1], [0, 41, 1, 41]);
		expect(await waiting(member.user.id))
			.toBe(5);

		expect((await member.agent.post("/alliance/leave")).status)
			.toBe(200);
		expect(await waiting(member.user.id))
			.toBeNull();
		expect(await waiting(leader.user.id))
			.toBe(2);
		expect(await prisma.allianceExtra.count({ where: { allianceId } }))
			.toBe(1);

		expect((await leader.agent.post("/alliance/leave")).status)
			.toBe(200);
		expect(await prisma.alliance.count({ where: { id: allianceId } }))
			.toBe(0);
		expect(await prisma.allianceExtra.count({ where: { allianceId } }))
			.toBe(0);
		expect(await prisma.allianceLedger.count({ where: { allianceId } }))
			.toBe(0);
		expect(await prisma.allianceImage.count({ where: { allianceId } }))
			.toBe(0);
		expect(await waiting(leader.user.id))
			.toBeNull();
		expect(await prisma.allianceClaim.count({ where: { userId: leader.user.id } }))
			.toBe(1);
	});
});
