import { normalizeCidr, parseCidr } from "cidr-tools";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createUser, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { AuthService } from "../../src/services/auth.js";

/*
 * The IP-ban check on every paint (audit P-2). Since Phase 3 it bounds the
 * list-range scan by the widest list range W and looks up user bans by their
 * exact cidr. These tests lock that it gives the same answers as the query
 * before P-2 for nested, overlapping, adjacent and malformed ranges, IPv4 and
 * IPv6, list rows (userId NULL) and user-ban rows (userId set).
 */

const V4_SPACE = 2n ** 32n;
const V6_SPACE = 2n ** 128n;

function v4(value: bigint): string {
	const n = Number(value);
	return [24, 16, 8, 0].map(shift => (n >>> shift) & 255)
		.join(".");
}

function v6(value: bigint): string {
	const groups: string[] = [];
	for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(((value >> shift) & 0xFFFFn).toString(16));
	return groups.join(":");
}

function bytes16(value: bigint): Buffer {
	const out = Buffer.alloc(16);
	for (let i = 15; i >= 0; i--) {
		out[i] = Number(value & 0xFFn);
		value >>= 8n;
	}
	return out;
}

function startOf(ip: string): bigint {
	return parseCidr(normalizeCidr(`${ip}/${ip.includes(":") ? 128 : 32}`)).start;
}

/** getBan before audit P-2, on the same data (the reference). */
async function oldGetBan(ip: string): Promise<string | null> {
	const isIPv6 = ip.includes(":");
	const cidr = normalizeCidr(`${ip}/${isIPv6 ? "128" : "32"}`);
	const start = startOf(ip);
	if (isIPv6) {
		const ipBytes = bytes16(start);
		const rows = await prisma.$queryRaw<{ suspensionReason: string }[]>`
			SELECT id, suspensionReason FROM BannedIP
			WHERE (userId IS NULL OR (userId IS NOT NULL AND cidr = ${cidr}))
			AND ipv6Min <= ${ipBytes} AND ipv6Max >= ${ipBytes}
			LIMIT 1
		`;
		return rows[0]?.suspensionReason ?? null;
	}
	const ipNum = Number(start);
	const row = await prisma.bannedIP.findFirst({
		where: {
			OR: [
				{ userId: null, ipv4Min: { lte: ipNum }, ipv4Max: { gte: ipNum } },
				{ userId: { not: null }, cidr, ipv4Min: { lte: ipNum }, ipv4Max: { gte: ipNum } }
			]
		}
	});
	return row?.suspensionReason ?? null;
}

/** Reasons of every row the old query could return (it had no ORDER BY). */
async function matchingReasons(ip: string): Promise<Set<string>> {
	const isIPv6 = ip.includes(":");
	const cidr = normalizeCidr(`${ip}/${isIPv6 ? "128" : "32"}`);
	const start = startOf(ip);
	const rows = isIPv6
		? await prisma.$queryRaw<{ suspensionReason: string }[]>`
			SELECT suspensionReason FROM BannedIP
			WHERE (userId IS NULL OR cidr = ${cidr}) AND ipv6Min <= ${bytes16(start)} AND ipv6Max >= ${bytes16(start)}`
		: await prisma.$queryRaw<{ suspensionReason: string }[]>`
			SELECT suspensionReason FROM BannedIP
			WHERE (userId IS NULL OR cidr = ${cidr}) AND ipv4Min <= ${Number(start)} AND ipv4Max >= ${Number(start)}`;
	return new Set(rows.map(row => row.suspensionReason));
}

interface RangeRow {
	cidr: string;
	lo: bigint;
	hi: bigint;
	reason: string;
	user?: boolean;
}

