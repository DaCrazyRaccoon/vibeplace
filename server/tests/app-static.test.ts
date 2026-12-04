import { mkdtemp, rm, stat, writeFile, mkdir, readFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MIN_BYTES, precompress } from "../scripts/precompress-static.js";

/*
 * Static SPA serving (audit P-47): pre-compressed .br/.gz copies written by
 * scripts/precompress-static.ts, weak ETags and 304 answers that keep the
 * caching rules of the files they stand for.
 */

const IMMUTABLE = "public, max-age=31536000, immutable";
const PAGE = "public, max-age=300, s-maxage=300, stale-while-revalidate=300, stale-if-error=300";

let dir: string;
const js = `export const words = ${JSON.stringify(Array.from({ length: 400 }, (_, i) => `word${i % 37}`))};\n`;
const html = `<!doctype html><html><head><title>openplace</title></head><body>${"<div class=\"x\">openplace</div>".repeat(80)}</body></html>`;

async function exists(file: string): Promise<boolean> {
	return access(file).then(() => true, () => false);
}

/** The body bytes (superagent decodes gzip and Brotli itself). */
function binary(res: request.Response): Buffer {
	return Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text ?? "");
}

/** Collects the body as bytes (superagent's parser signature). */
function rawParser(res: request.Response, done: (error: Error | null, body: unknown) => void): void {
	const stream = res as unknown as NodeJS.ReadableStream;
	const chunks: Buffer[] = [];
	stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
	stream.on("end", () => done(null, Buffer.concat(chunks)));
}

beforeAll(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "openplace-static-"));
	await mkdir(path.join(dir, "assets"));
	await writeFile(path.join(dir, "index.html"), html);
	await writeFile(path.join(dir, "assets", "app-abc123.js"), js);
	await writeFile(path.join(dir, "assets", "tiny-abc123.css"), "body{margin:0}");
	await writeFile(path.join(dir, "assets", "logo-abc123.png"), Buffer.alloc(4096, 7));
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("scripts/precompress-static.ts", () => {
	it("writes smaller .br and .gz copies of text files of at least 1 KB in assets/, and only of those", async () => {
		const result = await precompress(dir);
		expect(result).toMatchObject({ files: 1, written: 1, removed: 0 });
		for (const name of ["assets/app-abc123.js"]) {
			const source = await readFile(path.join(dir, name));
			const br = await readFile(path.join(dir, `${name}.br`));
			const gz = await readFile(path.join(dir, `${name}.gz`));
			expect(brotliDecompressSync(br).equals(source)).toBe(true);
			expect(gunzipSync(gz).equals(source)).toBe(true);
			expect(br.length).toBeLessThan(source.length);
		}
		expect((await stat(path.join(dir, "assets", "tiny-abc123.css"))).size).toBeLessThan(MIN_BYTES);
		expect(await exists(path.join(dir, "assets", "tiny-abc123.css.br"))).toBe(false);
		expect(await exists(path.join(dir, "assets", "logo-abc123.png.br"))).toBe(false);
		// A file with a fixed name gets no copy: an in-place update without a
		// new run must never be hidden behind an old copy.
		expect(await exists(path.join(dir, "index.html.br"))).toBe(false);
		expect(await exists(path.join(dir, "index.html.gz"))).toBe(false);
	});

	it("removes copies whose file is gone, too small now or outside assets/, and compresses changed files again", async () => {
		await writeFile(path.join(dir, "assets", "old-0000.js.br"), "stale");
		await writeFile(path.join(dir, "assets", "tiny-abc123.css.gz"), "stale");
		await writeFile(path.join(dir, "index.html.br"), "stale");
		const result = await precompress(dir);
		expect(result.removed).toBe(2);
		expect(await exists(path.join(dir, "assets", "old-0000.js.br"))).toBe(false);
		expect(await exists(path.join(dir, "assets", "tiny-abc123.css.gz"))).toBe(false);
		expect(await exists(path.join(dir, "index.html.br"))).toBe(false);
		// Every run compresses again: a copy never outlives a change of its file.
		expect(brotliDecompressSync(await readFile(path.join(dir, "assets", "app-abc123.js.br"))).toString()).toBe(js);
	});
});

