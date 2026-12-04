// node --test share/test.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { createShareServer, payloadProblem, settings } from "./server.mjs";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const payloadOf = (data, gzip = true) => {
	const json = Buffer.from(JSON.stringify(data));
	return `OPTT1${gzip ? "G" : "J"}.${(gzip ? gzipSync(json) : json).toString("base64url")}`;
};
const GOOD = payloadOf({ v: 3, d: PNG, n: "test", w: 10, h: 10 });
const IDENTITY = "a".repeat(43);

let dir;
let server;
let base;
const start = async env => {
	const instance = createShareServer(settings({ SHARE_DIR: dir, ...env }));
	await new Promise(resolve => instance.listen(0, "127.0.0.1", resolve));
	return instance;
};
const post = (body, headers = {}, at = base) => fetch(`${at}/v1/share`, {
	method: "POST",
	headers: { "Content-Type": "application/json", Origin: at, ...headers },
	body: JSON.stringify(body)
});

before(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "vp-share-"));
	server = await start({});
	base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
	server.close();
	await rm(dir, { recursive: true, force: true });
});

test("payload checks", async () => {
	assert.equal(await payloadProblem(GOOD), null);
	assert.equal(await payloadProblem(payloadOf({ v: 3, d: PNG }, false)), null);
	assert.equal(await payloadProblem("hello"), "not a share code");
	assert.equal(await payloadProblem(payloadOf({ v: 9, d: PNG })), "unknown version");
	assert.equal(await payloadProblem(payloadOf({ v: 3, d: "javascript:alert(1)" })), "no template image");
	assert.equal(await payloadProblem("OPTT1G.AAAA"), "not readable");
});

test("store, reuse and read a share", async () => {
	const created = await post({ payload: GOOD, identity: IDENTITY, proof: "x" });
	assert.equal(created.status, 201);
	const { code } = await created.json();
	assert.match(code, /^[A-Za-z0-9]{10}$/);

	const again = await post({ payload: GOOD, identity: IDENTITY, proof: "x" });
	assert.deepEqual(await again.json(), { code, reused: true });

	// The same identity with other content gets a new code: the old one is not overwritten.
	const other = await post({ payload: payloadOf({ v: 3, d: PNG, n: "other" }), identity: IDENTITY, proof: "x" });
	assert.equal(other.status, 201);
	assert.notEqual((await other.json()).code, code);

	const read = await fetch(`${base}/v1/share/${code}`);
	assert.equal(read.status, 200);
	assert.equal(await read.text(), GOOD);
	assert.equal((await fetch(`${base}/v1/share/AAAAAAAAAA`)).status, 404);
});

test("refuses other sites, bad input and path tricks", async () => {
	assert.equal((await post({ payload: GOOD, identity: IDENTITY }, { Origin: "https://evil.example" })).status, 403);
	assert.equal((await fetch(`${base}/v1/share/AAAAAAAAAA`, { headers: { Origin: "https://evil.example" } })).status, 403);
	assert.equal((await post({ payload: "nope", identity: IDENTITY })).status, 400);
	assert.equal((await post({ payload: GOOD, identity: "../../etc/passwd" })).status, 400);
	assert.equal((await fetch(`${base}/v1/share/..%2F..%2Fx`)).status, 404);
	assert.equal((await fetch(`${base}/anything`)).status, 404);
});

test("challenge page without a human check sends the proof at once", async () => {
	const page = await fetch(`${base}/v1/challenge`, { headers: { Referer: `${base}/` } });
	const html = await page.text();
	assert.match(html, /openplace-template-share-proof/);
	assert.ok(html.includes(JSON.stringify(base)));
	assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'self'/);
});

test("write limit", async () => {
	const limited = await start({ SHARE_WRITES_PER_MINUTE: "2" });
	const at = `http://127.0.0.1:${limited.address().port}`;
	const statuses = [];
	for (let i = 0; i < 3; i++) statuses.push((await post({ payload: GOOD, identity: IDENTITY }, {}, at)).status);
	limited.close();
	assert.deepEqual(statuses.map(status => status === 429), [false, false, true]);
});

test("with a human check, a share needs a valid proof", async () => {
	const { createServer } = await import("node:http");
	const verifier = createServer((req, res) => {
		let body = "";
		req.on("data", chunk => body += chunk);
		req.on("end", () => {
			res.setHeader("Content-Type", "application/json");
			res.end(JSON.stringify({ success: new URLSearchParams(body).get("response") === "good-proof-0123456789", hostname: "127.0.0.1" }));
		});
	});
	await new Promise(resolve => verifier.listen(0, "127.0.0.1", resolve));
	const checked = await start({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret", SHARE_SITEVERIFY_URL: `http://127.0.0.1:${verifier.address().port}/` });
	const at = `http://127.0.0.1:${checked.address().port}`;
	assert.equal((await post({ payload: GOOD, identity: "b".repeat(43), proof: "bad-proof-0123456789012" }, {}, at)).status, 403);
	assert.equal((await post({ payload: GOOD, identity: "b".repeat(43) }, {}, at)).status, 403);
	assert.equal((await post({ payload: GOOD, identity: "b".repeat(43), proof: "good-proof-0123456789" }, {}, at)).status, 201);
	assert.match(await (await fetch(`${at}/v1/challenge`)).text(), /cf-turnstile/);
	checked.close();
	verifier.close();
});

test("a visitor's own address headers do not reset the limits", async () => {
	const limited = await start({ SHARE_WRITES_PER_MINUTE: "2" });
	const at = `http://127.0.0.1:${limited.address().port}`;
	try {
		const statuses = [];
		for (let i = 0; i < 4; i++) {
			const body = { payload: payloadOf({ v: 3, d: PNG, n: `spoof ${i}` }), identity: String(i).repeat(43), proof: "x" };
			statuses.push((await post(body, { "X-Forwarded-For": `10.9.9.${i}`, "CF-Connecting-IP": `10.8.8.${i}` }, at)).status);
		}
		assert.deepEqual(statuses, [201, 201, 429, 429]);
		// The header the front proxy writes does count.
		const other = { payload: payloadOf({ v: 3, d: PNG, n: "other" }), identity: "z".repeat(43), proof: "x" };
		assert.equal((await post(other, { "X-Real-IP": "203.0.113.7" }, at)).status, 201);
	} finally {
		limited.close();
	}
});

test("storage limits", async () => {
	const small = await start({ SHARE_MAX_TOTAL_MB: "0.000001" });
	const at = `http://127.0.0.1:${small.address().port}`;
	try {
		const full = await post({ payload: payloadOf({ v: 3, d: PNG, n: "full" }), identity: "f".repeat(43), proof: "x" }, {}, at);
		assert.equal(full.status, 507);
	} finally {
		small.close();
	}
	const perDay = await start({ SHARE_MB_PER_DAY: "0.0003" });
	const day = `http://127.0.0.1:${perDay.address().port}`;
	try {
		const statuses = [];
		for (let i = 0; i < 6; i++) {
			statuses.push((await post({ payload: payloadOf({ v: 3, d: PNG, n: `day ${i}` }), identity: String(i).repeat(43), proof: "x" }, {}, day)).status);
		}
		assert.equal(statuses[0], 201);
		assert.equal(statuses[5], 429);
	} finally {
		perDay.close();
	}
});
