import { PrismaClient } from "@prisma/client";
import { archiveIntervalHours, listSnapshots } from "./archive.js";

/**
 * Uptime for the public status page (GET /status/summary). The server writes
 * one UptimeSample row per five-minute slot of the wall clock. A stopped
 * server (or one without its database) cannot record itself, so downtime is
 * the slots that have no row.
 */

export const UPTIME_SLOT_MS = 5 * 60 * 1000;
/** Samples older than this are dropped (the very first one is kept, for `since`). */
export const UPTIME_KEEP_DAYS = 90;
/** How often the sampler looks whether the current slot has its row yet. */
export const UPTIME_TICK_MS = 60 * 1000;
/** How long one answer is kept. */
export const UPTIME_CACHE_MS = 60 * 1000;
/** A database check slower than this makes the state "degraded". */
export const UPTIME_DEGRADED_DB_MS = 1000;
/** A database check that takes longer than this counts as failed. */
export const UPTIME_DB_TIMEOUT_MS = 5000;
/** Gaps of at least this many missing slots in a row are listed as incidents. */
export const INCIDENT_MIN_SLOTS = 2;
export const INCIDENT_DAYS = 30;
export const INCIDENT_LIMIT = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const SLOTS_PER_DAY = DAY_MS / UPTIME_SLOT_MS;

export interface UptimeWindows {
	/** Percent of the expected slots that have a sample; null when no slot is expected yet. */
	day: number | null;
	week: number | null;
	month: number | null;
	quarter: number | null;
}

export interface UptimeDay {
	/** UTC day, YYYY-MM-DD. */
	date: string;
	/** Slots of the day after `since` and before the current slot; 0 before `since`. */
	expected: number;
	seen: number;
}

export interface UptimeIncident {
	/** Start of the first missing slot, ISO-8601. */
	from: string;
	/** End of the last missing slot, ISO-8601. */
	to: string;
	minutes: number;
}

export interface UptimeNumbers {
	since: string | null;
	uptime: UptimeWindows;
	days: UptimeDay[];
	incidents: UptimeIncident[];
}

export interface StatusSummary extends UptimeNumbers {
	now: string;
	state: "operational" | "degraded";
	lastSnapshotAt: string | null;
}

/** The five-minute slot a time falls in (slots are counted from the Unix epoch). */
export function slotOf(ms: number): number {
	return Math.floor(ms / UPTIME_SLOT_MS);
}

/**
 * The slot maths, without a database. `slots` are the slots that have a
 * sample (any order, duplicates allowed), `since` is the slot of the first
 * sample ever (null = none). Only the slots from `since` up to the one before
 * the current slot count: the current slot is not over yet.
 */
export function summariseUptime(slots: Iterable<number>, since: number | null, nowMs: number): UptimeNumbers {
	const current = slotOf(nowMs);
	const today = Math.floor(nowMs / DAY_MS);
	const seen = new Set(slots);
	const first = since === null ? current : Math.min(since, current);

	// Slots [from, to) that count, and how many of them have a sample.
	const count = (from: number, to: number) => {
		const start = Math.max(from, first);
		const end = Math.min(to, current);
		let have = 0;
		for (let slot = start; slot < end; slot++) {
			if (seen.has(slot)) have++;
		}
		return { expected: Math.max(0, end - start), seen: have };
	};
	const percent = (days: number) => {
		const window = count(current - days * SLOTS_PER_DAY, current);
		return window.expected === 0 ? null : Math.round(window.seen / window.expected * 1_000_000) / 10_000;
	};

	const days: UptimeDay[] = [];
	for (let day = today - (UPTIME_KEEP_DAYS - 1); day <= today; day++) {
		days.push({
			date: new Date(day * DAY_MS)
				.toISOString()
				.slice(0, 10),
			...count(day * SLOTS_PER_DAY, (day + 1) * SLOTS_PER_DAY)
		});
	}

	const incidents: UptimeIncident[] = [];
	const oldest = Math.max(first, current - INCIDENT_DAYS * SLOTS_PER_DAY);
	// Newest first: walk back from the slot before the current one.
	let end: number | null = null;
	for (let slot = current - 1; slot >= oldest - 1 && incidents.length < INCIDENT_LIMIT; slot--) {
		const missing = slot >= oldest && !seen.has(slot);
		if (missing) {
			end ??= slot + 1;
		} else if (end !== null) {
			const length = end - (slot + 1);
			if (length >= INCIDENT_MIN_SLOTS) {
				incidents.push({
					from: new Date((slot + 1) * UPTIME_SLOT_MS)
						.toISOString(),
					to: new Date(end * UPTIME_SLOT_MS)
						.toISOString(),
					minutes: length * UPTIME_SLOT_MS / 60_000
				});
			}
			end = null;
		}
	}

	return {
		since: since === null
			? null
			: new Date(since * UPTIME_SLOT_MS)
				.toISOString(),
		uptime: { day: percent(1), week: percent(7), month: percent(30), quarter: percent(90) },
		days,
		incidents
	};
}

