import { promises as fs } from "node:fs";
import { App, type NextFunction, type Request, type Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { buildLinkPreview, injectPreview, isPreviewCrawler, queryNumber, renderSpotPreview } from "../services/link-preview.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/** Pictures one address may ask for per minute; each distinct one costs a render. */
const PICTURES_PER_MINUTE = 60;

/** The public address of the site: EXTERNAL_URL, or the host the request was sent to. */
export function publicOrigin(req: Request): string {
	try {
		const configured = process.env["EXTERNAL_URL"] ?? "";
		if (configured !== "") return new URL(configured).origin;
	} catch {
		// A malformed EXTERNAL_URL: use the request's host.
	}
	return `https://${(req.get("host") as string | undefined) ?? "localhost"}`;
}

/**
 * Serves a page to link-preview crawlers with the preview tags in <head>
 * (services/link-preview.ts). Mounted right before the static SPA: every
 * other request, and any failure here, goes on to it unchanged.
 */
export function linkPreviewPages(staticDir: string) {
	let shell: Promise<string> | null = null;
	return async (req: Request, res: Response, next?: NextFunction) => {
		const path = req.path ?? "/";
		// Pages only: a path whose last segment has a dot is a file.
		const isPage = !(path.split("/")
			.at(-1) ?? "").includes(".");
		if (req.method !== "GET" || !isPage || !isPreviewCrawler(req.get("user-agent") as string | undefined)) {
			return next?.();
		}
		try {
			shell ??= fs.readFile(`${staticDir}/index.html`, "utf8");
			const html = await shell;
			const query = new URLSearchParams(req.url.includes("?") ? req.url.slice(req.url.indexOf("?") + 1) : "");
			const preview = await buildLinkPreview(prisma, publicOrigin(req), path, query, name => fs.readFile(`${staticDir}/${name}`, "utf8"));
			if (!preview) {
				// A private link: a page with nothing to show, so no card at all.
				return res.status(HTTP_STATUS.OK)
					.set("Content-Type", "text/html; charset=utf-8")
					.set("Cache-Control", "private, no-store")
					.send("<!doctype html><html><head><meta name=\"robots\" content=\"noindex\"></head><body></body></html>");
			}
			return res.status(HTTP_STATUS.OK)
				.set("Content-Type", "text/html; charset=utf-8")
				// The crawler's copy must not be stored as the page everyone gets.
				.set("Cache-Control", "private, no-store")
				.send(injectPreview(html, preview));
		} catch (error) {
			shell = null;
			console.error("Error building a link preview:", error);
			return next?.();
		}
	};
}

export default function (app: App) {
	/**
	 * Picture of the canvas around a place, for link previews:
	 * 800 x 450 PNG, pixels only on a plain background. Public; each address
	 * may ask for 60 a minute.
	 */
	app.get("/preview/spot.png", async (req, res) => {
		try {
			const lat = queryNumber(req.query["lat"]);
			const lng = queryNumber(req.query["lng"]);
			const zoom = queryNumber(req.query["zoom"]) ?? 11;
			if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 360 || zoom < 0 || zoom > 22) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const limit = rateLimiter.checkRateLimit(req.ip!, PICTURES_PER_MINUTE, 60_000, "preview");
			if (!limit.allowed) {
				return res.status(HTTP_STATUS.TOO_MANY_REQUESTS)
					.json(createErrorResponse("Too Many Requests", HTTP_STATUS.TOO_MANY_REQUESTS));
			}
			const image = await renderSpotPreview(prisma, lat, lng, zoom);
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "public, max-age=300");
			return res.send(image);
		} catch (error) {
			console.error("Error rendering a preview picture:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});
}
