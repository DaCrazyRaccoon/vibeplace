import { Prisma, PrismaClient } from "@prisma/client";
import { TILE_SIZE } from "../config/pixel.js";
import { HQ_BONUS } from "./alliance-additions.js";

/**
 * Alliance region claims. Once a day the pixels painted in each city over
 * the last CLAIM_WINDOW_DAYS are summed by the painter's alliance at paint
 * time (UserRegionStats). The alliance with the most holds the city when it
 * has at least CLAIM_MIN_PIXELS and CLAIM_MIN_SHARE of all of them.
 *
 * A city with a holder changes hands only after another alliance (or
 * nobody) led CLAIM_CONFIRM_RUNS runs in a row, so one night of painting
 * cannot flip it. An unheld city is taken at once.
 *
 * Members who paint in a city their alliance holds get the headquarters
 * payback for those pixels (HQ_BONUS: 1 droplet per 20 pixels). A pixel
 * counts once, also when it is near the HQ as well.
 */

export const CLAIM_WINDOW_DAYS = 30;
export const CLAIM_MIN_PIXELS = 2000;
export const CLAIM_MIN_SHARE = 0.25;
export const CLAIM_CONFIRM_RUNS = 2;
/** A run waits at least this long after the last one, so restarts do not count as days. */
export const CLAIM_RUN_GAP_MS = 20 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HELD_TTL_MS = 10 * 60 * 1000;

export interface CityCount {
	cityId: number;
	/** 0: painters in no alliance. */
	allianceId: number;
	pixels: number;
}

export interface ClaimRow {
	cityId: number;
	allianceId: number | null;
	since: Date | null;
	pixels: number;
	total: number;
	challengerId: number | null;
	challengerRuns: number;
}

/** The alliance that leads a city now, or 0 when none qualifies. */
export function cityLeader(counts: CityCount[], liveAlliances: Set<number>): { leader: number; pixels: number; total: number } {
	const total = counts.reduce((sum, row) => sum + row.pixels, 0);
	const ranked = counts.filter(row => row.allianceId > 0 && liveAlliances.has(row.allianceId))
		.toSorted((a, b) => b.pixels - a.pixels);
	const top = ranked[0];
	if (!top || top.pixels < CLAIM_MIN_PIXELS || top.pixels < total * CLAIM_MIN_SHARE) return { leader: 0, pixels: 0, total };
	// A tie for first: nobody leads.
	if (ranked[1] && ranked[1].pixels === top.pixels) return { leader: 0, pixels: 0, total };
	return { leader: top.allianceId, pixels: top.pixels, total };
}

/** One daily step of a city. */
export function nextClaim(previous: ClaimRow | null, cityId: number, lead: { leader: number; pixels: number; total: number }, now: Date): ClaimRow {
	const holder = previous?.allianceId ?? null;
	if (holder === null) {
		return lead.leader === 0
			? { cityId, allianceId: null, since: null, pixels: 0, total: lead.total, challengerId: null, challengerRuns: 0 }
			: { cityId, allianceId: lead.leader, since: now, pixels: lead.pixels, total: lead.total, challengerId: null, challengerRuns: 0 };
	}
	if (lead.leader === holder) {
		return { ...previous!, pixels: lead.pixels, total: lead.total, challengerId: null, challengerRuns: 0 };
	}
	const runs = previous!.challengerId === lead.leader ? previous!.challengerRuns + 1 : 1;
	if (runs < CLAIM_CONFIRM_RUNS) {
		return { ...previous!, total: lead.total, challengerId: lead.leader, challengerRuns: runs };
	}
	return lead.leader === 0
		? { cityId, allianceId: null, since: null, pixels: 0, total: lead.total, challengerId: null, challengerRuns: 0 }
		: { cityId, allianceId: lead.leader, since: now, pixels: lead.pixels, total: lead.total, challengerId: null, challengerRuns: 0 };
}

/** Runs the daily count unless one ran in the last CLAIM_RUN_GAP_MS; returns whether it ran. */
export async function runRegionClaims(prisma: PrismaClient, now = new Date(), force = false): Promise<boolean> {
	if (!force) {
		const [last] = await prisma.$queryRaw<{ at: Date | null }[]>(Prisma.sql`SELECT MAX(updatedAt) AS at FROM AllianceRegionClaim`);
		if (last?.at && now.getTime() - new Date(last.at)
			.getTime() < CLAIM_RUN_GAP_MS) return false;
	}
	const since = new Date(now.getTime() - CLAIM_WINDOW_DAYS * DAY_MS);
	const rows = await prisma.$queryRaw<{ cityId: number; allianceId: number; n: unknown }[]>(Prisma.sql`
		SELECT regionCityId AS cityId, allianceId, SUM(pixelsPainted) AS n FROM UserRegionStats
		WHERE timePeriod >= ${since} AND regionCityId > 0
		GROUP BY regionCityId, allianceId
	`);
	const byCity = new Map<number, CityCount[]>();
	for (const row of rows) {
		const list = byCity.get(Number(row.cityId)) ?? [];
		list.push({ cityId: Number(row.cityId), allianceId: Number(row.allianceId), pixels: Number(row.n) });
		byCity.set(Number(row.cityId), list);
	}
	const live = new Set((await prisma.alliance.findMany({ select: { id: true } })).map(a => a.id));
	const previous = new Map((await prisma.allianceRegionClaim.findMany()).map(row => [row.cityId, row]));
	// Cities with a claim and no pixels in the window step too (towards nobody).
	for (const cityId of previous.keys()) if (!byCity.has(cityId)) byCity.set(cityId, []);
	for (const [cityId, counts] of byCity) {
		const lead = cityLeader(counts, live);
		const before = previous.get(cityId) ?? null;
		if (!before && lead.leader === 0) continue;
		const next = nextClaim(before, cityId, lead, now);
		await prisma.allianceRegionClaim.upsert({
			where: { cityId },
			create: { ...next, updatedAt: now },
			update: { ...next, updatedAt: now }
		});
	}
	// Every row is stamped, also the unchanged ones: the gap check reads it.
	await prisma.allianceRegionClaim.updateMany({ data: { updatedAt: now } });
	heldCache.clear();
	return true;
}

