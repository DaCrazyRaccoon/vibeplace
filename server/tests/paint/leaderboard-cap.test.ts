import { beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { leaderboardService } from "../../src/services/leaderboard.js";
import { ensureTileRow, utcMidnight } from "./helpers.js";

const ALLIANCES = 51;

describe("services/leaderboard alliance boards with more than 50 alliances", () => {
	const now = new Date();
	const joinedAt = new Date(now.getTime() - 86_400_000);
	const allianceIds: number[] = [];

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		await ensureTileRow(1024, 1024);
		for (let i = 1; i <= ALLIANCES; i++) {
			const alliance = await prisma.alliance.create({ data: { name: `Cap ${i}`, pixelsPainted: i } });
			allianceIds.push(alliance.id);
			const user = await prisma.user.create({
				data: { name: `cap_user_${i}`, passwordHash: "", country: "XX", role: "user", pixelsPainted: 1, allianceId: alliance.id, allianceJoinedAt: joinedAt }
			});
			await prisma.pixel.create({ data: { season: 0, tileX: 1024, tileY: 1024, x: i, y: 0, colorId: 1, paintedBy: user.id, paintedAt: now } });
			// The paint path writes one day-bucketed stats row per painter; the
			// time-mode alliance board reads them (Batch 9, D6).
			await prisma.userRegionStats.create({
				data: {
					userId: user.id, regionCityId: 1, regionCountryId: 1, allianceId: alliance.id,
					timePeriod: utcMidnight(now), pixelsPainted: i, lastPaintedAt: now
				}
			});
		}
		const internals = leaderboardService as unknown as { updateLeaderboardView(type: string, mode: string): Promise<void> };
		await internals.updateLeaderboardView("alliance", "week");
	}, 120_000);

	it("all-time ranks the 50 largest alliances by pixelsPainted", async () => {
		const entries = await leaderboardService.getLeaderboard("alliance", "all-time");
		expect(entries).toHaveLength(50);
		expect(entries.map(e => e.pixelsPainted)).toEqual(Array.from({ length: 50 }, (_, i) => ALLIANCES - i));
		expect(entries.map(e => e.id)).not.toContain(allianceIds[0]);
	});

	it("week ranks the 50 largest alliances of the period, not an arbitrary 50 (Batch 9, D6/B3-10)", async () => {
		const entries = await leaderboardService.getLeaderboard("alliance", "week");
		expect(entries).toHaveLength(50);
		// Alliance i painted i pixels this week, so the smallest one drops out
		// and the board runs from 51 down to 2.
		expect(entries.map(e => e.pixelsPainted)).toEqual(Array.from({ length: 50 }, (_, i) => ALLIANCES - i));
		expect(entries.map(e => e.id)).not.toContain(allianceIds[0]);
	});
});
