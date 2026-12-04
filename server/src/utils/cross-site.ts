import { Request } from "@tinyhttp/app";

type HeaderReader = Pick<Request, "get">;

function header(req: HeaderReader, name: string): string | undefined {
	const value = req.get(name);
	return typeof value === "string" ? value : undefined;
}

/**
 * Cross-site detection for side-effect GETs (audit BUG-5): modern browsers
 * send Sec-Fetch-Site; older ones are judged by the Referer host. Requests
 * without either header (API clients, same-origin fetches) pass.
 */
export function isCrossSiteRequest(req: HeaderReader): boolean {
	const site = header(req, "sec-fetch-site");
	if (site) {
		return site === "cross-site";
	}
	const referer = header(req, "referer");
	if (!referer) {
		return false;
	}
	try {
		return new URL(referer).host !== header(req, "host");
	} catch {
		return false;
	}
}

const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

let externalOriginSource: string | undefined;
let externalOriginValue: string | null = null;

/** The origin of EXTERNAL_URL (the public address of the site), or null. */
function externalOrigin(): string | null {
	const raw = process.env["EXTERNAL_URL"] ?? "";
	if (raw !== externalOriginSource) {
		externalOriginSource = raw;
		try {
			externalOriginValue = raw === "" ? null : new URL(raw).origin;
		} catch {
			externalOriginValue = null;
		}
	}
	return externalOriginValue;
}

/**
 * True when `origin` is this site: the host the request was sent to, or
 * EXTERNAL_URL's origin. The scheme is not compared for the own host because
 * TLS ends at the proxy (Cloudflare, Caddy), so the process sees plain http.
 * "null" (sandboxed frames, file pages) is never this site.
 */
function isOwnOrigin(origin: string, host: string | undefined): boolean {
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		return false;
	}
	if (parsed.origin === "null") {
		return false;
	}
	if (host && parsed.host === host.toLowerCase()) {
		return true;
	}
	return parsed.origin === externalOrigin();
}

/**
 * The global CSRF rule for writes (audit X-21). A POST, PUT, PATCH or DELETE
 * is refused when the browser marks it as cross-site (Sec-Fetch-Site), or when
 * it carries an Origin that is neither this host nor EXTERNAL_URL's origin
 * (this also refuses other subdomains of the site). A request with neither
 * header passes: non-browser clients do not send them, and without a browser
 * there is no ambient cookie to abuse.
 */
export function isCrossSiteWrite(req: HeaderReader & { method?: string | undefined }): boolean {
	if (!WRITE_METHODS.has(req.method ?? "")) {
		return false;
	}
	if (header(req, "sec-fetch-site") === "cross-site") {
		return true;
	}
	const origin = header(req, "origin");
	if (origin === undefined) {
		return false;
	}
	return !isOwnOrigin(origin, header(req, "host"));
}
