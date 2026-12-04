// vibeplace template share service.
//
// Stores template share codes for the map's template tool. Same HTTP API as the
// Cloudflare Worker the tool was written for, with files instead of a bucket:
//
//   GET  /v1/challenge      page for the human check (shown in a frame)
//   POST /v1/share          { payload, identity, proof } -> { code }
//   GET  /v1/share/<code>   the payload as text
//
// It runs behind the stack's front proxy on the same address as the game, so the
// browser needs no cross-origin rules. No packages: Node.js only.
import { createHash, randomInt } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const gunzipAsync = promisify(gunzip);

const CODE_LENGTH = 10;
const MAX_PAYLOAD_CHARS = 48_000_000;
const MAX_BODY_BYTES = MAX_PAYLOAD_CHARS + 8192;
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SHORT_CODE = /^[A-Za-z0-9]{10}$/;
const PAYLOAD_CODE = /^OPTT1([GJ])\.([A-Za-z0-9_-]+)$/;
const SHARE_IDENTITY = /^[A-Za-z0-9_-]{43}$/;
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const SITEVERIFY_TIMEOUT_MS = 5000;
/** Proof sent by the challenge page when no human check is configured. */
const NO_CHECK_PROOF = "no-human-check-configured";

export function settings(env = process.env) {
	const siteKey = (env.TURNSTILE_SITE_KEY ?? "").trim();
	const secret = (env.TURNSTILE_SECRET_KEY ?? "").trim();
	return {
		dir: path.resolve(env.SHARE_DIR?.trim() || "data"),
		port: Number(env.SHARE_PORT) || 8787,
		// Both keys or no human check at all.
		turnstile: /^[A-Za-z0-9_-]+$/.test(siteKey) && secret !== "" ? { siteKey, secret } : null,
		// Extra sites that may use this service, besides the address it is reached under.
		extraOrigins: new Set((env.SHARE_ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean)),
		writeLimit: Number(env.SHARE_WRITES_PER_MINUTE) || 10,
		readLimit: Number(env.SHARE_READS_PER_MINUTE) || 120,
		// Disk guards: everything stored, and what one visitor address may store in a day.
		totalBytes: (Number(env.SHARE_MAX_TOTAL_MB) || 2048) * 1024 * 1024,
		dailyBytes: (Number(env.SHARE_MB_PER_DAY) || 100) * 1024 * 1024,
		siteverify: env.SHARE_SITEVERIFY_URL?.trim() || SITEVERIFY_URL
	};
}

class HttpError extends Error {
	constructor(status, message, headers = {}) {
		super(message);
		this.status = status;
		this.headers = headers;
	}
}

/** Fixed window per client address. */
function makeLimiter(limit, windowMs = 60_000) {
	const hits = new Map();
	return key => {
		const now = Date.now();
		if (hits.size > 50_000) hits.clear();
		const entry = hits.get(key);
		if (!entry || now - entry.start >= windowMs) {
			hits.set(key, { start: now, count: 1 });
			return false;
		}
		entry.count++;
		return entry.count > limit;
	};
}

/** The visitor's address as the front proxy reports it. */
function clientAddress(req) {
	// Only X-Real-IP counts: the front proxy sets it itself and drops what a visitor sent
	// (docker/Caddyfile). Without a front proxy the connection's own address is used.
	const real = req.headers["x-real-ip"];
	if (typeof real === "string" && /^[0-9a-f.:]{2,45}$/i.test(real)) return real;
	return req.socket.remoteAddress ?? "unknown";
}

/** Bytes per key in a time window. `over(key, bytes)` is true when adding them would pass the limit. */
function makeByteQuota(limit, windowMs) {
	const used = new Map();
	const entryFor = key => {
		const now = Date.now();
		if (used.size > 50_000) used.clear();
		let entry = used.get(key);
		if (!entry || now - entry.start >= windowMs) {
			entry = { start: now, bytes: 0 };
			used.set(key, entry);
		}
		return entry;
	};
	return {
		over: (key, bytes) => entryFor(key).bytes + bytes > limit,
		add: (key, bytes) => { entryFor(key).bytes += bytes; }
	};
}

