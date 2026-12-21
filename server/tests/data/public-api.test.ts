import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, resetDb } from "../helpers/db.js";

describe("public read API", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("lists its endpoints and lets any site call it", async () => {
		const res = await (await agent()).get("/api/v1")
			.set("Origin", "https://fan-site.example");
		expect(res.status)
			.toBe(200);
		expect(res.headers["access-control-allow-origin"])
			.toBe("*");
		expect(res.body.version)
			.toBe(1);
		expect(res.body.endpoints.map((e: { path: string }) => e.path))
			.toContain("/api/v1/events/active");
	});

	it("answers the leaderboard, events and heatmap, and refuses bad values", async () => {
		const a = await agent();
		const board = await a.get("/api/v1/leaderboard/player/week");
		expect(board.status)
			.toBe(200);
		expect((await a.get("/api/v1/events/active")).body)
			.toEqual({ events: [] });
		expect((await a.get("/api/v1/heatmap?window=7d")).status)
			.toBe(200);
		expect((await a.get("/api/v1/leaderboard/region/week")).status)
			.toBe(400);
		expect((await a.get("/api/v1/heatmap?window=1y")).status)
			.toBe(400);
		expect((await a.get("/api/v1/events/history?limit=0")).status)
			.toBe(400);
	});

	it("says the known issues, and only the public facts of a snapshot", async () => {
		const a = await agent();
		expect((await a.get("/api/v1/status")).body.knownIssues)
			.toEqual([]);
		for (const snapshot of (await a.get("/api/v1/archive/snapshots")).body.snapshots) {
			expect(Object.keys(snapshot))
				.toEqual(["id", "takenAt", "tiles"]);
		}
	});

	it("answers a CORS preflight", async () => {
		const res = await (await agent()).options("/api/v1/status")
			.set("Origin", "https://fan-site.example")
			.set("Access-Control-Request-Method", "GET");
		expect(res.status)
			.toBe(204);
		expect(res.headers["access-control-allow-methods"])
			.toContain("GET");
	});
});
