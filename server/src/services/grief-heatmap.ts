import { type PrismaClient } from "@prisma/client";
import { TILE_SIZE } from "../config/pixel.js";
import { type Heatmap, keptAnswer } from "./heatmap.js";
import { lngLatToWorld } from "./link-preview.js";

/**
 * Staff grief heat: where reports, area rollbacks and restore requests cluster
 * in the last week, one cell per tile. Same shape as the activity heatmap
 * (services/heatmap.ts), so the map draws it with the same layer; cells are
 * weighted, `total` counts the incidents.
 */

export const GRIEF_HEAT_DAYS = 7;
/** A rollback or a restore request weighs more than one report: staff already acted there. */
const WEIGHT = { report: 1, restoreRequest: 2, rollback: 3 } as const;

export type GriefHeatmap = Omit<Heatmap, "window"> & { window: "grief" };

const answer = keptAnswer<"grief", GriefHeatmap>(() => 5 * 60_000);

export function resetGriefHeatmapCache(): void {
	answer.reset();
}

async function load(prisma: PrismaClient, now: Date): Promise<GriefHeatmap> {
	const since = new Date(now.getTime() - GRIEF_HEAT_DAYS * 24 * 60 * 60_000);
	const [tickets, requests, rollbacks] = await Promise.all([
		prisma.ticket.findMany({ where: { createdAt: { gte: since } }, select: { latitude: true, longitude: true } }),
		prisma.restoreRequest.findMany({ where: { createdAt: { gte: since } }, select: { x0: true, y0: true, x1: true, y1: true } }),
		prisma.moderationLog.findMany({ where: { action: "area-rollback", createdAt: { gte: since } }, select: { details: true } })
	]);
	const byCell = new Map<string, [number, number, number]>();
	let total = 0;
	const add = (x: number, y: number, weight: number) => {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		const cellX = Math.floor(x / TILE_SIZE);
		const cellY = Math.floor(y / TILE_SIZE);
		const key = `${cellX},${cellY}`;
		byCell.set(key, [cellX, cellY, (byCell.get(key)?.[2] ?? 0) + weight]);
		total++;
	};
	const addArea = (area: { x0: number; y0: number; x1: number; y1: number }, weight: number) => add((area.x0 + area.x1) / 2, (area.y0 + area.y1) / 2, weight);
	for (const ticket of tickets) {
		const { x, y } = lngLatToWorld(ticket.longitude, ticket.latitude);
		add(x, y, WEIGHT.report);
	}
	for (const request of requests) addArea(request, WEIGHT.restoreRequest);
	for (const entry of rollbacks) {
		try {
			// An entry without coordinates sums to NaN, which add() skips.
			addArea(JSON.parse(entry.details), WEIGHT.rollback);
		} catch {
			// Not JSON: skipped.
		}
	}
	const cells = [...byCell.values()].sort((a, b) => b[2] - a[2]);
	return { window: "grief", generatedAt: now.toISOString(), cellSize: TILE_SIZE, max: cells[0]?.[2] ?? 0, total, cells };
}

export function getGriefHeatmap(prisma: PrismaClient, now = new Date()): Promise<GriefHeatmap> {
	return answer.get("grief", now, () => load(prisma, now));
}
