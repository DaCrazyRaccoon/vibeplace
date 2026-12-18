import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { prisma, resetDb } from "../helpers/db.js";
import {
	getStatusSummary, INCIDENT_LIMIT, recordUptimeSample, resetStatusCache, slotOf, summariseUptime, UPTIME_CACHE_MS, UPTIME_KEEP_DAYS, UPTIME_SLOT_MS
} from "../../src/services/uptime.js";

/**
 * The public status page: the slot maths (summariseUptime), the sampler's
 * write (recordUptimeSample) and GET /status/summary.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-06T12:02:00.000Z");
const CURRENT = slotOf(NOW);

/** Every slot from `from` up to (not including) `to`, without the ones in `missing`. */
function slots(from: number, to: number, missing: number[] = []): number[] {
	const out: number[] = [];
	for (let slot = from; slot < to; slot++) {
		if (!missing.includes(slot)) out.push(slot);
	}
	return out;
}

describe("summariseUptime", () => {
	it("has no numbers without a sample", () => {
		const result = summariseUptime([], null, NOW);
		expect(result.since).toBeNull();
		expect(result.uptime).toEqual({ day: null, week: null, month: null, quarter: null });
		expect(result.days).toHaveLength(90);
		expect(result.days[0]!.date).toBe("2026-09-08");
		expect(result.days.at(-1)).toEqual({ date: "2026-12-06", expected: 0, seen: 0 });
		expect(result.days.every(day => day.expected === 0 && day.seen === 0)).toBe(true);
		expect(result.incidents).toEqual([]);
	});

	it("has no numbers when the first sample is the current slot", () => {
		const result = summariseUptime([CURRENT], CURRENT, NOW);
		expect(result.since).toBe("2026-12-06T12:00:00.000Z");
		expect(result.uptime.day).toBeNull();
		expect(result.days.at(-1)).toEqual({ date: "2026-12-06", expected: 0, seen: 0 });
	});

	it("counts a first day only from the first sample, and not the current slot", () => {
		const since = slotOf(Date.parse("2026-12-06T06:00:00.000Z"));
		const result = summariseUptime(slots(since, CURRENT + 1), since, NOW);
		expect(result.since).toBe("2026-12-06T06:00:00.000Z");
		expect(result.days.at(-1)).toEqual({ date: "2026-12-06", expected: 72, seen: 72 });
		expect(result.days.at(-2)).toEqual({ date: "2026-12-05", expected: 0, seen: 0 });
		expect(result.uptime).toEqual({ day: 100, week: 100, month: 100, quarter: 100 });
		expect(result.incidents).toEqual([]);
	});

	it("lowers the uptime for one missed slot without listing an incident", () => {
		const since = CURRENT - 2 * 288;
		const result = summariseUptime(slots(since, CURRENT, [CURRENT - 10]), since, NOW);
		expect(result.uptime.day).toBe(99.6528);
		expect(result.uptime.week).toBe(99.8264);
		expect(result.incidents).toEqual([]);
		expect(result.days.at(-1)).toEqual({ date: "2026-12-06", expected: 144, seen: 143 });
		expect(result.days.at(-2)).toEqual({ date: "2026-12-05", expected: 288, seen: 288 });
	});

	it("lists gaps of two or more slots, newest first", () => {
		const since = CURRENT - 10 * 288;
		const old = slotOf(Date.parse("2026-12-01T03:00:00.000Z"));
		const recent = slotOf(Date.parse("2026-12-05T23:55:00.000Z"));
		const missing = [old, old + 1, old + 2, recent, recent + 1, CURRENT - 20];
		const result = summariseUptime(slots(since, CURRENT, missing), since, NOW);
		expect(result.incidents).toEqual([
			{ from: "2026-12-05T23:55:00.000Z", to: "2026-12-06T00:05:00.000Z", minutes: 10 },
			{ from: "2026-12-01T03:00:00.000Z", to: "2026-12-01T03:15:00.000Z", minutes: 15 }
		]);
		// A gap over midnight belongs to both days.
		expect(result.days.at(-2)).toEqual({ date: "2026-12-05", expected: 288, seen: 287 });
		expect(result.days.at(-1)).toEqual({ date: "2026-12-06", expected: 144, seen: 142 });
	});

	it("ends a running gap at the current slot and ignores what came before the first sample", () => {
		const since = CURRENT - 100;
		const result = summariseUptime(slots(since, CURRENT - 4), since, NOW);
		expect(result.incidents).toEqual([{ from: "2026-12-06T11:40:00.000Z", to: "2026-12-06T12:00:00.000Z", minutes: 20 }]);
		expect(result.uptime.day).toBe(96);
		expect(result.uptime.quarter).toBe(96);
	});

	it("looks 30 days back for incidents and keeps at most 20", () => {
		const since = CURRENT - 80 * 288;
		const missing: number[] = [];
		// A two-slot gap every 12 hours for 40 days.
		for (let slot = CURRENT - 40 * 288; slot < CURRENT - 10; slot += 144) missing.push(slot, slot + 1);
		const all = summariseUptime(slots(since, CURRENT, missing), since, NOW);
		expect(all.incidents).toHaveLength(INCIDENT_LIMIT);
		expect(all.incidents[0]!.from > all.incidents[1]!.from).toBe(true);

		const longAgo = CURRENT - 35 * 288;
		const one = summariseUptime(slots(since, CURRENT, [longAgo, longAgo + 1, longAgo + 2]), since, NOW);
		expect(one.incidents).toEqual([]);
		expect(one.uptime.month).toBe(100);
		expect(one.uptime.quarter).toBeLessThan(100);
	});

	it("ignores duplicate samples and samples outside the 90 days", () => {
		const since = CURRENT - 200 * 288;
		const result = summariseUptime([...slots(CURRENT - 90 * 288, CURRENT), CURRENT - 1, since], since, NOW);
		expect(result.uptime.quarter).toBe(100);
		expect(result.days[0]).toEqual({ date: "2026-09-08", expected: 288, seen: 288 });
	});
});

