import { PrismaClient } from "@prisma/client";
import { hqWorldPixel } from "./alliance-additions.js";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";

/**
 * Which open reports belong together: those about the same player are one
 * ticket for staff, and those about other players close by are offered with
 * it. Also how often a player's own reports turned out right.
 */

/** Reports within this many pixels are about the same place. */
export const NEAR_PIXELS = 250;
/** Open reports read at once; far above what staff ever leave open. */
const OPEN_LIMIT = 5000;
/** Reports closed together with one decision. */
export const CLOSE_TOGETHER = 50;

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

export interface OpenReport {
	id: string;
	reportedUserId: number;
	latitude: number;
	longitude: number;
	notes: string;
}

/** Every open report, newest first. */
export function openReports(prisma: PrismaClient): Promise<OpenReport[]> {
	return prisma.ticket.findMany({
		where: { resolution: null },
		orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		take: OPEN_LIMIT,
		select: { id: true, reportedUserId: true, latitude: true, longitude: true, notes: true }
	});
}

/** Open reports by player, the player with the newest report first. */
export function byPlayer(reports: OpenReport[]): OpenReport[][] {
	const groups = new Map<number, OpenReport[]>();
	for (const report of reports) {
		const group = groups.get(report.reportedUserId);
		if (group) group.push(report);
		else groups.set(report.reportedUserId, [report]);
	}
	return [...groups.values()];
}

/** The place of a report; null for a chat message, which has none. */
function placeOf(report: Omit<OpenReport, "id" | "reportedUserId">): { x: number; y: number } | null {
	return report.notes.startsWith("Alliance chat #") ? null : hqWorldPixel(report.latitude, report.longitude);
}

/** The other open reports about the player (`player`) and about others at the same place (`place`). */
export function relatedReports(report: OpenReport, open: OpenReport[]): { player: OpenReport[]; place: OpenReport[] } {
	const here = placeOf(report);
	const near = (other: OpenReport) => {
		const there = here && placeOf(other);
		if (!here || !there) return false;
		const across = Math.abs(here.x - there.x);
		return Math.min(across, WORLD_PIXELS - across) <= NEAR_PIXELS && Math.abs(here.y - there.y) <= NEAR_PIXELS;
	};
	const others = open.filter(other => other.id !== report.id);
	return {
		player: others.filter(other => other.reportedUserId === report.reportedUserId),
		place: others.filter(other => other.reportedUserId !== report.reportedUserId && near(other))
	};
}

export interface ReporterRecord {
	/** Closed reports that led to a timeout or a ban. */
	right: number;
	closed: number;
}

export async function reporterRecords(prisma: PrismaClient, userIds: number[]): Promise<Map<number, ReporterRecord>> {
	const records = new Map<number, ReporterRecord>();
	if (userIds.length === 0) return records;
	const rows = await prisma.ticket.groupBy({ by: ["userId", "resolution"], where: { userId: { in: [...new Set(userIds)] }, resolution: { not: null } }, _count: { id: true } });
	for (const row of rows) {
		const record = records.get(row.userId) ?? { right: 0, closed: 0 };
		record.closed += row._count.id;
		if (row.resolution !== "ignore") record.right += row._count.id;
		records.set(row.userId, record);
	}
	return records;
}
