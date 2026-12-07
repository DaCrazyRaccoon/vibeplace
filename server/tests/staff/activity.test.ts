import { beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ACTIVITY_CACHE_MS, getActivity, ONLINE_SAMPLE_KEEP_DAYS, recordOnlineSample, resetActivityCache } from "../../src/services/activity.js";
import { createUser, DAY_MS, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/**
 * The staff activity page's numbers (services/activity.ts and
 * GET /admin/stats/activity): admins and the owner only.
 */

const HOUR_MS = 60 * 60 * 1000;

function paintEvent(userId: number, createdAt: Date, pixels: number) {
	return prisma.paintEvent.create({ data: { userId, createdAt, pixels, tileX: 0, tileY: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 } });
}

function dayRow(userId: number, date: string, pixelsPainted: number, regionCityId: number | null = null) {
	return prisma.userRegionStatsDaily.create({ data: { userId, date: new Date(`${date}T00:00:00.000Z`), pixelsPainted, regionCityId } });
}

describe("staff activity", () => {
	beforeEach(async () => {
		await setupDb();
		await prisma.onlineSample.deleteMany();
		await prisma.paintEvent.deleteMany();
		resetActivityCache();
	});

	describe("who may read it", () => {
		it("refuses a visitor, a player and a moderator", async () => {
			const visitor = await (await agent()).get("/admin/stats/activity");
			expect(visitor.status).toBe(401);
			for (const role of [UserRole.User, UserRole.Moderator]) {
				const { agent: a } = await staffAgent(role);
				const res = await a.get("/admin/stats/activity");
				expect(res.status, role).toBe(403);
				expect(res.body.days, role).toBeUndefined();
			}
		});

		it("answers an admin and the owner", async () => {
			for (const role of [UserRole.Admin, UserRole.Owner]) {
				const { agent: a } = await staffAgent(role);
				const res = await a.get("/admin/stats/activity");
				expect(res.status, role).toBe(200);
				expect(res.body, role).toMatchObject({ days: [], hours: [], online: [], onlineNow: { players: 0, streams: 0 } });
				expect(typeof res.body.generatedAt).toBe("string");
			}
		});
	});

	describe("the numbers", () => {
		it("counts each painter once per day over all regions", async () => {
			const a = await createUser();
			const b = await createUser();
			await dayRow(a.id, "2026-01-05", 10);
			await dayRow(a.id, "2026-01-05", 5, 77);
			await dayRow(b.id, "2026-01-05", 1);
			await dayRow(b.id, "2026-01-06", 0);
			await dayRow(a.id, "2026-01-07", 3);
			const { days } = await getActivity(prisma);
			expect(days).toEqual([
				{ date: "2026-01-05", painters: 2, pixels: 16 },
				{ date: "2026-01-07", painters: 1, pixels: 3 }
			]);
		});

		it("groups the paint log by UTC hour and leaves out rows past 30 days", async () => {
			const a = await createUser();
			const b = await createUser();
			const now = new Date("2026-03-10T12:30:00.000Z");
			const hour = new Date("2026-03-10T09:00:00.000Z");
			await paintEvent(a.id, new Date(hour.getTime() + 60_000), 4);
			await paintEvent(a.id, new Date(hour.getTime() + 59 * 60_000), 6);
			await paintEvent(b.id, new Date(hour.getTime() + 5 * 60_000), 1);
			await paintEvent(b.id, new Date(hour.getTime() + HOUR_MS), 2);
			await paintEvent(b.id, new Date(now.getTime() - 31 * DAY_MS), 9);
			const { hours } = await getActivity(prisma, now);
			expect(hours).toEqual([
				{ hour: "2026-03-10T09:00:00.000Z", painters: 2, pixels: 11 },
				{ hour: "2026-03-10T10:00:00.000Z", painters: 1, pixels: 2 }
			]);
		});

		it("gives the highest sample of each hour", async () => {
			const now = new Date("2026-03-10T12:30:00.000Z");
			await prisma.onlineSample.createMany({
				data: [
					{ at: new Date("2026-03-10T11:00:00.000Z"), players: 3, streams: 4 },
					{ at: new Date("2026-03-10T11:05:00.000Z"), players: 7, streams: 5 },
					{ at: new Date("2026-03-10T11:55:00.000Z"), players: 2, streams: 9 },
					{ at: new Date("2026-03-10T12:00:00.000Z"), players: 1, streams: 1 }
				]
			});
			const { online } = await getActivity(prisma, now);
			expect(online).toEqual([
				{ hour: "2026-03-10T11:00:00.000Z", players: 7, streams: 9 },
				{ hour: "2026-03-10T12:00:00.000Z", players: 1, streams: 1 }
			]);
		});

		it("keeps one answer for the cache time", async () => {
			const a = await createUser();
			const now = new Date("2026-03-10T12:30:00.000Z");
			expect((await getActivity(prisma, now)).days).toEqual([]);
			await dayRow(a.id, "2026-03-09", 2);
			expect((await getActivity(prisma, new Date(now.getTime() + ACTIVITY_CACHE_MS - 1))).days).toEqual([]);
			expect((await getActivity(prisma, new Date(now.getTime() + ACTIVITY_CACHE_MS))).days).toHaveLength(1);
		});
	});

	describe("the sampler", () => {
		it("writes one row and drops the rows past the keep time", async () => {
			const now = new Date("2026-03-10T12:30:00.000Z");
			await prisma.onlineSample.createMany({
				data: [
					{ at: new Date(now.getTime() - (ONLINE_SAMPLE_KEEP_DAYS + 1) * DAY_MS), players: 5, streams: 5 },
					{ at: new Date(now.getTime() - (ONLINE_SAMPLE_KEEP_DAYS - 1) * DAY_MS), players: 6, streams: 6 }
				]
			});
			await recordOnlineSample(prisma, now);
			const rows = await prisma.onlineSample.findMany({ orderBy: { at: "asc" } });
			expect(rows.map(row => row.players)).toEqual([6, 0]);
			expect(rows[1]!.at.toISOString()).toBe(now.toISOString());
		});
	});
});
