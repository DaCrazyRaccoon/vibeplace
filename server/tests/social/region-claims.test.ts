import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter, getUser, paint } from "../paint/helpers.js";
import {
	cityLeader,
	CLAIM_MIN_PIXELS,
	nextClaim,
	resetRegionClaimCache,
	runRegionClaims
} from "../../src/services/region-claims.js";
import { resetHqPixelCache } from "../../src/services/alliance-additions.js";
import { allianceName } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("region claim rules", () => {
	const live = new Set([1, 2, 3]);
	const at = new Date("2026-12-19T00:00:00Z");

	it("needs the most pixels, 2,000 of them and a quarter of the city; a tie leads nobody", () => {
		expect(cityLeader([{ cityId: 9, allianceId: 1, pixels: 3000 }, { cityId: 9, allianceId: 0, pixels: 6000 }], live))
			.toMatchObject({ leader: 1 });
		expect(cityLeader([{ cityId: 9, allianceId: 1, pixels: 3000 }, { cityId: 9, allianceId: 0, pixels: 9001 }], live).leader)
			.toBe(0);
		expect(cityLeader([{ cityId: 9, allianceId: 1, pixels: CLAIM_MIN_PIXELS - 1 }], live).leader)
			.toBe(0);
		expect(cityLeader([{ cityId: 9, allianceId: 1, pixels: 3000 }, { cityId: 9, allianceId: 2, pixels: 3000 }], live).leader)
			.toBe(0);
		// A deleted alliance cannot hold anything.
		expect(cityLeader([{ cityId: 9, allianceId: 7, pixels: 9000 }], live).leader)
			.toBe(0);
	});

	it("an empty city is taken at once; a held one changes after two runs in a row", () => {
		let claim = nextClaim(null, 9, { leader: 1, pixels: 3000, total: 4000 }, at);
		expect(claim)
			.toMatchObject({ allianceId: 1, since: at });
		claim = nextClaim(claim, 9, { leader: 2, pixels: 3500, total: 7000 }, new Date(at.getTime() + DAY_MS));
		expect(claim)
			.toMatchObject({ allianceId: 1, challengerId: 2, challengerRuns: 1 });
		// The holder leads again: the challenge is over.
		claim = nextClaim(claim, 9, { leader: 1, pixels: 4000, total: 7000 }, new Date(at.getTime() + 2 * DAY_MS));
		expect(claim)
			.toMatchObject({ allianceId: 1, challengerId: null, challengerRuns: 0 });
		claim = nextClaim(claim, 9, { leader: 2, pixels: 5000, total: 9000 }, new Date(at.getTime() + 3 * DAY_MS));
		claim = nextClaim(claim, 9, { leader: 2, pixels: 5000, total: 9000 }, new Date(at.getTime() + 4 * DAY_MS));
		expect(claim)
			.toMatchObject({ allianceId: 2, since: new Date(at.getTime() + 4 * DAY_MS) });
		// Nobody qualifying for two runs frees it.
		claim = nextClaim(claim, 9, { leader: 0, pixels: 0, total: 100 }, at);
		expect(claim.allianceId)
			.toBe(2);
		claim = nextClaim(claim, 9, { leader: 0, pixels: 0, total: 100 }, at);
		expect(claim.allianceId)
			.toBeNull();
	});
});

describe("region claims", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	beforeEach(async () => {
		await prisma.allianceRegionClaim.deleteMany();
		resetRegionClaimCache();
		resetHqPixelCache();
	});

	async function stats(userId: number, allianceId: number, pixels: number, cityId = 1) {
		await prisma.userRegionStats.create({ data: { userId, regionCityId: cityId, regionCountryId: 1, allianceId, timePeriod: new Date(Date.now() - DAY_MS), pixelsPainted: pixels } });
	}

	it("counts the last 30 days once a day, shows on the alliance page and the region, and pays members painting there", async () => {
		const alliance = await prisma.alliance.create({ data: { name: allianceName(), description: "" } });
		const member = await createPainter({ currentCharges: 1000, maxCharges: 1000, droplets: 0, pixelsPainted: 1_000_000, level: 900, allianceId: alliance.id, allianceJoinedAt: new Date() });
		await stats(member.user.id, alliance.id, 3000);
		// Old pixels are outside the window.
		await prisma.userRegionStats.create({ data: { userId: member.user.id, regionCityId: 1, regionCountryId: 1, allianceId: 0, timePeriod: new Date(Date.now() - 40 * DAY_MS), pixelsPainted: 50_000 } });

		expect(await runRegionClaims(prisma))
			.toBe(true);
		// A second run the same day does nothing.
		expect(await runRegionClaims(prisma))
			.toBe(false);
		expect(await prisma.allianceRegionClaim.findUnique({ where: { cityId: 1 } }))
			.toMatchObject({ allianceId: alliance.id, pixels: 3000, total: 3000 });

		const anyone = await agent();
		const region = await anyone.get("/alliances/region/1");
		expect(region.status)
			.toBe(200);
		expect(region.body)
			.toMatchObject({ cityId: 1, holder: { id: alliance.id, name: alliance.name, share: 100 } });
		const page = await anyone.get(`/alliances/${alliance.id}`);
		expect(page.body.regions)
			.toEqual([expect.objectContaining({ cityId: 1, name: "Testville", share: 100 })]);

		// Far from any headquarters, but in the held city: 20 pixels pay 1 droplet more.
		const colors = Array.from({ length: 20 }, () => 1);
		const coords = Array.from({ length: 20 }, (_, i) => [i, 7])
			.flat();
		expect((await paint(member.agent, { x: 300, y: 300 }, colors, coords)).body)
			.toEqual({ painted: 20 });
		expect((await getUser(member.user.id)).droplets)
			.toBe(20 + 1);
	});

	it("pays nothing to members of other alliances painting there", async () => {
		const holder = await prisma.alliance.create({ data: { name: allianceName(), description: "" } });
		const other = await prisma.alliance.create({ data: { name: allianceName(), description: "" } });
		const owner = await createPainter({ allianceId: holder.id });
		await stats(owner.user.id, holder.id, 5000);
		await runRegionClaims(prisma, new Date(), true);
		const visitor = await createPainter({ currentCharges: 1000, maxCharges: 1000, droplets: 0, pixelsPainted: 1_000_000, level: 900, allianceId: other.id, allianceJoinedAt: new Date() });
		const colors = Array.from({ length: 20 }, () => 1);
		const coords = Array.from({ length: 20 }, (_, i) => [i, 9])
			.flat();
		await paint(visitor.agent, { x: 301, y: 300 }, colors, coords);
		expect((await getUser(visitor.user.id)).droplets)
			.toBe(20);
	});
});
