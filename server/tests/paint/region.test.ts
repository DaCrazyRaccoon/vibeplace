import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { RegionService } from "../../src/services/region.js";

const TESTVILLE = { id: 1, cityId: 1, name: "Testville", number: 1, countryId: 1, flagId: 1 };

/** Inverse of pixelsToCoordinates (Web Mercator, zoom 11, 1000 px tiles) for the test's own use. */
function coordinatesToPixel(latitude: number, longitude: number): { tile: [number, number]; pixel: [number, number] } {
	const world = 1000 * 2 ** 11;
	const gx = (longitude + 180) / 360 * world;
	const gy = (1 - Math.log(Math.tan(Math.PI / 4 + latitude * Math.PI / 360)) / Math.PI) / 2 * world;
	return {
		tile: [Math.floor(gx / 1000), Math.floor(gy / 1000)],
		pixel: [Math.floor(gx % 1000), Math.floor(gy % 1000)]
	};
}

describe("services/region RegionService", () => {
	const service = new RegionService(prisma);
	let seq = 0;
	let nextCityId = 100;

	async function addRegion(name: string, population: number, countryId = 1) {
		seq += 1;
		nextCityId += 1;
		return prisma.region.create({
			data: { cityId: nextCityId, name, number: seq, countryId, latitude: 60 + seq * 0.1, longitude: 100 + seq * 0.1, population }
		});
	}

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		await prisma.region.create({ data: { cityId: 2, name: "Equator", number: 2, countryId: 2, latitude: 0, longitude: 0, population: 500 } });
		await prisma.region.create({ data: { cityId: 3, name: "Far South", number: 3, countryId: 3, latitude: -60, longitude: 150, population: 40 } });

		await addRegion("Paris", 2_000_000);
		await addRegion("Parisville", 5_000_000);
		await addRegion("Old Paris", 100);
		await addRegion("Parkland", 9_000_000);
		await addRegion("PARIS-NORD", 50);
		for (let i = 1; i <= 12; i++) {
			await addRegion(`Zed ${String(i).padStart(2, "0")}`, 13 - i);
		}
		for (let i = 1; i <= 21; i++) {
			await addRegion(`Qtown ${i}`, 1000 + i);
		}
		await addRegion("qtown", 1);
	});

	describe("pixelsToCoordinates", () => {
		it("maps the world centre tile to latitude/longitude 0 (offset by half a pixel)", () => {
			const { latitude, longitude } = RegionService.pixelsToCoordinates([1024, 1024], [0, 0]);
			expect(longitude).toBeCloseTo(0, 3);
			expect(latitude).toBeCloseTo(0, 3);
			expect(longitude).toBeGreaterThan(0);
			expect(latitude).toBeLessThan(0);
		});

		it("maps the top-left and bottom-right corners to the Mercator limits", () => {
			const topLeft = RegionService.pixelsToCoordinates([0, 0], [0, 0]);
			expect(topLeft.longitude).toBeCloseTo(-180, 3);
			expect(topLeft.latitude).toBeCloseTo(85.0511, 3);
			const bottomRight = RegionService.pixelsToCoordinates([2047, 2047], [999, 999]);
			expect(bottomRight.longitude).toBeCloseTo(180, 3);
			expect(bottomRight.latitude).toBeCloseTo(-85.0511, 3);
		});

		it("honours custom tileSize and canonicalZ", () => {
			const { latitude, longitude } = RegionService.pixelsToCoordinates([0, 0], [128, 128], { tileSize: 256, canonicalZ: 0 });
			expect(longitude).toBeCloseTo(0.703, 2);
			expect(latitude).toBeCloseTo(-0.703, 2);
		});

		it("round-trips through the test's inverse projection", () => {
			const { tile, pixel } = coordinatesToPixel(48.85, 2.35);
			const back = RegionService.pixelsToCoordinates(tile, pixel);
			expect(back.latitude).toBeCloseTo(48.85, 2);
			expect(back.longitude).toBeCloseTo(2.35, 2);
		});
	});

	describe("getRegionForCoordinates", () => {
		it("returns the nearest region by lat/lng distance with flagId = countryId", async () => {
			const { tile, pixel } = coordinatesToPixel(48.85, 2.35);
			expect(await service.getRegionForCoordinates(tile, pixel)).toEqual(TESTVILLE);
			expect(await service.getRegionForCoordinates([1024, 1024], [0, 0])).toEqual({ id: 2, cityId: 2, name: "Equator", number: 2, countryId: 2, flagId: 2 });
			expect(await service.getRegionForCoordinates([2000, 1900], [0, 0])).toEqual({ id: 3, cityId: 3, name: "Far South", number: 3, countryId: 3, flagId: 3 });
		});

		it("returns equal results for repeated lookups of one coordinate (no result cache since Batch 2, P28)", async () => {
			const first = await service.getRegionForCoordinates([1024, 1024], [0, 0]);
			const second = await service.getRegionForCoordinates([1024, 1024], [0, 0]);
			expect(second).toEqual(first);
		});

		it("answers concurrent lookups of one coordinate identically", async () => {
			const fresh = new RegionService(prisma);
			const [a, b] = await Promise.all([
				fresh.getRegionForCoordinates([1024, 1024], [0, 0]),
				fresh.getRegionForCoordinates([1024, 1024], [0, 0])
			]);
			expect(b).toEqual(a);
			expect(a.cityId).toBe(2);
		});

		it("resolves neighbouring pixels of the same tile to the same region", async () => {
			const a = await service.getRegionForCoordinates([1024, 1024], [10, 10]);
			const b = await service.getRegionForCoordinates([1024, 1024], [900, 900]);
			expect(a.cityId).toBe(2);
			expect(b.cityId).toBe(2);
		});
	});

	describe("findRegionsByQuery", () => {
		it("matches case-insensitively anywhere in the name and orders exact, prefix, population, length", async () => {
			const results = await service.findRegionsByQuery("paris");
			expect(results.map(r => r.name)).toEqual(["Paris", "Parisville", "PARIS-NORD", "Old Paris"]);
			expect(results[0]).toEqual({
				latitude: expect.any(Number),
				longitude: expect.any(Number),
				id: expect.any(Number),
				cityId: expect.any(Number),
				name: "Paris",
				number: expect.any(Number),
				countryId: 1,
				flagId: 1
			});
		});

		it("lower-cases the query before matching", async () => {
			const results = await service.findRegionsByQuery("PARIS");
			expect(results.map(r => r.name)).toEqual(["Paris", "Parisville", "PARIS-NORD", "Old Paris"]);
		});

		it("returns at most 10 results, largest population first", async () => {
			const results = await service.findRegionsByQuery("zed");
			expect(results).toHaveLength(10);
			expect(results.map(r => r.name)).toEqual(Array.from({ length: 10 }, (_, i) => `Zed ${String(i + 1).padStart(2, "0")}`));
		});

		it("matches every region for an empty query and keeps the 10 most populated", async () => {
			const results = await service.findRegionsByQuery("");
			expect(results.map(r => r.name)).toEqual(["Parkland", "Parisville", "Paris", "Qtown 21", "Qtown 20", "Qtown 19", "Qtown 18", "Qtown 17", "Qtown 16", "Qtown 15"]);
		});

		it("returns an empty list when nothing contains the query", async () => {
			expect(await service.findRegionsByQuery("nomatch")).toEqual([]);
		});

		it("keeps the exact match first even when 20 larger names contain the query (Batch 3, P32)", async () => {
			const results = await service.findRegionsByQuery("qtown");
			expect(results).toHaveLength(10);
			expect(results[0]!.name).toBe("qtown");
			expect(results[1]!.name).toBe("Qtown 21");
		});

	});

	describe("GET /v1/autocomplete", () => {
		it("returns a GeoJSON FeatureCollection with country labels and a 0.1 degree bbox", async () => {
			const res = await (await agent()).get("/v1/autocomplete?text=paris");
			expect(res.status).toBe(200);
			expect(res.body.type).toBe("FeatureCollection");
			expect(res.body.features.map((f: { properties: { name: string } }) => f.properties.name)).toEqual(["Paris", "Parisville", "PARIS-NORD", "Old Paris"]);
			const paris = await prisma.region.findFirstOrThrow({ where: { name: "Paris" } });
			const feature = res.body.features[0];
			expect(feature.type).toBe("Feature");
			expect(feature.geometry).toEqual({ type: "Point", coordinates: [paris.longitude, paris.latitude] });
			expect(feature.properties).toEqual({ id: paris.id, name: "Paris", label: "Paris, Afghanistan" });
			expect(feature.bbox).toHaveLength(4);
			expect(feature.bbox[0]).toBeCloseTo(paris.longitude - 0.05, 8);
			expect(feature.bbox[1]).toBeCloseTo(paris.latitude - 0.05, 8);
			expect(feature.bbox[2]).toBeCloseTo(paris.longitude + 0.05, 8);
			expect(feature.bbox[3]).toBeCloseTo(paris.latitude + 0.05, 8);
		});

		it("answers an empty collection when nothing matches", async () => {
			const res = await (await agent()).get("/v1/autocomplete?text=nomatch");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ type: "FeatureCollection", features: [] });
		});

		it("answers 400 for a missing or empty text (Batch 3, BUG-27)", async () => {
			const missing = await (await agent()).get("/v1/autocomplete");
			expect(missing.status).toBe(400);
			expect(missing.body).toEqual({ error: "No query provided", status: 400 });
			expect((await (await agent()).get("/v1/autocomplete?text=")).status).toBe(400);
		});
	});

	describe("GET /region/points", () => {
		it("lists every region as a rounded [lat, lng] pair with a day-long public cache", async () => {
			const total = await prisma.region.count();
			const res = await (await agent()).get("/region/points");
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toMatch(/^application\/json; charset=utf-8$/i);
			expect(res.headers["cache-control"]).toBe("public, max-age=86400");
			expect(res.body.points).toHaveLength(total);
			expect(res.body.points).toContainEqual([48.85, 2.35]);
			expect(res.body.points).toContainEqual([0, 0]);
			for (const point of res.body.points) {
				expect(point).toHaveLength(2);
				expect(Number.isFinite(point[0])).toBe(true);
				expect(Number.isFinite(point[1])).toBe(true);
			}
		});

		it("keeps serving the first snapshot after a region is added (built once per process)", async () => {
			const before = (await (await agent()).get("/region/points")).body.points.length;
			await prisma.region.create({ data: { cityId: 9999, name: "Late Comer", number: 999, countryId: 1, latitude: 11.123456, longitude: 22.123456, population: 1 } });
			const res = await (await agent()).get("/region/points");
			expect(res.body.points).toHaveLength(before);
			expect(res.body.points).not.toContainEqual([11.12346, 22.12346]);
		});
	});
});