/** Milliseconds a trivial query took; rejects on an error or after the timeout. */
export async function timeDatabase(prisma: PrismaClient): Promise<number> {
	let timer: NodeJS.Timeout | undefined;
	const started = performance.now();
	try {
		await Promise.race([
			prisma.$queryRaw`SELECT 1`,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					reject(new Error(`no answer within ${UPTIME_DB_TIMEOUT_MS} ms`));
				}, UPTIME_DB_TIMEOUT_MS);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
	return Math.round(performance.now() - started);
}

/**
 * Writes the sample of the slot `now` falls in (one row per slot: a second
 * call in the same slot changes nothing) and drops the samples past the keep
 * time, except the very first one. Throws when the database does not answer.
 */
export async function recordUptimeSample(prisma: PrismaClient, now = new Date()): Promise<void> {
	const dbMs = await timeDatabase(prisma);
	const at = new Date(slotOf(now.getTime()) * UPTIME_SLOT_MS);
	await prisma.uptimeSample.createMany({ data: [{ at, dbMs }], skipDuplicates: true });
	const first = await prisma.uptimeSample.findFirst({ orderBy: { at: "asc" }, select: { at: true } });
	if (first) {
		await prisma.uptimeSample.deleteMany({
			where: { at: { gt: first.at, lt: new Date(now.getTime() - UPTIME_KEEP_DAYS * DAY_MS) } }
		});
	}
}

/**
 * Starts the sampler: now, then every UPTIME_TICK_MS it writes the row of
 * the current slot unless this process already wrote it. A failed write is
 * tried again at the next tick of the same slot, and never throws: a slot
 * that stays empty is the record of the failure.
 */
export function startUptimeSampler(prisma: PrismaClient): NodeJS.Timeout {
	let written = -1;
	let busy = false;
	const tick = () => {
		const now = new Date();
		const slot = slotOf(now.getTime());
		if (busy || slot === written) return;
		busy = true;
		recordUptimeSample(prisma, now)
			.then(() => {
				written = slot;
			})
			.catch(error => console.error("Uptime sample error:", error))
			.finally(() => {
				busy = false;
			});
	};
	tick();
	return setInterval(tick, UPTIME_TICK_MS);
}

let cached: { at: number; value: StatusSummary } | null = null;
let loading: Promise<StatusSummary> | null = null;

/** Tests: forget the kept answer. */
export function resetStatusCache(): void {
	cached = null;
}

async function lastSnapshotAt(): Promise<string | null> {
	if (archiveIntervalHours() <= 0) return null;
	try {
		return (await listSnapshots()).at(-1)?.takenAt ?? null;
	} catch (error) {
		console.error("Status: the archive index could not be read:", error);
		return null;
	}
}

async function load(prisma: PrismaClient, now: Date): Promise<StatusSummary> {
	const snapshot = await lastSnapshotAt();
	try {
		const dbMs = await timeDatabase(prisma);
		const from = new Date(now.getTime() - (UPTIME_KEEP_DAYS + 1) * DAY_MS);
		const [first, rows] = await Promise.all([
			prisma.uptimeSample.findFirst({ orderBy: { at: "asc" }, select: { at: true } }),
			prisma.uptimeSample.findMany({ where: { at: { gte: from } }, select: { at: true } })
		]);
		return {
			now: now.toISOString(),
			state: dbMs > UPTIME_DEGRADED_DB_MS ? "degraded" : "operational",
			...summariseUptime(rows.map(row => slotOf(row.at.getTime())), first ? slotOf(first.at.getTime()) : null, now.getTime()),
			lastSnapshotAt: snapshot
		};
	} catch (error) {
		// The server answers but its database does not: the last numbers
		// (or none) with the state "degraded". The error stays in the log.
		console.error("Status: the database did not answer:", error);
		const last: UptimeNumbers = cached?.value ?? summariseUptime([], null, now.getTime());
		return {
			now: now.toISOString(),
			state: "degraded",
			since: last.since,
			uptime: last.uptime,
			days: last.days,
			incidents: last.incidents,
			lastSnapshotAt: snapshot
		};
	}
}

/** The status answer, kept UPTIME_CACHE_MS. Never throws. */
export async function getStatusSummary(prisma: PrismaClient, now = new Date()): Promise<StatusSummary> {
	if (!cached || now.getTime() - cached.at >= UPTIME_CACHE_MS) {
		loading ??= load(prisma, now)
			.then((value) => {
				cached = { at: now.getTime(), value };
				return value;
			})
			.finally(() => {
				loading = null;
			});
		await loading;
	}
	return cached!.value;
}

export const KNOWN_ISSUES_MAX = 20;

/** The known issues staff listed on the status page, newest first. */
export async function knownIssues(prisma: PrismaClient) {
	const rows = await prisma.knownIssue.findMany({ orderBy: { createdAt: "desc" }, take: KNOWN_ISSUES_MAX });
	return rows.map(row => ({ id: row.id, title: row.title, createdAt: row.createdAt.toISOString() }));
}