/** Bytes of every stored share. */
async function storedBytes(dir) {
	let total = 0;
	let entries = [];
	try {
		entries = await readdir(path.join(dir, "shares"), { recursive: true, withFileTypes: true });
	} catch {
		return 0;
	}
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		try {
			total += (await stat(path.join(entry.parentPath ?? entry.path, entry.name))).size;
		} catch {
			// removed meanwhile
		}
	}
	return total;
}

/** True when `origin` is the address this request was sent to, or a listed extra site. */
function originAllowed(origin, req, config) {
	if (typeof origin !== "string") return false;
	if (config.extraOrigins.has(origin)) return true;
	try {
		return new URL(origin).host === String(req.headers.host ?? "").toLowerCase();
	} catch {
		return false;
	}
}

function cors(req, config) {
	const origin = req.headers.origin;
	if (!originAllowed(origin, req, config)) return {};
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, X-Share-Proof",
		"Access-Control-Max-Age": "86400",
		"Vary": "Origin"
	};
}

function send(req, res, config, status, body, headers = {}) {
	const text = typeof body === "string" ? body : JSON.stringify(body);
	res.writeHead(status, {
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "no-store",
		"Content-Type": typeof body === "string" ? "text/plain; charset=UTF-8" : "application/json; charset=UTF-8",
		...cors(req, config),
		...headers
	});
	res.end(text);
}

