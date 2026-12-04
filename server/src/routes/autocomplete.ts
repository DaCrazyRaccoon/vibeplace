import { App } from "@tinyhttp/app";
import { createErrorResponse } from "../utils/response.js";
import { prisma } from "../config/database.js";
import { RegionService } from "../services/region.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { COUNTRIES } from "../utils/country.js";

const regionService = new RegionService(prisma);

/**
 * Query length in characters (audit P-13, owner decision Q8q). A shorter or
 * longer query answers an empty list without a database read. A single
 * letter scanned the population index for 20 of a quarter-million names.
 * The upper cap is the width of `Region.name` (VARCHAR(191)): a longer
 * query cannot match any name, so the cap changes no result (4 names in the
 * 2026-09-18 data are longer than 64 characters, up to 79).
 */
export const AUTOCOMPLETE_MIN_LENGTH = 2;
export const AUTOCOMPLETE_MAX_LENGTH = 191;
/** Requests per address and window; the limiter blocks for two windows after that. */
export const AUTOCOMPLETE_RATE_LIMIT_ATTEMPTS = 120;
export const AUTOCOMPLETE_RATE_LIMIT_MS = 60_000;
/** Public edge and browser caching of an answer (audit P-15, owner decision Q8r). */
export const AUTOCOMPLETE_CACHE_CONTROL = "public, max-age=300";

/** Answers kept in memory, by lower-cased query (the search ignores case). */
const CACHE_MAX_ENTRIES = 2000;
const CACHE_TTL_MS = 10 * 60 * 1000;

interface Feature {
	type: "Feature";
	geometry: { type: "Point"; coordinates: [number, number] };
	properties: { id: number; name: string; label: string };
	bbox: [number, number, number, number];
}

const cache = new Map<string, { features: Feature[]; at: number }>();

/** A least-recently-used read: a hit moves to the end of the map. */
function cached(key: string): Feature[] | undefined {
	const entry = cache.get(key);
	if (!entry) return undefined;
	cache.delete(key);
	if (Date.now() - entry.at > CACHE_TTL_MS) return undefined;
	cache.set(key, entry);
	return entry.features;
}

function remember(key: string, features: Feature[]): void {
	if (cache.has(key)) return;
	cache.set(key, { features, at: Date.now() });
	// Map order is use order: the first key is the least recently used.
	for (const oldest of cache.keys()) {
		if (cache.size <= CACHE_MAX_ENTRIES) break;
		cache.delete(oldest);
	}
}

/** Empties the answer cache (tests). */
export function clearAutocompleteCache(): void {
	cache.clear();
}

async function search(text: string): Promise<Feature[]> {
	const results = await regionService.findRegionsByQuery(text);
	return results.map(region => {
		const country = COUNTRIES.find(item => item.id === region.countryId);
		return {
			type: "Feature",
			geometry: {
				type: "Point",
				coordinates: [region.longitude, region.latitude]
			},
			properties: {
				id: region.id,
				name: region.name,
				label: [region.name, country?.name]
					.filter(Boolean)
					.join(", ")
			},
			bbox: [
				region.longitude - 0.05,
				region.latitude - 0.05,
				region.longitude + 0.05,
				region.latitude + 0.05
			]
		};
	});
}

export default function (app: App) {
	app.get("/v1/autocomplete", async (req, res) => {
		const text = req.query["text"];
		// The error used to be built and never sent (audit BUG-27): the
		// request hung until the client gave up.
		if (typeof text !== "string" || text.length === 0) {
			return res.status(400)
				.json(createErrorResponse("No query provided", 400));
		}

		// Unauthenticated and a database search: limited per address (audit P-13).
		const rateLimit = rateLimiter.checkRateLimit(req.ip!, AUTOCOMPLETE_RATE_LIMIT_ATTEMPTS, AUTOCOMPLETE_RATE_LIMIT_MS, "autocomplete");
		if (!rateLimit.allowed) {
			return res.status(429)
				.json({ error: "Too many requests. Please slow down." });
		}

		try {
			const length = [...text].length;
			let features: Feature[] = [];
			if (length >= AUTOCOMPLETE_MIN_LENGTH && length <= AUTOCOMPLETE_MAX_LENGTH) {
				// The search ignores case (the collation of Region.name and the
				// lower-cased ranking), so one entry serves every spelling.
				const key = text.toLowerCase();
				const hit = cached(key);
				if (hit) {
					features = hit;
				} else {
					features = await search(text);
					remember(key, features);
				}
			}
			res.setHeader("Cache-Control", AUTOCOMPLETE_CACHE_CONTROL);
			return res.json({
				type: "FeatureCollection",
				features
			});
		} catch (error) {
			console.error("Error searching regions:", error);
			return res.status(500)
				.json(createErrorResponse("Internal Server Error", 500));
		}
	});
}
