import { App, Request, Response } from "@tinyhttp/app";
import { cookieParser } from "@tinyhttp/cookie-parser";
import fs from "fs/promises";
import { ServerResponse } from "http";
import { json } from "milliparsec";
import sirv from "sirv";
import admin from "./routes/admin.js";
import alliance from "./routes/alliance.js";
import antibot from "./routes/antibot.js";
import appeal from "./routes/appeal.js";
import archive from "./routes/archive.js";
import gameEvent from "./routes/game-event.js";
import eventExtra from "./routes/event-extra.js";
import live from "./routes/live.js";
import auth from "./routes/auth.js";
import autocomplete from "./routes/autocomplete.js";
import activity from "./routes/activity.js";
import rollback from "./routes/rollback.js";
import bot from "./routes/bot.js";
import botStaff from "./routes/bot-staff.js";
import maintenance from "./routes/maintenance.js";
import challenge from "./routes/challenge.js";
import checkrobots from "./routes/checkrobots.js";
import deck from "./routes/deck.js";
import discord from "./routes/discord.js";
import favoriteLocation from "./routes/favorite-location.js";
import health from "./routes/health.js";
import heatmap from "./routes/heatmap.js";
import publicApi from "./routes/public-api.js";
import restoreRequest from "./routes/restore-request.js";
import ticketMessage from "./routes/ticket-message.js";
import discordTicket from "./routes/discord-ticket.js";
import status from "./routes/status.js";
import leaderboard from "./routes/leaderboard.js";
import linkPreview, { linkPreviewPages } from "./routes/link-preview.js";
import me from "./routes/me.js";
import moderator from "./routes/moderator.js";
import notification from "./routes/notification.js";
import palette from "./routes/palette.js";
import payment from "./routes/payment.js";
import pixel from "./routes/pixel.js";
import reportUser from "./routes/report-user.js";
import store from "./routes/store.js";
import userTemplates from "./routes/user-templates.js";
import users from "./routes/users.js";
import link from "./routes/link.js";
import siteConfig from "./routes/site-config.js";
import templateRestore from "./routes/template-restore.js";
import { TEMPLATE_BODY_LIMIT } from "./services/user-templates.js";
import { isCrossSiteWrite } from "./utils/cross-site.js";

/**
 * JSON / text body limit for every route (audit X-6; it was 50 MB). The
 * largest legitimate body is a paint of MAX_PIXELS_PER_REQUEST (10,000)
 * pixels, about 110-250 KB; pictures and report images are multipart and have
 * their own multer limits.
 */
export const JSON_BODY_LIMIT = 1024 * 1024;

/**
 * The two routes with a larger JSON body: a saved template carries its
 * picture as a data URL (routes/user-templates.ts). `/api` is the prefix of
 * frontend2, removed after the body is read.
 */
const TEMPLATE_WRITE_PATH = /^(?:\/api)?\/me\/templates(?:\/\d+)?\/?$/;
function takesTemplateBody(req: Request): boolean {
	return (req.method === "POST" || req.method === "PUT") && TEMPLATE_WRITE_PATH.test(req.path);
}

/** Share service of the template overlay (app/public/template-overlay.js). */
const TEMPLATE_SHARE_ORIGIN = "https://share.example.invalid";
/** Map hosts of the SPA (app/src/map/constants.ts): OpenFreeMap styles and tiles, Google satellite tiles. */
const MAP_TILE_ORIGINS = "https://tiles.openfreemap.org https://mt1.google.com";
/** Cloudflare Turnstile, the human check at signup, login and paint step-up (services/antibot.ts). */
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * Content-Security-Policy, sent in REPORT-ONLY mode (audit X-26): browsers
 * report violations in the console and enforce nothing, so the policy can be
 * checked against the SPA and the overlay before it is enforced.
 */
export const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	`img-src 'self' data: blob: ${MAP_TILE_ORIGINS}`,
	`connect-src 'self' ${MAP_TILE_ORIGINS} ${TEMPLATE_SHARE_ORIGIN}`,
	`script-src 'self' ${TURNSTILE_ORIGIN}`,
	`frame-src ${TEMPLATE_SHARE_ORIGIN} ${TURNSTILE_ORIGIN}`,
	"style-src 'self' 'unsafe-inline'",
	"worker-src 'self' blob:",
	"font-src 'self' data:",
	"frame-ancestors 'self'"
].join("; ");