function readBody(req, limit) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		req.on("data", chunk => {
			total += chunk.length;
			if (total > limit) {
				reject(new HttpError(413, "Share payload is too large."));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

const finite = value => typeof value === "number" && Number.isFinite(value);
const absentOr = (value, check) => value === undefined || value === null || check(value);

/** Why a share payload is not acceptable, or null when it is. */
export async function payloadProblem(payload) {
	const match = PAYLOAD_CODE.exec(payload);
	if (!match) return "not a share code";
	let data;
	try {
		let bytes = Buffer.from(match[2], "base64url");
		if (match[1] === "G") bytes = await gunzipAsync(bytes, { maxOutputLength: MAX_JSON_BYTES });
		else if (bytes.length > MAX_JSON_BYTES) return "too large";
		data = JSON.parse(bytes.toString("utf8"));
	} catch {
		return "not readable";
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) return "not an object";
	if (![1, 2, 3].includes(data.v)) return "unknown version";
	if (typeof data.d !== "string" || !/^data:image\/[a-z0-9.+-]{1,40};base64,/i.test(data.d)) return "no template image";
	if (!absentOr(data.r, r => typeof r === "string" && /^data:image\/png;base64,/i.test(r))) return "bad preview";
	if (!absentOr(data.n, n => typeof n === "string" && n.length <= 1000)) return "bad name";
	if (!absentOr(data.w, w => finite(w) && w > 0 && w <= 65535) || !absentOr(data.h, h => finite(h) && h > 0 && h <= 65535)) return "bad size";
	if (!absentOr(data.o, finite)) return "bad opacity";
	if (!absentOr(data.a, a => typeof a === "boolean")) return "bad ratio flag";
	if (!absentOr(data.x, x => Array.isArray(x) && x.length <= 256 && x.every(i => Number.isInteger(i) && i >= 0 && i <= 255))) return "bad colours";
	if (!absentOr(data.p, p => Array.isArray(p) && p.length === 2 && p.every(finite))) return "bad position";
	return null;
}

function randomCode() {
	let code = "";
	for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
	return code;
}

/** Files: shares/<2 chars>/<code>.txt and index/<2 chars>/<identity>.txt (the code of that upload). */
function store(dir) {
	const sharePath = code => path.join(dir, "shares", code.slice(0, 2), `${code}.txt`);
	const indexPath = identity => path.join(dir, "index", identity.slice(0, 2), `${identity}.txt`);
	const read = async file => {
		try {
			return await readFile(file, "utf8");
		} catch {
			return null;
		}
	};
	const exists = async file => {
		try {
			await stat(file);
			return true;
		} catch {
			return false;
		}
	};
	const writeAtomic = async (file, text) => {
		await mkdir(path.dirname(file), { recursive: true });
		const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
		await writeFile(temporary, text);
		await rename(temporary, file);
	};
	return {
		get: code => read(sharePath(code)),
		has: code => exists(sharePath(code)),
		put: (code, payload) => writeAtomic(sharePath(code), payload),
		indexed: identity => read(indexPath(identity)),
		index: (identity, code) => writeAtomic(indexPath(identity), code)
	};
}

function challengePage(config, embedder) {
	const target = JSON.stringify(embedder);
	const style = "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#10161c;color:#eef3f8;font:13px system-ui,sans-serif}main{display:grid;gap:10px;justify-items:center;padding:18px;text-align:center}</style>";
	const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${style}`;
	if (!config.turnstile) {
		return `${head}<main><span>Preparing share…</span></main><script>parent.postMessage({type:"openplace-template-share-proof",token:${JSON.stringify(NO_CHECK_PROOF)}},${target})</script>`;
	}
	return `${head}<main><span>Verifying share request…</span><div class="cf-turnstile" data-sitekey="${config.turnstile.siteKey}" data-callback="complete" data-error-callback="failed" data-expired-callback="failed"></div></main><script>const target=${target};function complete(token){parent.postMessage({type:"openplace-template-share-proof",token},target)}function failed(){parent.postMessage({type:"openplace-template-share-error",message:"Verification failed. Please try again."},target)}</script><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}

/** The page that shows the challenge frame: the Referer when it is an allowed site, else this address. */
function embedderOrigin(req, config) {
	try {
		const origin = new URL(req.headers.referer ?? "").origin;
		if (originAllowed(origin, req, config)) return origin;
	} catch {
		// no or malformed Referer
	}
	const scheme = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
	return `${scheme}://${req.headers.host}`;
}

async function humanCheckPassed(req, config, proof) {
	if (!config.turnstile) return true;
	if (typeof proof !== "string" || proof.length < 20 || proof.length > 4096) return false;
	const form = new URLSearchParams({ secret: config.turnstile.secret, response: proof });
	let response;
	try {
		response = await fetch(config.siteverify, { method: "POST", body: form, signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS) });
	} catch {
		throw new HttpError(503, "Share verification is unavailable. Please try again later.");
	}
	if (!response.ok) throw new HttpError(503, "Share verification is unavailable. Please try again later.");
	const result = await response.json();
	// The token must come from the widget on this site, not from another site that uses the same key.
	return result?.success === true && (typeof result.hostname !== "string" || result.hostname === String(req.headers.host ?? "").split(":")[0]);
}

export function createShareServer(config = settings()) {
	const shares = store(config.dir);
	const tooManyWrites = makeLimiter(config.writeLimit);
	const tooManyReads = makeLimiter(config.readLimit);
	const daily = makeByteQuota(config.dailyBytes, 24 * 60 * 60 * 1000);
	// Counted once at the first upload, then kept up to date.
	let stored = null;

	async function createShare(req, res) {
		if (!originAllowed(req.headers.origin, req, config)) throw new HttpError(403, "Origin not allowed.");
		const client = clientAddress(req);
		if (tooManyWrites(client)) throw new HttpError(429, "Too many share requests. Please wait a minute.", { "Retry-After": "60" });
		const length = Number(req.headers["content-length"]);
		if (req.headers["content-length"] === undefined) throw new HttpError(411, "Content-Length is required.");
		if (!Number.isSafeInteger(length) || length < 0) throw new HttpError(400, "Content-Length is invalid.");
		if (length > MAX_BODY_BYTES) throw new HttpError(413, "Share payload is too large.");
		const text = await readBody(req, MAX_BODY_BYTES);
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			throw new HttpError(400, "Request body must be valid JSON.");
		}
		const payload = body?.payload;
		const identity = body?.identity;
		if (typeof payload !== "string" || payload.length > MAX_PAYLOAD_CHARS || !PAYLOAD_CODE.test(payload)) throw new HttpError(400, "Share payload is invalid.");
		if (typeof identity !== "string" || !SHARE_IDENTITY.test(identity)) throw new HttpError(400, "Share identity is invalid.");
		if (!await humanCheckPassed(req, config, req.headers["x-share-proof"] ?? body?.proof)) throw new HttpError(403, "Share verification failed.");
		const problem = await payloadProblem(payload);
		if (problem) throw new HttpError(400, `Share payload is invalid (${problem}).`);

		// The identity is computed by the client: reuse its code only when the stored text is the same.
		const known = (await shares.indexed(identity))?.trim();
		if (known && SHORT_CODE.test(known) && await shares.get(known) === payload) {
			return send(req, res, config, 200, { code: known, reused: true });
		}
		if (daily.over(client, payload.length)) throw new HttpError(429, "Share limit for today reached. Please try again tomorrow.", { "Retry-After": "3600" });
		stored ??= await storedBytes(config.dir);
		if (stored + payload.length > config.totalBytes) throw new HttpError(507, "The share storage of this site is full.");
		for (let attempt = 0; attempt < 8; attempt++) {
			const code = randomCode();
			if (await shares.has(code)) continue;
			await shares.put(code, payload);
			await shares.index(identity, code);
			stored += payload.length;
			daily.add(client, payload.length);
			console.log(`[share] ${code} stored, ${payload.length} characters, sha256 ${createHash("sha256").update(payload).digest("hex").slice(0, 12)}`);
			return send(req, res, config, 201, { code, reused: false });
		}
		throw new HttpError(503, "Could not allocate a share code. Please try again.");
	}

	async function route(req, res) {
		const url = new URL(req.url ?? "/", "http://share");
		const origin = req.headers.origin;
		// A request of the page itself carries no Origin on GET; any Origin that is sent must be allowed.
		const allowed = origin === undefined || originAllowed(origin, req, config);
		if (req.method === "OPTIONS") {
			if (!originAllowed(origin, req, config)) throw new HttpError(403, "Origin not allowed.");
			res.writeHead(204, { "X-Content-Type-Options": "nosniff", ...cors(req, config) });
			return res.end();
		}
		if (req.method === "GET" && url.pathname === "/v1/health") return send(req, res, config, 200, { service: "vibeplace template sharing", humanCheck: config.turnstile !== null });
		if (req.method === "GET" && url.pathname === "/v1/challenge") {
			res.writeHead(200, {
				"X-Content-Type-Options": "nosniff",
				"Content-Type": "text/html; charset=UTF-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy": `default-src 'self'; script-src 'self' https://challenges.cloudflare.com 'unsafe-inline'; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com; img-src https://challenges.cloudflare.com data:; style-src 'unsafe-inline'; frame-ancestors 'self' ${[...config.extraOrigins].join(" ")}`.trim()
			});
			return res.end(challengePage(config, embedderOrigin(req, config)));
		}
		if (req.method === "POST" && url.pathname === "/v1/share") return await createShare(req, res);
		const match = /^\/v1\/share\/([A-Za-z0-9]{10})$/.exec(url.pathname);
		if (req.method === "GET" && match) {
			if (!allowed) throw new HttpError(403, "Origin not allowed.");
			if (tooManyReads(clientAddress(req))) throw new HttpError(429, "Too many requests. Please wait a minute.", { "Retry-After": "60" });
			const payload = await shares.get(match[1]);
			if (payload === null) throw new HttpError(404, "Share code not found.");
			return send(req, res, config, 200, payload);
		}
		throw new HttpError(404, "Not found.");
	}

	return createServer((req, res) => {
		route(req, res).catch(error => {
			if (res.headersSent) return res.destroy();
			if (error instanceof HttpError) return send(req, res, config, error.status, { error: error.message }, error.headers);
			console.error("[share] error", error);
			return send(req, res, config, 500, { error: "The sharing service had an internal error. Please try again later." });
		});
	});
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("server.mjs")) {
	const config = settings();
	await mkdir(config.dir, { recursive: true });
	const server = createShareServer(config);
	server.listen(config.port, () => console.log(`[share] listening on ${config.port}, human check ${config.turnstile ? "on" : "off"}, files in ${config.dir}`));
	for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
}
