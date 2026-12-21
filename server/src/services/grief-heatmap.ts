import { type PrismaClient } from "@prisma/client";
import { TILE_SIZE } from "../config/pixel.js";
import { lngLatToWorld } from "./link-preview.js";

/**
 * Staff grief heat: where reports, area rollbacks and restore requests cluster
 * in the last week, one cell per tile. Same shape as the activity heatmap
 * (services/heatmap.ts), so the map draws it with the same layer.
 */

export const GRIEF_HEAT_DAYS = 7;
export const GRIEF_HEAT_CELL_SIZE = TILE_SIZE;
/** A rollback or a restore request weighs more than one report: staff already acted there. */
const WEIGHT = { report: 1, restoreRequest: 2, rollback: 3 } as const;
const CACHE_MS = 5 * 60_000;

export interface GriefHeatmap {
	window: "grief";
	generatedAt: string;
	cellSize: number;
	max: number;
	/** Reports, restore requests and rollbacks counted (not weighted). */
	total: number;
	cells: [number, number, number][];
}

let cached: { at: number; value: GriefHeatmap } | null = null;

export function resetGriefHeatmapCache(): void {
	cached = null;
}

export async function getGriefHeatmap(prisma: PrismaClient, now = new Date()): Promise<GriefHeatmap> {
	if (cached && now.getTime() - cached.at < CACHE_MS) return cached.value;
	const since = new Date(now.getTime() - GRIEF_HEAT_DAYS * 24 * 60 * 60_000);
	const [tickets, requests, rollbacks] = await Promise.all([
		prisma.ticket.findMany({ where: { createdAt: { gte: since } }, select: { latitude: true, longitude: true } }),
		prisma.restoreRequest.findMany({ where: { createdAt: { gte: since } }, select: { x0: true, y0: true, x1: true, y1: true } }),
		prisma.moderationLog.findMany({ where: { action: "area-rollback", createdAt: { gte: since } }, select: { details: true } })
	]);
	const weights = new Map<string, number>();
	let total = 0;
	const add = (x: number, y: number, weight: number) => {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		const key = `${Math.floor(x / GRIEF_HEAT_CELL_SIZE)},${Math.floor(y / GRIEF_HEAT_CELL_SIZE)}`;
		weights.set(key, (weights.get(key) ?? 0) + weight);
		total++;
	};
	for (const ticket of tickets) {
		const { x, y } = lngLatToWorld(ticket.longitude, ticket.latitude);
		add(x, y, WEIGHT.report);
	}
	for (const request of requests) add((request.x0 + request.x1) / 2, (request.y0 + request.y1) / 2, WEIGHT.restoreRequest);
	for (const entry of rollbacks) {
		try {
			const details = JSON.parse(entry.details) as { x0?: number; y0?: number; x1?: number; y1?: number };
			add(((details.x0 ?? Number.NaN) + (details.x1 ?? Number.NaN)) / 2, ((details.y0 ?? Number.NaN) + (details.y1 ?? Number.NaN)) / 2, WEIGHT.rollback);
		} catch {
			// A log entry without coordinates is skipped.
		}
	}
	const cells = [...weights].map(([key, weight]): [number, number, number] => {
		const [cellX, cellY] = key.split(",")
			.map(Number) as [number, number];
		return [cellX, cellY, weight];
	})
		.sort((a, b) => b[2] - a[2]);
	const value: GriefHeatmap = { window: "grief", generatedAt: now.toISOString(), cellSize: GRIEF_HEAT_CELL_SIZE, max: cells[0]?.[2] ?? 0, total, cells };
	cached = { at: now.getTime(), value };
	return value;
}