describe("recordUptimeSample", () => {
	beforeEach(async () => {
		await resetDb();
	});

	it("writes one row per slot, on the five-minute grid", async () => {
		await recordUptimeSample(prisma, new Date(NOW));
		await recordUptimeSample(prisma, new Date(NOW + 60_000));
		await recordUptimeSample(prisma, new Date(NOW + UPTIME_SLOT_MS));
		const rows = await prisma.uptimeSample.findMany({ orderBy: { at: "asc" } });
		expect(rows.map(row => row.at.toISOString())).toEqual(["2026-12-06T12:00:00.000Z", "2026-12-06T12:05:00.000Z"]);
		expect(rows.every(row => row.dbMs >= 0)).toBe(true);
	});

	it("drops the samples past the keep time, except the first one", async () => {
		const at = (days: number) => new Date(slotOf(NOW - days * DAY_MS) * UPTIME_SLOT_MS);
		await prisma.uptimeSample.createMany({
			data: [UPTIME_KEEP_DAYS + 30, UPTIME_KEEP_DAYS + 1, UPTIME_KEEP_DAYS - 1].map(days => ({ at: at(days), dbMs: 1 }))
		});
		await recordUptimeSample(prisma, new Date(NOW));
		const rows = await prisma.uptimeSample.findMany({ orderBy: { at: "asc" } });
		expect(rows.map(row => row.at.getTime())).toEqual([at(UPTIME_KEEP_DAYS + 30).getTime(), at(UPTIME_KEEP_DAYS - 1).getTime(), CURRENT * UPTIME_SLOT_MS]);
	});
});

describe("GET /status/summary", () => {
	beforeEach(async () => {
		await resetDb();
		resetStatusCache();
	});

	it("answers a visitor with the documented fields and nothing else", async () => {
		const now = Date.now();
		const current = slotOf(now);
		await prisma.uptimeSample.createMany({
			data: slots(current - 12, current, [current - 5, current - 4]).map(slot => ({ at: new Date(slot * UPTIME_SLOT_MS), dbMs: 2 }))
		});
		const res = await (await agent()).get("/status/summary");
		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(Object.keys(res.body).sort()).toEqual(["days", "incidents", "knownIssues", "lastSnapshotAt", "now", "since", "state", "uptime"]);
		expect(res.body.state).toBe("operational");
		expect(res.body.since).toBe(new Date((current - 12) * UPTIME_SLOT_MS).toISOString());
		expect(Math.abs(Date.parse(res.body.now) - now)).toBeLessThan(60_000);
		// 10 of 12 slots, unless the clock moved to the next slot meanwhile.
		expect(res.body.uptime.day).toBeGreaterThan(76);
		expect(res.body.uptime.day).toBeLessThan(84);
		expect(res.body.uptime.quarter).toBe(res.body.uptime.day);
		expect(res.body.days).toHaveLength(90);
		expect(Object.keys(res.body.days[89]).sort()).toEqual(["date", "expected", "seen"]);
		expect(res.body.days[89].date).toBe(new Date(now).toISOString().slice(0, 10));
		expect(res.body.incidents[0]).toEqual({
			from: new Date((current - 5) * UPTIME_SLOT_MS).toISOString(),
			to: new Date((current - 3) * UPTIME_SLOT_MS).toISOString(),
			minutes: 10
		});
		expect(res.body.lastSnapshotAt).toBeNull();
	});

	it("answers without any sample", async () => {
		const res = await (await agent()).get("/status/summary");
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ state: "operational", since: null, uptime: { day: null, week: null, month: null, quarter: null }, incidents: [] });
	});

	it("keeps one answer for 60 s", async () => {
		const a = await agent();
		const first = await a.get("/status/summary");
		await prisma.uptimeSample.create({ data: { at: new Date((slotOf(Date.now()) - 3) * UPTIME_SLOT_MS), dbMs: 1 } });
		const second = await a.get("/status/summary");
		expect(second.body).toEqual(first.body);
		expect(second.body.since).toBeNull();

		const later = await getStatusSummary(prisma, new Date(Date.now() + UPTIME_CACHE_MS));
		expect(later.since).not.toBeNull();
	});

	it("says degraded, with the last numbers, when the database does not answer", async () => {
		await prisma.uptimeSample.create({ data: { at: new Date((CURRENT - 3) * UPTIME_SLOT_MS), dbMs: 1 } });
		const good = await getStatusSummary(prisma, new Date(NOW));
		expect(good.state).toBe("operational");

		const broken = { $queryRaw: () => Promise.reject(new Error("down")) } as unknown as PrismaClient;
		const bad = await getStatusSummary(broken, new Date(NOW + UPTIME_CACHE_MS));
		expect(bad.state).toBe("degraded");
		expect(bad.since).toBe(good.since);
		expect(bad.days).toEqual(good.days);

		resetStatusCache();
		const empty = await getStatusSummary(broken, new Date(NOW));
		expect(empty).toMatchObject({ state: "degraded", since: null, incidents: [] });
	});
});