describe("static serving in production mode", () => {
	let handler: Parameters<typeof request>[0];
	let previousEnv: string | undefined;

	beforeAll(async () => {
		await precompress(dir);
		previousEnv = process.env["NODE_ENV"];
		process.env["NODE_ENV"] = "production";
		try {
			handler = (await createApp({ staticDir: dir })).attach as Parameters<typeof request>[0];
		} finally {
			process.env["NODE_ENV"] = previousEnv;
		}
	});

	it("sends the Brotli copy to a browser that accepts it, the gzip copy otherwise, the file without either", async () => {
		const br = await request(handler).get("/assets/app-abc123.js").set("Accept-Encoding", "gzip, deflate, br").buffer(true).parse(rawParser);
		expect(br.status).toBe(200);
		expect(br.headers["content-encoding"]).toBe("br");
		expect(br.headers["vary"]).toBe("Accept-Encoding");
		expect(br.headers["content-type"]).toMatch(/javascript/);
		expect(br.headers["cache-control"]).toBe(IMMUTABLE);
		expect(br.headers["etag"]).toMatch(/^W\/"/);
		expect(binary(br).toString()).toBe(js);
		expect(Number(br.headers["content-length"])).toBe((await stat(path.join(dir, "assets", "app-abc123.js.br"))).size);

		const gz = await request(handler).get("/assets/app-abc123.js").set("Accept-Encoding", "gzip").buffer(true).parse(rawParser);
		expect(gz.headers["content-encoding"]).toBe("gzip");
		expect(binary(gz).toString()).toBe(js);
		expect(Number(gz.headers["content-length"])).toBe((await stat(path.join(dir, "assets", "app-abc123.js.gz"))).size);

		const plain = await request(handler).get("/assets/app-abc123.js").set("Accept-Encoding", "identity").buffer(true).parse(rawParser);
		expect(plain.headers["content-encoding"]).toBeUndefined();
		expect(binary(plain).toString()).toBe(js);
		expect(Number(plain.headers["content-length"])).toBe(Buffer.byteLength(js));
	});

	it("answers a matching ETag with 304 and the same caching rules as the 200", async () => {
		const first = await request(handler).get("/assets/app-abc123.js").set("Accept-Encoding", "br");
		const again = await request(handler).get("/assets/app-abc123.js").set("Accept-Encoding", "br").set("If-None-Match", first.headers["etag"]!);
		expect(again.status).toBe(304);
		expect(again.headers["cache-control"]).toBe(IMMUTABLE);

		const page = await request(handler).get("/store").set("Accept", "text/html").set("Accept-Encoding", "br");
		expect(page.status).toBe(200);
		expect(page.headers["content-encoding"]).toBeUndefined();
		expect(page.headers["cache-control"]).toBe(PAGE);
		const revalidated = await request(handler).get("/store").set("Accept", "text/html").set("Accept-Encoding", "br").set("If-None-Match", page.headers["etag"]!);
		expect(revalidated.status).toBe(304);
		expect(revalidated.headers["cache-control"]).toBe(PAGE);

		// Another ETag gets the file.
		const changed = await request(handler).get("/assets/app-abc123.js").set("If-None-Match", "W/\"0-0\"");
		expect(changed.status).toBe(200);
		expect(changed.headers["cache-control"]).toBe(IMMUTABLE);
	});

	it("a missing file still gets the JSON 404 with the app-wide private header", async () => {
		const res = await request(handler).get("/assets/missing-000.js").set("If-None-Match", "W/\"1-1\"");
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
		expect(res.headers["cache-control"]).toBe("private, must-revalidate");
	});
});
