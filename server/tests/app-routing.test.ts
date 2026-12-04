import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { NOT_FOUND_BODY, createApp } from "../src/app.js";
import { prisma } from "../src/config/database.js";

/**
 * App-level routing (Batch 4): the /api prefix strip (B-31), the database
 * health check (B-32), the not-found answers and the SPA fallback (B-47), and
 * the /beta redirect (B-79). Supertest sends no Accept header unless a test
 * sets one, like the SPA's fetch calls (they accept any type).
 */

type Handler = Parameters<typeof request>[0];

const PAGE_LOAD = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const INDEX_HTML = "<!doctype html><html><body><div id=\"root\"></div></body></html>";

async function handlerOf(staticDir: string | null, extraRoutes?: (app: Awaited<ReturnType<typeof createApp>>) => void): Promise<Handler> {
	const app = await createApp({ staticDir });
	extraRoutes?.(app);
	return app.attach as Handler;
}

describe("the /api prefix strip (Batch 4, B-31)", () => {
	let handler: Handler;

	beforeAll(async () => {
		handler = await handlerOf(null, app => {
			app.get("/", (_req, res) => res.json({ route: "root" }));
			app.get("/apiary", (req, res) => res.json({ route: "apiary", url: req.url }));
			app.get("/echo-query", (req, res) => res.json({ query: req.query }));
		});
	});

	it("keeps paths that only start with the same letters: /apiary stays /apiary (it became 'ary' before)", async () => {
		const res = await request(handler).get("/apiary?x=1");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ route: "apiary", url: "/apiary?x=1" });
	});

	it("strips /api/… and a bare /api (which is /), with the query string", async () => {
		expect((await request(handler).get("/api/health")).body).toEqual({});
		expect((await request(handler).get("/api")).body).toEqual({ route: "root" });
		expect((await request(handler).get("/api?x=1")).body).toEqual({ route: "root" });
		expect((await request(handler).get("/api/echo-query?a=1&b=two")).body).toEqual({ query: { a: "1", b: "two" } });
	});

	it("an unknown path under neither form is a JSON 404", async () => {
		const res = await request(handler).get("/apixyz");
		expect(res.status).toBe(404);
		expect(res.body).toEqual(NOT_FOUND_BODY);
	});
});

describe("GET /health and /health/db (Batch 4, B-32)", () => {
	let handler: Handler;

	beforeAll(async () => {
		handler = await handlerOf(null);
	});

	it("/health stays {} for existing monitors and never touches the database", async () => {
		const query = vi.spyOn(prisma, "$queryRaw");
		try {
			const res = await request(handler).get("/health");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({});
			expect(query).not.toHaveBeenCalled();
		} finally {
			query.mockRestore();
		}
	});

	it("/health/db answers 200 when SELECT 1 works", async () => {
		const res = await request(handler).get("/health/db");
		expect(res.status).toBe(200);
		expect(res.headers["content-type"]).toMatch(/application\/json/);
		expect(res.body).toEqual({ database: "ok" });
		expect((await request(handler).get("/api/health/db")).status).toBe(200);
	});

	it("/health/db answers 503 when the database fails; the error text stays in the log", async () => {
		const query = vi.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("Can't reach database server at db:3306"));
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await request(handler).get("/health/db");
			expect(res.status).toBe(503);
			expect(res.body).toEqual({ error: "Database unavailable", status: 503 });
			expect(res.text).not.toContain("3306");
			expect(errors).toHaveBeenCalled();
		} finally {
			query.mockRestore();
			errors.mockRestore();
		}
	});
});

describe("unknown paths without a static frontend (Batch 4, B-47)", () => {
	let handler: Handler;

	beforeAll(async () => {
		handler = await handlerOf(null);
	});

	it("a fetch-style GET (no text/html in Accept) gets a JSON 404", async () => {
		for (const accept of [undefined, "*/*", "application/json"]) {
			let req = request(handler).get("/me/does-not-exist");
			if (accept) req = req.set("Accept", accept);
			const res = await req;
			expect(res.status, accept).toBe(404);
			expect(res.headers["content-type"], accept).toMatch(/application\/json/);
			expect(res.body, accept).toEqual({ error: "Not Found", status: 404 });
		}
	});

	it("every other method gets the JSON 404 too, even with text/html in Accept", async () => {
		for (const method of ["post", "put", "patch", "delete"] as const) {
			const res = await request(handler)[method]("/admin/no-such-route")
				.set("Accept", PAGE_LOAD);
			expect(res.status, method).toBe(404);
			expect(res.body, method).toEqual(NOT_FOUND_BODY);
		}
	});

	it("a page load still gets the HTML not-found page", async () => {
		const res = await request(handler).get("/no-such-page")
			.set("Accept", PAGE_LOAD);
		expect(res.status).toBe(404);
		expect(res.headers["content-type"]).toMatch(/text\/html/);
		expect(res.text).toBe("<h1>Not Found</h1>");
	});

	it("HEAD answers 404 without a body", async () => {
		const res = await request(handler).head("/no-such-page");
		expect(res.status).toBe(404);
		expect(res.text ?? "").toBe("");
	});
});

