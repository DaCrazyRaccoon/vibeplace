import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, resetDb } from "../helpers/db.js";

// Covers routes/health.ts, routes/payment.ts, routes/checkrobots.ts and routes/challenge.ts.

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

describe("GET /health", () => {
	it("answers 200 with an empty JSON object and no session", async () => {
		const res = await (await agent()).get("/health");
		expect(res.status).toBe(200);
		expect(res.headers["content-type"]).toMatch(/application\/json/);
		expect(res.body).toEqual({});
	});

	it("is reachable under the /api prefix too", async () => {
		const res = await (await agent()).get("/api/health");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
	});
});

describe("POST /payment/create-checkout-session", () => {
	it("answers 404 with a plain-text notice, without needing a session", async () => {
		const res = await (await agent()).post("/payment/create-checkout-session").send({ product: 1 });
		expect(res.status).toBe(404);
		expect(res.text).toBe("Payments are not implemented");
	});

	it("GET on the same path is an unmatched route: JSON 404 for a fetch, the HTML not-found page for a page load (Batch 4, B-47)", async () => {
		const res = await (await agent()).get("/payment/create-checkout-session");
		expect(res.status).toBe(404);
		expect(res.headers["content-type"]).toMatch(/application\/json/);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
		const page = await (await agent()).get("/payment/create-checkout-session")
			.set("Accept", "text/html");
		expect(page.status).toBe(404);
		expect(page.headers["content-type"]).toMatch(/text\/html/);
		expect(page.text).toBe("<h1>Not Found</h1>");
	});
});

describe("GET /checkrobots", () => {
	it("returns the rule flags read from the environment at startup (ALLOW_MULTI_ACCOUNT=true, kind griefing default true)", async () => {
		const res = await (await agent()).get("/checkrobots");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			isMultiAccountAllowed: true,
			isOffensiveContentAllowed: false,
			isExplicitContentAllowed: false,
			isGriefingAllowed: false,
			isKindGriefingAllowed: true,
			isPoliticalGriefingAllowed: false,
			isVPNAllowed: false,
			isBottingAllowed: false
		});
		// EXTRA_RULES is unset, so the key is dropped from the JSON body.
		expect(res.body).not.toHaveProperty("extraRules");
	});

	it("answers the same flags on every call and needs no session", async () => {
		const a = await agent();
		const first = await a.get("/checkrobots");
		const second = await a.get("/checkrobots");
		expect(second.body).toEqual(first.body);
	});
});

describe("GET /challenge", () => {
	it("redirects (302) to / when no return path is given", async () => {
		const res = await (await agent()).get("/challenge");
		expect(res.status).toBe(302);
		expect(res.headers["location"]).toBe("/");
	});

	it("redirects to a same-origin path including its query string", async () => {
		const res = await (await agent()).get("/challenge").query({ r: "/map?lat=1&lng=2" });
		expect(res.status).toBe(302);
		expect(res.headers["location"]).toBe("/map?lat=1&lng=2");
	});

	it("falls back to / for an absolute URL or an empty value", async () => {
		const a = await agent();
		expect((await a.get("/challenge").query({ r: "https://evil.example/x" })).headers["location"]).toBe("/");
		expect((await a.get("/challenge").query({ r: "" })).headers["location"]).toBe("/");
		expect((await a.get("/challenge").query({ r: "relative/path" })).headers["location"]).toBe("/");
	});

	it("refuses a protocol-relative //host path and a backslash path (Batch 3, BUG-6)", async () => {
		for (const r of ["//evil.example/phish", "/\\evil.example/x", "\\\\evil.example"]) {
			const res = await (await agent()).get("/challenge").query({ r });
			expect(res.status, r).toBe(302);
			expect(res.headers["location"], r).toBe("/");
		}
		const ok = await (await agent()).get("/challenge").query({ r: "/join?invite=abc" });
		expect(ok.headers["location"]).toBe("/join?invite=abc");
	});
});

describe("GET /challenge — malformed return values", () => {
	it("falls back to / when r is given twice (Batch 3)", async () => {
		const res = await (await agent()).get("/challenge?r=/a&r=/b");
		expect(res.status).toBe(302);
		expect(res.headers["location"]).toBe("/");
	});

	it("refuses a percent-encoded backslash path (browsers read /\\host as //host)", async () => {
		const res = await (await agent()).get("/challenge?r=/%5Cevil.example/x");
		expect(res.status).toBe(302);
		expect(res.headers["location"]).toBe("/");
	});

	it("treats a bracketed value (r[x]=1) as no path and redirects to /", async () => {
		const res = await (await agent()).get("/challenge?r[x]=1");
		expect(res.status).toBe(302);
		expect(res.headers["location"]).toBe("/");
	});

	it("answers the redirect as plain text 'Found. Redirecting to …'", async () => {
		const res = await (await agent()).get("/challenge").query({ r: "/home" });
		expect(res.status).toBe(302);
		expect(res.headers["content-type"]).toMatch(/text\/plain/);
		expect(res.text).toBe("Found. Redirecting to /home");
	});
});

describe("security response headers (Batch 3, BUG-12a)", () => {
	it("every response carries nosniff, SAMEORIGIN framing and a referrer policy; HSTS only in production", async () => {
		const res = await (await agent()).get("/health");
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
		expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
		expect(res.headers["strict-transport-security"]).toBeUndefined();
		expect(res.headers["x-powered-by"]).toBeUndefined();
	});

	it("only /embed may be framed by other sites", async () => {
		const embed = await (await agent()).get("/embed").set("Accept", "text/html");
		expect(embed.headers["x-frame-options"]).toBeUndefined();
		expect(embed.headers["content-security-policy-report-only"]).toContain("frame-ancestors *");
		for (const path of ["/", "/embed/x", "/profile/1", "/health"]) {
			const res = await (await agent()).get(path).set("Accept", "text/html");
			expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
			expect(res.headers["content-security-policy-report-only"]).toContain("frame-ancestors 'self'");
		}
	});
});
