import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";

let n = 0;

async function region(name: string, input: { countryId?: number; population?: number } = {}) {
	n += 1;
	return prisma.region.create({
		data: {
			cityId: 100 + n,
			name,
			number: n,
			countryId: input.countryId ?? 1,
			latitude: 30 + n * 0.1,
			longitude: -40 + n * 0.1,
			population: input.population ?? 10
		}
	});
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion(); // "Testville", countryId 1 (Afghanistan), population 1000
	await region("Testville North", { countryId: 2, population: 5000 }); // Albania
	await region("Old Testville", { countryId: 1, population: 50 });
	await region("Nowhere", { countryId: 9_999_999 });
	await region("Zebra Town");
});

describe("GET /v1/autocomplete", () => {
	it("returns a GeoJSON FeatureCollection with point geometry, label 'name, country' and a ±0.05° bbox", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "zebra" });
		expect(res.status).toBe(200);
		const row = await prisma.region.findFirstOrThrow({ where: { name: "Zebra Town" } });
		expect(res.body).toEqual({
			type: "FeatureCollection",
			features: [{
				type: "Feature",
				geometry: { type: "Point", coordinates: [row.longitude, row.latitude] },
				properties: { id: row.id, name: "Zebra Town", label: "Zebra Town, Afghanistan" },
				bbox: [row.longitude - 0.05, row.latitude - 0.05, row.longitude + 0.05, row.latitude + 0.05]
			}]
		});
	});

	it("matches case-insensitively anywhere in the name and ranks exact, then prefix, then population", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "TESTVILLE" });
		expect(res.status).toBe(200);
		expect(res.body.features.map((f: { properties: { label: string } }) => f.properties.label)).toEqual([
			"Testville, Afghanistan",
			"Testville North, Albania",
			"Old Testville, Afghanistan"
		]);
	});

	it("labels a region whose country id is unknown with the name alone", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "nowhere" });
		expect(res.body.features).toHaveLength(1);
		expect(res.body.features[0].properties.label).toBe("Nowhere");
	});

	it("answers an empty collection when nothing matches", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "qqqqqq" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ type: "FeatureCollection", features: [] });
	});

	it("caps the result at 10 regions", async () => {
		for (let i = 0; i < 12; i++) await region(`Manyville ${i}`, { population: 12 - i });
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "manyville" });
		expect(res.body.features).toHaveLength(10);
	});

	it("needs no session", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "zebra" });
		expect(res.status).toBe(200);
	});

	it("answers 400 {error: 'No query provided'} when text is empty or missing (Batch 3, BUG-27)", async () => {
		const a = await agent();
		const empty = await a.get("/v1/autocomplete").query({ text: "" });
		expect(empty.status).toBe(400);
		expect(empty.body).toEqual({ error: "No query provided", status: 400 });
		expect((await a.get("/v1/autocomplete")).status).toBe(400);
	});
});

describe("GET /v1/autocomplete — edge inputs", () => {
	it("answers 400 when text is given more than once (an array is not a query)", async () => {
		const res = await (await agent()).get("/v1/autocomplete?text=zebra&text=town");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "No query provided", status: 400 });
	});

	it("returns the exact-name match first even when 20 more populous regions contain the query (Batch 3, P32)", async () => {
		for (let i = 1; i <= 20; i++) await region(`Xanaville ${i}`, { population: 1000 + i });
		await region("xanaville", { population: 0 });
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "xanaville" });
		expect(res.status).toBe(200);
		const names = res.body.features.map((f: { properties: { name: string } }) => f.properties.name);
		expect(names).toHaveLength(10);
		expect(names[0]).toBe("xanaville");
		expect(names[1]).toBe("Xanaville 20");
	});

	it("matches the raw name — a leading space in the query finds nothing", async () => {
		const res = await (await agent()).get("/v1/autocomplete").query({ text: " zebra" });
		expect(res.status).toBe(200);
		expect(res.body.features).toEqual([]);
	});
});
