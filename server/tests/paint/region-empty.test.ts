import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { RegionService } from "../../src/services/region.js";

const PLACEHOLDER = { id: 0, cityId: 0, name: "openplace", number: 1, countryId: 13, flagId: 13 };

describe("RegionService with no Region rows", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		await prisma.region.deleteMany();
	});

	afterAll(async () => {
		await ensureRegion();
	});

	it("returns the openplace placeholder region", async () => {
		const service = new RegionService(prisma);
		expect(await service.getRegionForCoordinates([1024, 1024], [0, 0])).toEqual(PLACEHOLDER);
		expect(await service.getRegionForCoordinates([0, 0], [0, 0])).toEqual(PLACEHOLDER);
	});

	it("keeps answering the placeholder after regions appear, because the index loads once per process", async () => {
		await ensureRegion();
		const service = new RegionService(prisma);
		expect(await service.getRegionForCoordinates([1024, 1024], [5, 5])).toEqual(PLACEHOLDER);
	});
});
