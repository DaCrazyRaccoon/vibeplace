import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { createApp } from "../../src/app.js";
import { agent } from "../helpers/app.js";
import { setupDb, staffAgent, UserRole } from "./helpers.js";

/*
 * Sweep of every registered staff route. The list is read from the router,
 * not written by hand, so a route added later without its role gate fails
 * here. A staff route is one under /admin/ or /moderator/, plus the staff
 * side of /appeal.
 */

interface Route { method: string; path: string }

/** Staff routes outside the /admin and /moderator prefixes. */
const STAFF_ELSEWHERE = new Set(["GET /appeal", "GET /appeal/pending-count", "POST /appeal/claim", "POST /appeal/:id/resolve"]);

/** Redirects to the public pixel route and answers nothing itself. */
const OPEN_BY_DESIGN = new Set(["GET /moderator/:season/pixel/:tileX/:tileY"]);

/** Routes that only an admin may call, although a moderator page uses the prefix. */
const ADMIN_ONLY_ELSEWHERE = new Set(["POST /moderator/remove-timeout", "POST /moderator/timeout-user"]);

function key(route: Route): string {
	return `${route.method} ${route.path}`;
}

function isStaff(route: Route): boolean {
	return route.path.startsWith("/admin/") || route.path.startsWith("/moderator/") || STAFF_ELSEWHERE.has(key(route));
}

function isAdminOnly(route: Route): boolean {
	return route.path.startsWith("/admin/") || ADMIN_ONLY_ELSEWHERE.has(key(route));
}

async function staffRoutes(): Promise<Route[]> {
	const app = await createApp({ staticDir: null });
	const seen = new Map<string, Route>();
	for (const entry of app.middleware) {
		if (entry.type !== "route" || typeof entry.path !== "string" || entry.method === undefined) continue;
		const route = { method: entry.method, path: entry.path };
		if (isStaff(route) && !OPEN_BY_DESIGN.has(key(route))) seen.set(key(route), route);
	}
	return [...seen.values()];
}

function send(a: TestAgent, route: Route) {
	const path = route.path.replace(/:[A-Za-z]+/g, "1");
	return route.method === "GET" ? a.get(path) : a.post(path).send({});
}

describe("every staff route refuses non-staff", () => {
	let routes: Route[];
	let player: TestAgent;
	let mod: TestAgent;
	let anonymous: TestAgent;

	beforeAll(async () => {
		await setupDb();
		routes = await staffRoutes();
		({ agent: player } = await staffAgent(UserRole.User, { name: "sweep_player" }));
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "sweep_mod" }));
		anonymous = await agent();
	});

	it("finds the staff routes in the router", () => {
		expect(routes.length).toBeGreaterThan(60);
		expect(routes.every(route => route.method === "GET" || route.method === "POST")).toBe(true);
		for (const expected of [...STAFF_ELSEWHERE, ...ADMIN_ONLY_ELSEWHERE, "POST /admin/game-events/:id/end", "POST /admin/users/set-login-name", "POST /moderator/pixels/clear-area"]) {
			expect(routes.map(key), expected).toContain(expected);
		}
	});

	it("a signed-in player gets 403 from each one", async () => {
		for (const route of routes) {
			expect((await send(player, route)).body, key(route)).toEqual({ error: "Forbidden", status: 403 });
		}
	});

	it("a visitor without a session gets 401 from each one", async () => {
		for (const route of routes) {
			expect((await send(anonymous, route)).status, key(route)).toBe(401);
		}
	});

	it("a moderator gets 403 from each admin route", async () => {
		const adminRoutes = routes.filter(isAdminOnly);
		expect(adminRoutes.length).toBeGreaterThan(30);
		for (const route of adminRoutes) {
			expect((await send(mod, route)).body, key(route)).toEqual({ error: "Forbidden", status: 403 });
		}
	});
});