/** IPv4 rows: nested, overlapping, adjacent, at both ends of the space, malformed (min > max). */
const V4_ROWS: RangeRow[] = [
	{ cidr: "10.0.0.0/8", lo: startOf("10.0.0.0"), hi: startOf("10.255.255.255"), reason: "ip-list" },
	{ cidr: "10.1.0.0/16", lo: startOf("10.1.0.0"), hi: startOf("10.1.255.255"), reason: "bot" },
	{ cidr: "10.1.2.0/24", lo: startOf("10.1.2.0"), hi: startOf("10.1.2.255"), reason: "ip-list" },
	{ cidr: "10.1.2.3/32", lo: startOf("10.1.2.3"), hi: startOf("10.1.2.3"), reason: "griefing" },
	{ cidr: "20.0.0.0-20.0.0.100", lo: startOf("20.0.0.0"), hi: startOf("20.0.0.100"), reason: "ip-list" },
	{ cidr: "20.0.0.50-20.0.1.10", lo: startOf("20.0.0.50"), hi: startOf("20.0.1.10"), reason: "bot" },
	{ cidr: "20.0.1.11-20.0.1.20", lo: startOf("20.0.1.11"), hi: startOf("20.0.1.20"), reason: "doxxing" },
	{ cidr: "0.0.0.1-0.0.0.5", lo: 1n, hi: 5n, reason: "ip-list" },
	{ cidr: "255.255.255.0/24", lo: startOf("255.255.255.0"), hi: V4_SPACE - 1n, reason: "ip-list" },
	{ cidr: "30.0.0.10-30.0.0.5", lo: startOf("30.0.0.10"), hi: startOf("30.0.0.5"), reason: "bot" },
	{ cidr: "100.64.0.0/10", lo: startOf("100.64.0.0"), hi: startOf("100.127.255.255"), reason: "ip-list" },
	{ cidr: "100.100.0.0/16", lo: startOf("100.100.0.0"), hi: startOf("100.100.255.255"), reason: "bot" },
	{ cidr: "60.0.0.1/32", lo: startOf("60.0.0.1"), hi: startOf("60.0.0.1"), reason: "ip-list" },
	// User-ban rows: only the exact /32 in `cidr` counts.
	{ cidr: "50.0.0.1/32", lo: startOf("50.0.0.1"), hi: startOf("50.0.0.1"), reason: "bot", user: true },
	{ cidr: "50.0.0.0/24", lo: startOf("50.0.0.2"), hi: startOf("50.0.0.2"), reason: "griefing", user: true },
	{ cidr: "50.0.1.0/24", lo: startOf("50.0.1.0"), hi: startOf("50.0.1.255"), reason: "doxxing", user: true },
	{ cidr: "10.1.2.3/32", lo: startOf("10.1.2.3"), hi: startOf("10.1.2.3"), reason: "multi-accounting", user: true },
	{ cidr: "20.0.0.70/32", lo: startOf("20.0.0.70"), hi: startOf("20.0.0.70"), reason: "hate-speech", user: true }
];

const V6_ROWS: RangeRow[] = [
	{ cidr: "2001:db8::/32", lo: startOf("2001:db8::"), hi: startOf("2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"), reason: "ip-list" },
	{ cidr: "2001:db8:1::/48", lo: startOf("2001:db8:1::"), hi: startOf("2001:db8:1:ffff:ffff:ffff:ffff:ffff"), reason: "bot" },
	{ cidr: "2001:db9::1-2001:db9::ff", lo: startOf("2001:db9::1"), hi: startOf("2001:db9::ff"), reason: "ip-list" },
	{ cidr: "2001:db9::80-2001:db9::1ff", lo: startOf("2001:db9::80"), hi: startOf("2001:db9::1ff"), reason: "bot" },
	{ cidr: "fd00::/8", lo: startOf("fd00::"), hi: startOf("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"), reason: "ip-list" },
	{ cidr: "::1-::5", lo: 1n, hi: 5n, reason: "ip-list" },
	{ cidr: "ffff::/16", lo: startOf("ffff::"), hi: V6_SPACE - 1n, reason: "ip-list" },
	{ cidr: "2001:dba::5/128", lo: startOf("2001:dba::5"), hi: startOf("2001:dba::5"), reason: "bot", user: true },
	{ cidr: "2001:dbb::/64", lo: startOf("2001:dbb::"), hi: startOf("2001:dbb::ffff:ffff:ffff:ffff"), reason: "doxxing", user: true },
	{ cidr: "2001:db8:1::9/128", lo: startOf("2001:db8:1::9"), hi: startOf("2001:db8:1::9"), reason: "griefing", user: true }
];

/** Both edges of every row, one step inside and outside, and the middle. */
function probes(rows: RangeRow[], space: bigint): bigint[] {
	const values = new Set<bigint>();
	for (const row of rows) {
		for (const value of [row.lo - 1n, row.lo, row.lo + 1n, (row.lo + row.hi) / 2n, row.hi - 1n, row.hi, row.hi + 1n]) {
			// 0 is refused as unparsable by getBan itself (before and after).
			if (value > 0n && value < space) values.add(value);
		}
	}
	return [...values];
}