/** The SPA page that other sites may put in an iframe (see the headers below). */
export const EMBED_PATH = "/embed";
export const EMBED_CONTENT_SECURITY_POLICY = CONTENT_SECURITY_POLICY.replace("frame-ancestors 'self'", "frame-ancestors *");

export interface CreateAppOptions {
	/** Directory of the built SPA to serve statically; `null` skips static serving (tests). */
	staticDir?: string | null;
}

/** The JSON answer for a path no route serves (audit B-47). */
export const NOT_FOUND_BODY = { error: "Not Found", status: 404 } as const;

/**
 * True for a browser page load: its Accept header names text/html. The SPA's
 * own fetch calls send no such header (the default is any type), so an
 * unknown API path gets JSON instead of the app shell (audit B-47). Same test
 * as routes/admin.ts.
 */
function acceptsHtml(req: Request): boolean {
	return ((req.get("accept") as string | undefined) ?? "").includes("text/html");
}

/**
 * True when the request path has the legacy `/api` prefix of frontend2:
 * exactly `/api` or `/api/…`, never `/apiary` (audit B-31).
 */
function hasApiPrefix(path: string): boolean {
	return path === "/api" || path.startsWith("/api/");
}

/**
 * Builds the HTTP app: middleware chain, every route module and (by default)
 * the static SPA. Listening and the background schedulers stay in index.ts so
 * tests can drive the app in-process without opening a port.
 */
