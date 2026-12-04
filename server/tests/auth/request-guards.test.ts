import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { CONTENT_SECURITY_POLICY, JSON_BODY_LIMIT } from "../../src/app.js";
import { createAllianceVia } from "../social/helpers.js";
import { loggedIn } from "./helpers.js";

/**
 * Guards that run for every request before the routes (src/app.ts): the
 * JSON body limit, the cross-site write check, HEAD handling and the
 * report-only Content-Security-Policy.
 */

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

const REFUSED = { error: "Cross-site request refused", status: 403 };

describe("JSON body limit (Batch 2, X-6)", () => {
	it("is 1 MB (it was 50 MB)", () => {
		expect(JSON_BODY_LIMIT).toBe(1024 * 1024);
	});

	it("a 2 MB JSON body answers a JSON 413 before the route runs", async () => {
		const user = await createUser();
		const body = JSON.stringify({ username: user.name, password: user.password, padding: "x".repeat(2 * 1024 * 1024) });
		const res = await (await agent()).post("/login")
			.set("Content-Type", "application/json")
			.send(body);
		expect(res.status).toBe(413);
		expect(res.body).toEqual({ error: "Payload too large" });
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("the same for text/plain, which the legacy frontend sends", async () => {
		const res = await (await agent()).post("/register")
			.set("Content-Type", "text/plain")
			.send(JSON.stringify({ padding: "x".repeat(2 * 1024 * 1024) }));
		expect(res.status).toBe(413);
		expect(res.body).toEqual({ error: "Payload too large" });
	});

	it("a body just under the limit is still parsed and reaches the route", async () => {
		const user = await createUser();
		const body = JSON.stringify({ username: user.name, password: user.password, padding: "x".repeat(JSON_BODY_LIMIT - 1000) });
		expect(Buffer.byteLength(body)).toBeLessThan(JSON_BODY_LIMIT);
		const res = await (await agent()).post("/login")
			.set("Content-Type", "application/json")
			.send(body);
		expect(res.status).toBe(200);
	});

	it("the largest legitimate body, a paint of 10,000 pixels, stays far below the limit", () => {
		const body = JSON.stringify({
			colors: Array.from({ length: 10_000 }, () => 63),
			coords: Array.from({ length: 20_000 }, () => 999)
		});
		expect(Buffer.byteLength(body)).toBeLessThan(JSON_BODY_LIMIT / 4);
	});
});

describe("cross-site writes (Batch 2, X-21)", () => {
	it("refuses a POST that the browser marks Sec-Fetch-Site: cross-site, before the route runs (login CSRF)", async () => {
		const user = await createUser();
		const res = await (await agent()).post("/login")
			.set("Sec-Fetch-Site", "cross-site")
			.set("Content-Type", "text/plain")
			.send(JSON.stringify({ username: user.name, password: user.password }));
		expect(res.status).toBe(403);
		expect(res.body).toEqual(REFUSED);
		expect(res.headers["set-cookie"]).toBeUndefined();
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("refuses a foreign Origin, a sibling subdomain and the \"null\" origin", async () => {
		const user = await createUser();
		for (const [origin, site] of [["https://evil.example", "cross-site"], ["https://evil.example", undefined], ["https://sub.openplace.test", "same-site"], ["null", undefined]] as const) {
			let req = (await agent()).post("/login")
				.set("Host", "openplace.test")
				.set("Origin", origin);
			if (site) req = req.set("Sec-Fetch-Site", site);
			const res = await req.send({ username: user.name, password: user.password });
			expect(res.status, `${origin} ${site}`).toBe(403);
			expect(res.body).toEqual(REFUSED);
		}
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
	});

	it("lets same-origin browser requests through: the request's own host (either scheme) and EXTERNAL_URL's origin", async () => {
		const user = await createUser();
		const creds = { username: user.name, password: user.password };
		for (const origin of ["https://openplace.test", "http://openplace.test"]) {
			const res = await (await agent()).post("/login")
				.set("Host", "openplace.test")
				.set("Origin", origin)
				.set("Sec-Fetch-Site", "same-origin")
				.send(creds);
			expect(res.status, origin).toBe(200);
		}
		// EXTERNAL_URL is http://localhost:3010 in tests/setup.ts; the proxy may pass another Host.
		const external = await (await agent()).post("/login")
			.set("Host", "backend.internal:3000")
			.set("Origin", "http://localhost:3010")
			.send(creds);
		expect(external.status).toBe(200);
	});

	it("lets requests without Origin and Sec-Fetch-Site through (scripts, API clients)", async () => {
		const user = await createUser();
		const res = await (await agent()).post("/login")
			.send({ username: user.name, password: user.password });
		expect(res.status).toBe(200);
	});

	it("covers DELETE and multipart posts too; GET is not affected", async () => {
		const { user, agent: a } = await loggedIn();
		const del = await a.delete("/me/sessions")
			.set("Origin", "https://evil.example");
		expect(del.status).toBe(403);
		expect(del.body).toEqual(REFUSED);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
		const upload = await a.post("/report-user")
			.set("Sec-Fetch-Site", "cross-site")
			.field("reportedUserId", String(user.id))
			.attach("image", Buffer.from("x"), { filename: "x.png", contentType: "image/png" });
		expect(upload.status).toBe(403);
		const me = await a.get("/me")
			.set("Sec-Fetch-Site", "cross-site")
			.set("Origin", "https://evil.example");
		expect(me.status).toBe(200);
	});
});

describe("HEAD never runs a write handler (Batch 2, X-22)", () => {
	it("HEAD /auth/logout keeps the session", async () => {
		const { user, agent: a } = await loggedIn();
		const head = await a.head("/auth/logout");
		expect(head.status).toBe(404); // there is no GET /auth/logout
		expect(head.headers["set-cookie"]).toBeUndefined();
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
		expect((await a.get("/me")).status).toBe(200);
	});

	it("HEAD /alliance/leave keeps the membership", async () => {
		const { user, agent: a } = await loggedIn();
		const allianceId = await createAllianceVia(a);
		const head = await a.head("/alliance/leave");
		expect(head.status).toBe(404);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ allianceId, allianceRole: "admin" });
		expect(await prisma.alliance.count({ where: { id: allianceId } })).toBe(1);
	});

	it("HEAD /notification/mark-read/all and HEAD /me/sessions change nothing", async () => {
		const { user, agent: a } = await loggedIn();
		await createSecondSession(user.id);
		await prisma.notification.create({ data: { userId: user.id, sendingUserId: user.id, icon: "info", title: "Unread", message: "stays unread" } });
		expect((await a.head("/notification/mark-read/all")).status).toBe(404);
		expect((await a.head("/me/sessions")).status).toBe(404); // DELETE /me/sessions ends every other session
		expect(await prisma.notification.count({ where: { userId: user.id, read: false } })).toBeGreaterThanOrEqual(1);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);
	});

	it("HEAD on a GET route answers like GET, without a body", async () => {
		const res = await (await agent()).head("/health");
		expect(res.status).toBe(200);
		expect(res.text ?? "").toBe("");
	});
});

describe("Content-Security-Policy (Batch 2, X-26)", () => {
	it("is sent in report-only mode on every answer, and never enforced", async () => {
		for (const res of [await (await agent()).get("/health"), await (await agent()).get("/no-such-route"), await (await agent()).get("/me")]) {
			expect(res.headers["content-security-policy-report-only"]).toBe(CONTENT_SECURITY_POLICY);
			expect(res.headers["content-security-policy"]).toBeUndefined();
		}
	});

	it("fits the SPA: its own origin, the map tile hosts, and the template share service", () => {
		const directives = Object.fromEntries(CONTENT_SECURITY_POLICY.split("; ")
			.map((directive) => {
				const [name, ...values] = directive.split(" ");
				return [name, values];
			}));
		expect(directives).toEqual({
			"default-src": ["'self'"],
			"img-src": ["'self'", "data:", "blob:", "https://tiles.openfreemap.org", "https://mt1.google.com"],
			"connect-src": ["'self'", "https://tiles.openfreemap.org", "https://mt1.google.com", "https://share.example.invalid"],
			// Cloudflare Turnstile (anti-bot human check): its script and its frame.
			"script-src": ["'self'", "https://challenges.cloudflare.com"],
			"frame-src": ["https://share.example.invalid", "https://challenges.cloudflare.com"],
			"style-src": ["'self'", "'unsafe-inline'"],
			"worker-src": ["'self'", "blob:"],
			"font-src": ["'self'", "data:"],
			"frame-ancestors": ["'self'"]
		});
	});
});

async function createSecondSession(userId: number) {
	await prisma.session.create({ data: { userId, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) } });
}