const heldCache = new Map<number, { at: number; cities: Set<number> }>();

/** For tests. */
export function resetRegionClaimCache(): void {
	heldCache.clear();
}

/** The cities an alliance holds, kept HELD_TTL_MS (the paint path asks on every paint). */
export async function heldCitiesOf(prisma: PrismaClient, allianceId: number): Promise<Set<number>> {
	const kept = heldCache.get(allianceId);
	if (kept && Date.now() - kept.at < HELD_TTL_MS) return kept.cities;
	const rows = await prisma.allianceRegionClaim.findMany({ where: { allianceId }, select: { cityId: true } });
	const cities = new Set(rows.map(row => row.cityId));
	if (heldCache.size > 5000) heldCache.clear();
	heldCache.set(allianceId, { at: Date.now(), cities });
	return cities;
}

/** Painted colours of one tile that get the payback: near the HQ, or in a city the alliance holds. */
export function countPaybackPixels(
	hq: { x: number; y: number } | null,
	held: Set<number>,
	tileX: number,
	tileY: number,
	pixels: { x: number; y: number; colorId: number; region?: { cityId: number } | null | undefined }[]
): number {
	let count = 0;
	for (const pixel of pixels) {
		if (pixel.colorId === 0) continue;
		const nearHq = hq !== null
			&& Math.abs(tileX * TILE_SIZE + pixel.x - hq.x) <= HQ_BONUS.radius
			&& Math.abs(tileY * TILE_SIZE + pixel.y - hq.y) <= HQ_BONUS.radius;
		if (nearHq || (pixel.region?.cityId !== undefined && held.has(pixel.region.cityId))) count++;
	}
	return count;
}

export interface CityClaimView {
	cityId: number;
	holder: { id: number; name: string; since: string; share: number } | null;
}

/** Who holds one city (by Region.cityId or Region.id), for the region panel. */
export async function cityClaim(prisma: PrismaClient, cityOrRegionId: number): Promise<CityClaimView | null> {
	const region = await prisma.region.findFirst({ where: { OR: [{ cityId: cityOrRegionId }, { id: cityOrRegionId }] }, select: { cityId: true } });
	if (!region) return null;
	const claim = await prisma.allianceRegionClaim.findUnique({ where: { cityId: region.cityId } });
	if (!claim?.allianceId || !claim.since) return { cityId: region.cityId, holder: null };
	const alliance = await prisma.alliance.findUnique({ where: { id: claim.allianceId }, select: { id: true, name: true } });
	if (!alliance) return { cityId: region.cityId, holder: null };
	return {
		cityId: region.cityId,
		holder: {
			id: alliance.id,
			name: alliance.name,
			since: claim.since.toISOString(),
			share: claim.total > 0 ? Math.round((claim.pixels / claim.total) * 100) : 0
		}
	};
}

/** The cities one alliance holds, biggest share first. */
export async function allianceRegions(prisma: PrismaClient, allianceId: number): Promise<{ cityId: number; name: string; since: string; share: number; latitude: number; longitude: number }[]> {
	const claims = await prisma.allianceRegionClaim.findMany({ where: { allianceId }, take: 200 });
	if (claims.length === 0) return [];
	const regions = new Map((await prisma.region.findMany({
		where: { cityId: { in: claims.map(c => c.cityId) } },
		select: { cityId: true, name: true, latitude: true, longitude: true }
	})).map(r => [r.cityId, r]));
	return claims.flatMap(claim => {
		const region = regions.get(claim.cityId);
		if (!region || !claim.since) return [];
		return [{
			cityId: claim.cityId,
			name: region.name,
			since: claim.since.toISOString(),
			share: claim.total > 0 ? Math.round((claim.pixels / claim.total) * 100) : 0,
			latitude: region.latitude,
			longitude: region.longitude
		}];
	})
		.toSorted((a, b) => b.share - a.share || a.name.localeCompare(b.name));
}