export async function createApp(options: CreateAppOptions = {}): Promise<App> {
	const staticDir = options.staticDir === undefined ? "./frontend" : options.staticDir;
	const isDev = process.env["NODE_ENV"] !== "production";
	
	// SPA build ships index.html only; legacy builds ship a dedicated 404.html.
	const noMatchPage = staticDir === null
		? "<h1>Not Found</h1>"
		: await fs.readFile(`${staticDir}/404.html`, "utf8")
			.catch(() => fs.readFile(`${staticDir}/index.html`, "utf8"));
	
	const app = new App({
		settings: {
			networkExtensions: true,
			xPoweredBy: false
		},
	
		// Only a page load gets the HTML not-found page. Every other request
		// (fetch calls, other methods, scripts) gets JSON, so a client never
		// reads an HTML page as an API answer (audit B-47). HEAD runs as GET
		// (see below).
		noMatchHandler: async (req, res) => {
			if (req.method === "GET" && acceptsHtml(req)) {
				return res.status(404)
					.set("Content-Type", "text/html")
					.send(noMatchPage);
			}
			return res.status(404)
				.json(NOT_FOUND_BODY);
		}
	});

	// HEAD runs the GET route (audit X-22). tinyhttp matches a HEAD request
	// against routes of EVERY method, so HEAD /auth/logout used to run the
	// POST handler. Node already sends no body for a HEAD request: it decides
	// that from the method it received, before this rewrite.
	const route = app.attach;
	app.attach = (req, res, next) => {
		if (req.method === "HEAD") {
			req.method = "GET";
		}
		return route(req, res, next);
	};

	// Client address. The proxy headers are trusted by default because the
	// server runs behind Cloudflare/Caddy; set TRUST_PROXY_HEADERS=false when
	// the process is reachable directly (audit BUG-12). Either way the origin
	// must be locked to the proxy, see DEPLOYMENT.md (frontend repository).
	// TRUST_PROXY_HEADERS=cloudflare: only cf-connecting-ip (set by the
	// Cloudflare edge, which overwrites a client's own value). x-forwarded-for
	// is then ignored: its leftmost entry is client-controlled (audit 2026-12 #6).
	const proxyMode = process.env["TRUST_PROXY_HEADERS"];
	const trustProxyHeaders = proxyMode !== "false";
	const cloudflareOnly = proxyMode === "cloudflare";
	app.use((req, _res, next) => {
		// Ensure req.ip is always a valid IP address
		const forwarded = !trustProxyHeaders
			? undefined
			: (cloudflareOnly
					? req.get("cf-connecting-ip") as string | undefined
					: (req.get("cf-connecting-ip") as string ?? req.get("x-forwarded-for") as string));
		let ip = forwarded ??
		         req.connection?.remoteAddress ??
		         req.ip ??
		         "127.0.0.1";
	
		// Clean up IP address (remove port, handle multiple IPs)
		if (ip && ip.includes(",")) {
			ip = ip.split(",")[0]?.trim() ?? "";
		}
		if (ip && ip.includes(":")) {
			const parts = ip.split(":");
			ip = parts.length > 2
				? parts.join(":") // IPv6
				: parts[0] ?? ""; // IPv4 with port
		}
	
		// Validate IP format
		if (!ip || ip.length < 7 || (!ip.includes(".") && !ip.includes(":"))) {
			ip = "127.0.0.1";
		}
	
		req.ip = ip;
		next?.();
	});
	
	app.use(cookieParser());
	
	const jsonMiddleware = json({
		payloadLimit: JSON_BODY_LIMIT
	});
	const templateJsonMiddleware = json({
		payloadLimit: TEMPLATE_BODY_LIMIT
	});

	// Baseline security headers (audit BUG-12a). HSTS only where TLS is
	// terminated for real. The CSP is report-only (audit X-26) until the map
	// tiles and the template overlay are checked against it.
	app.use((req, res, next) => {
		// The live view for other sites' iframes (/embed, the SPA's EmbedPage)
		// is the one page any site may frame. It shows public pixels only, and
		// a framed page gets no session cookie (SameSite=Lax).
		const embed = req.path === EMBED_PATH;
		res.set("cache-control", "private, must-revalidate");
		res.set("x-content-type-options", "nosniff");
		if (!embed) res.set("x-frame-options", "SAMEORIGIN");
		res.set("referrer-policy", "strict-origin-when-cross-origin");
		res.set("content-security-policy-report-only", embed ? EMBED_CONTENT_SECURITY_POLICY : CONTENT_SECURITY_POLICY);
		if (!isDev) {
			res.set("strict-transport-security", "max-age=31536000");
		}
		next?.();
	});

	// Cross-site writes are refused before the body is read (audit X-21):
	// SameSite=Lax was the only guard, and text/plain bodies (which a plain
	// HTML form can send) are parsed as JSON below.
	app.use((req, res, next) => {
		if (isCrossSiteWrite(req)) {
			console.warn(`[${new Date()
				.toISOString()}] Cross-site ${req.method} ${req.path} refused from ${req.ip} (origin ${req.get("origin") ?? "-"}, sec-fetch-site ${req.get("sec-fetch-site") ?? "-"})`);
			return res.status(403)
				.json({ error: "Cross-site request refused", status: 403 });
		}
		return next?.();
	});

	app.use((req, res, next) => {
		const contentType = req.get("content-type")
			?.split(";")
			.at(0) ?? "";
	
		switch (contentType) {
		case "multipart/form-data":
			// Routes using form data handle their own parsing
			return next?.();
	
		case "application/json":
		case "text/plain": {
			// text/plain is used because the frontend doesn't set a Content-Type...
			// The parser is async and reports failures through next(error), then
			// calls next() once more; answer once and stop the chain (audit BUG-15).
			let settled = false;
			return (takesTemplateBody(req) ? templateJsonMiddleware : jsonMiddleware)(req, res, (error?: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				if (error) {
					const tooLarge = error instanceof Error && error.message.startsWith("Payload too large");
					console.warn(`[${new Date()
						.toISOString()}] JSON parsing error for ${req.method} ${req.path} from ${req.ip}:`, (error as Error).message ?? error);
					return res.status(tooLarge ? 413 : 400)
						.json({ error: tooLarge ? "Payload too large" : "Invalid JSON format" });
				}
				return next?.();
			});
		}
		}
	
		return next?.();
	});
	
	// Logging
	app.use((req, _res, next) => {
		// Log suspicious requests
		if (req.body && typeof req.body === "string" && req.body.length > 0) {
			console.warn(`[${new Date()
				.toISOString()}] Suspicious request body from ${req.ip} to ${req.method} ${req.path}:`, req.body.slice(0, 100));
		}
		return next?.();
	});
	
	// Strip the /api prefix of frontend2: `/api/me` is `/me`, `/api` is `/`.
	// Other paths that start with the same letters stay as they are (audit B-31).
	app.use((req, _res, next) => {
		if (hasApiPrefix(req.path)) {
			const rest = req.url.slice("/api".length);
			req.url = rest.startsWith("/") ? rest : `/${rest}`;
		}
		return next?.();
	});

	// The old frontend lived under /beta, and the published template-overlay
	// userscript matches /beta*. Send the browser to the map with the same
	// query (the deep link), so the userscript never runs a second copy
	// inside the SPA (audit B-79). The target is always this origin.
	const toMap = (req: Request, res: Response) => {
		const query = req.url.indexOf("?");
		return res.redirect(query === -1 ? "/" : `/${req.url.slice(query)}`);
	};
	app.get("/beta", toMap);
	app.get("/beta/*", toMap);

	admin(app);
	activity(app);
	rollback(app);
	alliance(app);
	antibot(app);
	appeal(app);
	archive(app);
	gameEvent(app);
	eventExtra(app);
	live(app);
	auth(app);
	autocomplete(app);
	bot(app);
	botStaff(app);
	maintenance(app);
	challenge(app);
	checkrobots(app);
	deck(app);
	discord(app);
	favoriteLocation(app);
	health(app);
	heatmap(app);
	publicApi(app);
	restoreRequest(app);
	ticketMessage(app);
	discordTicket(app);
	status(app);
	leaderboard(app);
	linkPreview(app);
	me(app);
	moderator(app);
	notification(app);
	palette(app);
	payment(app);
	pixel(app);
	reportUser(app);
	store(app);
	userTemplates(app);
	users(app);
	link(app);
	siteConfig(app);
	templateRestore(app);
	
	// Static SPA frontend (React build in ./frontend), for GET and HEAD only.
	// A page load (Accept: text/html) of a client-side route (/login, /store,
	// /admin/…) gets index.html on hard refresh; any other unknown path goes
	// on to the JSON 404 (audit B-47). API routes above always win because
	// they are matched first.
	if (staticDir !== null) {
		// Hashed /assets/* are immutable; index.html must revalidate so
		// deploys propagate.
		const staticCacheControl = (pathname: string) => (pathname.startsWith("/assets/")
			? "public, max-age=31536000, immutable"
			: `public, max-age=${5 * 60}, s-maxage=${5 * 60}, stale-while-revalidate=${5 * 60}, stale-if-error=${5 * 60}`);
		const sirvOptions = {
			dev: isDev,
			// Weak ETags and the .br/.gz files that scripts/precompress-static.ts
			// writes next to the build (audit P-47): only the Cloudflare edge
			// compressed before, and a revalidation sent the whole file again.
			etag: true,
			brotli: true,
			gzip: true,
			setHeaders: (res: ServerResponse, pathname: string) => {
				if (!isDev) {
					(res as Response).set("cache-control", staticCacheControl(pathname));
				}
			}
		};
		// `files` serves only files that exist; `pages` adds the index.html
		// fallback for page loads.
		// Link-preview crawlers get the page with its preview tags
		// (services/link-preview.ts); every other request falls through.
		app.use(linkPreviewPages(staticDir));
		const files = sirv(staticDir, sirvOptions);
		const pages = sirv(staticDir, { ...sirvOptions, single: true });
		app.use((req, res, next) => {
			if (req.method !== "GET") {
				return next?.();
			}
			const serve = acceptsHtml(req) ? pages : files;
			if (isDev || req.get("if-none-match") === undefined) {
				return serve(req, res, next);
			}
			// sirv answers a matching ETag with 304 before setHeaders runs. The
			// 304 must carry the caching rules of the 200 it stands for, or the
			// browser and the edge store the app-wide "private" header over
			// them. A path that sirv does not serve gets that header back.
			const appHeader = res.getHeader("cache-control");
			res.setHeader("cache-control", staticCacheControl(req.url.split("?")[0] ?? ""));
			return serve(req, res, () => {
				if (appHeader === undefined) {
					res.removeHeader("cache-control");
				} else {
					res.setHeader("cache-control", appHeader);
				}
				return next?.();
			});
		});
	}
	

	return app;
}