describe("AuthService.getBan with the bounded list lookup (audit P-2)", () => {
	const auth = new AuthService(prisma);
	let ownerId: number;

	async function insert(row: RangeRow): Promise<number> {
		const isIPv6 = row.cidr.includes(":");
		const created = await prisma.bannedIP.create({
			data: {
				cidr: row.cidr,
				suspensionReason: row.reason,
				userId: row.user ? ownerId : null,
				...(isIPv6
					? { ipv6Min: new Uint8Array(bytes16(row.lo)), ipv6Max: new Uint8Array(bytes16(row.hi)) }
					: { ipv4Min: Number(row.lo), ipv4Max: Number(row.hi) })
			}
		});
		return created.id;
	}

	async function expectSameAnswer(ip: string): Promise<void> {
		const now = await auth.getBan({ ip });
		const before = await oldGetBan(ip);
		expect(now === null, ip).toBe(before === null);
		if (now) expect([...await matchingReasons(ip)], ip).toContain(now.reason);
	}

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		ownerId = (await createUser()).id;
		for (const row of [...V4_ROWS, ...V6_ROWS]) await insert(row);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("gives the old answer for every edge of every IPv4 row", async () => {
		const addresses = probes(V4_ROWS, V4_SPACE);
		expect(addresses.length).toBeGreaterThan(80);
		for (const value of addresses) await expectSameAnswer(v4(value));
	});

	it("gives the old answer for every edge of every IPv6 row", async () => {
		const addresses = probes(V6_ROWS, V6_SPACE);
		expect(addresses.length).toBeGreaterThan(40);
		for (const value of addresses) await expectSameAnswer(v6(value));
	});

	it("gives the old answer for unlisted, private and random addresses", async () => {
		let seed = 12_345;
		const random = () => {
			seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
			return seed;
		};
		const addresses = ["200.0.0.1", "192.168.1.10", "127.0.0.1", "2001:db8::1", "::ffff:1.2.3.4", "fe80::1"];
		for (let i = 0; i < 60; i++) addresses.push(v4(BigInt(random() || 1)));
		for (const ip of addresses) await expectSameAnswer(ip);
	});

	it("answers with the list reason when a list row and a user ban cover the address", async () => {
		// 10.1.2.3 is in four nested list rows and has a user ban: a list row answers.
		const reason = (await auth.getBan({ ip: "10.1.2.3" }))?.reason;
		expect(["ip-list", "bot", "griefing"]).toContain(reason);
		// Only the user ban covers 50.0.0.1.
		expect(await auth.getBan({ ip: "50.0.0.1" })).toEqual({ reason: "bot" });
		// A user-ban row matches only its exact /32 cidr, never its range.
		expect(await auth.getBan({ ip: "50.0.0.2" })).toBeNull();
		expect(await auth.getBan({ ip: "50.0.1.7" })).toBeNull();
		expect(await auth.getBan({ ip: "2001:dbb::7" })).toBeNull();
		expect(await auth.getBan({ ip: "2001:dba::5" })).toEqual({ reason: "bot" });
	});

	it("sends one statement per check while the table is unchanged", async () => {
		await auth.getBan({ ip: "200.0.0.2" });
		const query = vi.spyOn(prisma, "$queryRaw");
		await auth.getBan({ ip: "200.0.0.3" });
		await auth.getBan({ ip: "2001:db8::7" });
		expect(query).toHaveBeenCalledTimes(2);
	});

	it("sees a new list row that is wider than every earlier one at the next check", async () => {
		expect(await auth.getBan({ ip: "120.200.0.1" })).toBeNull();
		const id = await insert({ cidr: "120.0.0.0/8", lo: startOf("120.0.0.0"), hi: startOf("120.255.255.255"), reason: "ip-list" });
		expect(await auth.getBan({ ip: "120.200.0.1" })).toEqual({ reason: "ip-list" });
		await expectSameAnswer("120.255.255.255");
		await prisma.bannedIP.delete({ where: { id } });
		expect(await auth.getBan({ ip: "120.200.0.1" })).toBeNull();
	});

	it("sees a new wide IPv6 list row at the next check", async () => {
		expect(await auth.getBan({ ip: "3000:1::1" })).toBeNull();
		const id = await insert({ cidr: "3000::/16", lo: startOf("3000::"), hi: startOf("3000:ffff:ffff:ffff:ffff:ffff:ffff:ffff"), reason: "bot" });
		expect(await auth.getBan({ ip: "3000:1::1" })).toEqual({ reason: "bot" });
		await prisma.bannedIP.delete({ where: { id } });
		expect(await auth.getBan({ ip: "3000:1::1" })).toBeNull();
	});

	it("drops a deleted row at once, also when it was the widest one", async () => {
		const id = await insert({ cidr: "1.0.0.0/7", lo: startOf("1.0.0.0"), hi: startOf("1.255.255.255") + (1n << 24n), reason: "bot" });
		expect(await auth.getBan({ ip: "2.0.0.9" })).toEqual({ reason: "bot" });
		// A later row keeps MAX(id) away from the deleted one.
		const later = await insert({ cidr: "70.0.0.1/32", lo: startOf("70.0.0.1"), hi: startOf("70.0.0.1"), reason: "bot" });
		await prisma.bannedIP.delete({ where: { id } });
		expect(await auth.getBan({ ip: "2.0.0.9" })).toBeNull();
		await prisma.bannedIP.delete({ where: { id: later } });
	});

	it("falls back to the unbounded query when the table keeps changing under the check", async () => {
		const original = prisma.$queryRaw.bind(prisma) as unknown as (...args: unknown[]) => Promise<unknown>;
		const query = vi.spyOn(prisma, "$queryRaw").mockImplementation(((...args: unknown[]) => {
			const [strings] = args as [TemplateStringsArray];
			if (Array.isArray(strings) && strings.join("?").includes("AS listReason")) {
				// Every bounded check reports another MAX(id).
				return Promise.resolve([{ maxId: -1, listReason: null, userReason: null }]);
			}
			return original(...args);
		}) as never);
		expect(await auth.getBan({ ip: "10.9.9.9" })).toEqual({ reason: "ip-list" });
		expect(await auth.getBan({ ip: "200.0.0.4" })).toBeNull();
		expect(await auth.getBan({ ip: "2001:db8:1::5" })).not.toBeNull();
		expect(query.mock.calls.length).toBeGreaterThan(3);
	});
});