describe("the static SPA and its index.html fallback (Batch 4, B-47)", () => {
	let dir: string;
	let handler: Handler;

	beforeAll(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "openplace-spa-"));
		await mkdir(path.join(dir, "assets"));
		await writeFile(path.join(dir, "index.html"), INDEX_HTML);
		await writeFile(path.join(dir, "assets", "app.js"), "console.log(1);");
		handler = await handlerOf(dir);
	});

	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("a page load of a client route gets index.html (hard refresh), also under /api and for API-shaped paths", async () => {
		for (const url of ["/login", "/store", "/admin/no-such-route", "/me/does-not-exist", "/api/login"]) {
			const res = await request(handler).get(url)
				.set("Accept", PAGE_LOAD);
			expect(res.status, url).toBe(200);
			expect(res.headers["content-type"], url).toMatch(/text\/html/);
			expect(res.text, url).toBe(INDEX_HTML);
		}
	});

	it("a fetch of an unknown path gets the JSON 404, not the app shell (it was 200 index.html)", async () => {
		for (const url of ["/me/does-not-exist", "/admin/no-such-route", "/login"]) {
			const res = await request(handler).get(url)
				.set("Accept", "*/*");
			expect(res.status, url).toBe(404);
			expect(res.headers["content-type"], url).toMatch(/application\/json/);
			expect(res.body, url).toEqual(NOT_FOUND_BODY);
		}
	});

	it("a write to an unknown path or a static file gets the JSON 404 (it was 200 index.html)", async () => {
		for (const url of ["/admin/ban-wave", "/assets/app.js", "/index.html"]) {
			const res = await request(handler).post(url)
				.set("Accept", PAGE_LOAD);
			expect(res.status, url).toBe(404);
			expect(res.body, url).toEqual(NOT_FOUND_BODY);
		}
	});

	it("files that exist are served to any GET, whatever the Accept header", async () => {
		const script = await request(handler).get("/assets/app.js")
			.set("Accept", "*/*");
		expect(script.status).toBe(200);
		expect(script.headers["content-type"]).toMatch(/javascript/);
		const root = await request(handler).get("/");
		expect(root.status).toBe(200);
		expect(root.text).toBe(INDEX_HTML);
	});

	it("HEAD of a client route answers like the GET, without a body", async () => {
		const res = await request(handler).head("/login")
			.set("Accept", PAGE_LOAD);
		expect(res.status).toBe(200);
		expect(res.headers["content-type"]).toMatch(/text\/html/);
		expect(res.text ?? "").toBe("");
	});

	it("a page load of a missing file (with an extension) gets the not-found page with status 404", async () => {
		const res = await request(handler).get("/assets/missing.js")
			.set("Accept", PAGE_LOAD);
		expect(res.status).toBe(404);
		expect(res.headers["content-type"]).toMatch(/text\/html/);
		expect(res.text).toBe(INDEX_HTML);
	});

	it("API routes still win over the static files", async () => {
		const res = await request(handler).get("/health")
			.set("Accept", PAGE_LOAD);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
	});
});

describe("GET /beta (Batch 4, B-79)", () => {
	let handler: Handler;

	beforeAll(async () => {
		handler = await handlerOf(null);
	});

	it("redirects (302) to the map and keeps the deep-link query", async () => {
		const plain = await request(handler).get("/beta")
			.set("Accept", PAGE_LOAD);
		expect(plain.status).toBe(302);
		expect(plain.headers["location"]).toBe("/");
		const deepLink = await request(handler).get("/beta?lat=48.8494&lng=2.3516&zoom=17.5")
			.set("Accept", PAGE_LOAD);
		expect(deepLink.status).toBe(302);
		expect(deepLink.headers["location"]).toBe("/?lat=48.8494&lng=2.3516&zoom=17.5");
	});

	it("covers /beta/ and every path below it, and HEAD", async () => {
		for (const url of ["/beta/", "/beta/some/page?x=1", "/api/beta?x=1"]) {
			const res = await request(handler).get(url);
			expect(res.status, url).toBe(302);
			expect(res.headers["location"], url).toBe(url.includes("?") ? "/?x=1" : "/");
		}
		const head = await request(handler).head("/beta?x=1");
		expect(head.status).toBe(302);
		expect(head.headers["location"]).toBe("/?x=1");
	});

	it("never leaves the origin, and other paths that start with 'beta' are not redirected", async () => {
		const tricky = await request(handler).get("/beta?//evil.example/");
		expect(tricky.headers["location"]).toBe("/?//evil.example/");
		const other = await request(handler).get("/betamax");
		expect(other.status).toBe(404);
		expect(other.body).toEqual(NOT_FOUND_BODY);
	});
});
