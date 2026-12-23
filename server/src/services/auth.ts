import { JwtPayload } from "jsonwebtoken";
import { Prisma, PrismaClient } from "@prisma/client";
import { BanReason, UserRole } from "../types/index.js";
import { normalizeCidr, parseCidr } from "cidr-tools";
import { UserService } from "./user.js";
import { isStaffRole } from "../utils/roles.js";

export interface AuthToken extends JwtPayload {
	userId: number;
	sessionId: string;
	role: UserRole;
}

export interface Ban {
	reason: BanReason;
}

const banReasonMessages = new Map<BanReason, string>([
	[BanReason.InappropriateContent, "Inappropriate content"],
	[BanReason.HateSpeech, "Hate speech"],
	[BanReason.Doxxing, "Doxxing"],
	[BanReason.Bot, "Botting"],
	[BanReason.Griefing, "Griefing"],
	[BanReason.MultiAccounting, "Multi-accounting"],
	[BanReason.Other, "Other"],
	[BanReason.IPList, "VPNs are not permitted"]
]);

const BLOCK_TOR = process.env["BLOCK_TOR"] === "1";

/**
 * The same-address cascade bans at most this many other accounts per address
 * (audit X-11, owner decision Q7). More accounts on one address point to a
 * shared network (CGNAT, a school, a café), so the cascade then bans none of
 * them: picking "the first five" would punish players chosen by id order.
 */
export const IP_CASCADE_MAX_ACCOUNTS = 5;

function ipv6ToUint8Array(value: bigint): Uint8Array {
	const bytes = new Uint8Array(16);
	for (let i = 15; i >= 0; i--) {
		bytes[i] = Number(value & 0xFFn);
		value >>= 8n;
	}
	return bytes;
}

function uint8ArrayToBigInt(bytes: Uint8Array): bigint {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) | BigInt(byte);
	return value;
}

// The IP-ban check (audit P-2). A list row (userId NULL) bans every address
// in [min, max]; a user-ban row bans only the exact address of its `cidr`.
// The old single query (an OR of both kinds) let MariaDB read up to all
// 183,820 rows per paint. Now one statement does:
//
// - user bans: equality on the `cidr` index;
// - list rows: a covering row starts at most W before the address, where W
//   is the widest list range, so the range scan on (ipv4Min, ipv4Max) is
//   bounded to [ip - W, ip] instead of [0, ip].
//
// W is cached per database client together with MAX(id) of the table. Every
// check reads MAX(id) in the same statement and reloads W when it changed:
// list rows are only inserted (scripts/import-ip-list.ts, new ids) or deleted
// (W then stays an upper bound). A full reload also runs every
// LIST_WIDTH_TTL_MS as a safety net.

/** Longest time a cached list width is used without a full reload. */
const LIST_WIDTH_TTL_MS = 10 * 60_000;
/** Reloads per check before it falls back to the unbounded query. */
const LIST_WIDTH_RELOADS = 2;

interface ListWidths {
	/** MAX(id) of BannedIP when the widths were read. */
	maxId: number;
	/** Widest IPv4 list range (max - min). */
	v4: number;
	/** Widest IPv6 list range (max - min). */
	v6: bigint;
	loadedAt: number;
}

interface ListWidthState {
	widths: ListWidths | null;
	loading: Promise<ListWidths> | null;
}

const listWidthStates = new WeakMap<PrismaClient, ListWidthState>();

function listWidthState(prisma: PrismaClient): ListWidthState {
	let state = listWidthStates.get(prisma);
	if (!state) {
		state = { widths: null, loading: null };
		listWidthStates.set(prisma, state);
	}
	return state;
}

async function readListWidths(prisma: PrismaClient): Promise<ListWidths> {
	// MAX(id) in the same statement as the IPv4 width. A row inserted later
	// has a larger id, so the next check sees the change.
	const [head] = await prisma.$queryRaw<{ maxId: unknown; v4: unknown }[]>`
		SELECT MAX(id) AS maxId,
			MAX(CASE WHEN userId IS NULL THEN CAST(ipv4Max AS SIGNED) - CAST(ipv4Min AS SIGNED) END) AS v4
		FROM BannedIP
	`;
	const v6Rows = await prisma.$queryRaw<{ lo: Uint8Array; hi: Uint8Array }[]>`
		SELECT ipv6Min AS lo, ipv6Max AS hi FROM BannedIP
		WHERE userId IS NULL AND ipv6Min IS NOT NULL AND ipv6Max IS NOT NULL
	`;
	let v6 = 0n;
	for (const row of v6Rows) {
		const width = uint8ArrayToBigInt(row.hi) - uint8ArrayToBigInt(row.lo);
		if (width > v6) v6 = width;
	}
	return {
		maxId: Number(head?.maxId ?? 0),
		v4: Math.max(0, Number(head?.v4 ?? 0)),
		v6,
		loadedAt: Date.now()
	};
}

/** Single-flight reload of the list widths of one client. */
function reloadListWidths(prisma: PrismaClient): Promise<ListWidths> {
	const state = listWidthState(prisma);
	state.loading ??= readListWidths(prisma)
		.then(widths => {
			state.widths = widths;
			return widths;
		})
		.finally(() => {
			state.loading = null;
		});
	return state.loading;
}

async function currentListWidths(prisma: PrismaClient): Promise<ListWidths> {
	const { widths } = listWidthState(prisma);
	if (widths && Date.now() - widths.loadedAt < LIST_WIDTH_TTL_MS) return widths;
	return await reloadListWidths(prisma);
}

interface BanLookupRow {
	maxId: unknown;
	listReason: string | null;
	userReason: string | null;
}

export class AuthService {
	private readonly userService: UserService;

	constructor(private prisma: PrismaClient, userService?: UserService) {
		this.userService = userService ?? new UserService(prisma);
	}

	/** `skipList`: leave out the imported VPN list (services/vpn-allowance.ts); every other rule applies. */
	async getBan({ ip, country, skipList = false }: { ip: string; country?: string; skipList?: boolean }): Promise<Ban | null> {
		if (BLOCK_TOR && country === "T1") {
			return {
				reason: BanReason.IPList
			};
		}

		// Validate IP address format
		if (!ip || typeof ip !== "string" || ip.length < 7 || (!ip.includes(".") && !ip.includes(":"))) {
			console.warn(`Invalid IP address format: ${ip}`);
			return null;
		}

		const isIPv6 = ip.includes(":");
		const cidr = normalizeCidr(`${ip}/${isIPv6 ? "128" : "32"}`);
		const { start } = parseCidr(cidr);
		if (!start) {
			console.warn(`Failed to parse IP: ${ip}`);
			return null;
		}

		const lookup = isIPv6
			? (widths: ListWidths) => this.lookupIPv6(cidr, start, widths)
			: (widths: ListWidths) => this.lookupIPv4(cidr, Number(start), widths);

		let widths = await currentListWidths(this.prisma);
		for (let reloads = 0; ; reloads++) {
			const row = await lookup(widths);
			if (Number(row.maxId ?? 0) === widths.maxId) {
				// A list row first: the old single query mostly found it first.
				const reason = (skipList ? null : row.listReason) ?? row.userReason;
				return reason === null ? null : { reason: reason as BanReason };
			}
			// Rows were added or removed since W was read.
			if (reloads >= LIST_WIDTH_RELOADS) break;
			widths = await reloadListWidths(this.prisma);
		}
		// The table keeps changing under the check: the unbounded query.
		const reason = await this.lookupUnbounded(cidr, isIPv6, start, skipList);
		return reason === null ? null : { reason: reason as BanReason };
	}

	private async lookupIPv4(cidr: string, ip: number, widths: ListWidths): Promise<BanLookupRow> {
		const lo = Math.max(0, ip - widths.v4);
		const rows = await this.prisma.$queryRaw<BanLookupRow[]>`
			SELECT (SELECT MAX(id) FROM BannedIP) AS maxId,
				(SELECT suspensionReason FROM BannedIP
					WHERE userId IS NULL AND ipv4Min BETWEEN ${lo} AND ${ip} AND ipv4Max >= ${ip}
					LIMIT 1) AS listReason,
				(SELECT suspensionReason FROM BannedIP
					WHERE cidr = ${cidr} AND userId IS NOT NULL AND ipv4Min <= ${ip} AND ipv4Max >= ${ip}
					LIMIT 1) AS userReason
		`;
		return rows[0]!;
	}

	private async lookupIPv6(cidr: string, ip: bigint, widths: ListWidths): Promise<BanLookupRow> {
		const ipBytes = Buffer.from(ipv6ToUint8Array(ip));
		const loBytes = Buffer.from(ipv6ToUint8Array(ip > widths.v6 ? ip - widths.v6 : 0n));
		const rows = await this.prisma.$queryRaw<BanLookupRow[]>`
			SELECT (SELECT MAX(id) FROM BannedIP) AS maxId,
				(SELECT suspensionReason FROM BannedIP
					WHERE userId IS NULL AND ipv6Min BETWEEN ${loBytes} AND ${ipBytes} AND ipv6Max >= ${ipBytes}
					LIMIT 1) AS listReason,
				(SELECT suspensionReason FROM BannedIP
					WHERE cidr = ${cidr} AND userId IS NOT NULL AND ipv6Min <= ${ipBytes} AND ipv6Max >= ${ipBytes}
					LIMIT 1) AS userReason
		`;
		return rows[0]!;
	}

	/** The query before audit P-2: exact without W, but it can read the whole table. */
	private async lookupUnbounded(cidr: string, isIPv6: boolean, start: bigint, skipList: boolean): Promise<string | null> {
		const range = isIPv6
			? Prisma.sql`ipv6Min <= ${Buffer.from(ipv6ToUint8Array(start))} AND ipv6Max >= ${Buffer.from(ipv6ToUint8Array(start))}`
			: Prisma.sql`ipv4Min <= ${Number(start)} AND ipv4Max >= ${Number(start)}`;
		const rows = await this.prisma.$queryRaw<{ suspensionReason: string }[]>`
			SELECT suspensionReason FROM BannedIP
			WHERE (${skipList ? Prisma.sql`FALSE` : Prisma.sql`userId IS NULL`} OR (userId IS NOT NULL AND cidr = ${cidr})) AND ${range}
			LIMIT 1
		`;
		return rows[0]?.suspensionReason ?? null;
	}

	async banUser(userId: number, state: boolean, reason: BanReason | null) {
		console.log(`${state ? "Banning" : "Unbanning"} IPs of user ${userId}`);

		if (state) {
			const user = await this.prisma.user.findUnique({
				where: { id: userId },
				select: {
					registrationIP: true,
					lastIP: true
				}
			});
			if (!user) {
				throw new Error("User not found");
			}

			const ips = [...new Set([user.registrationIP, user.lastIP]
				.filter(Boolean) as string[])];
			for (const ip of ips) {
				const isIPv6 = ip.includes(":");
				const cidr = normalizeCidr(`${ip}/${isIPv6 ? "128" : "32"}`);
				const { start } = parseCidr(cidr);
				if (!start) {
					console.warn("Attempted to ban invalid IP:", ip);
					continue;
				}

				let bannedIPs: number;

				if (isIPv6) {
					const ipBytes = Buffer.from(ipv6ToUint8Array(start));
					bannedIPs = await this.prisma.bannedIP.count({
						where: {
							userId,
							cidr,
							ipv6Min: ipBytes,
							ipv6Max: ipBytes
						},
						take: 1
					});

					if (bannedIPs === 0) {
						console.log(`Banning ${cidr}`);
						await this.prisma.bannedIP.create({
							data: {
								cidr,
								suspensionReason: reason!,
								userId,
								ipv6Min: ipBytes,
								ipv6Max: ipBytes
							}
						});
					}
				} else {
					const ipNum = Number(start);
					bannedIPs = await this.prisma.bannedIP.count({
						where: {
							userId,
							cidr,
							ipv4Min: ipNum,
							ipv4Max: ipNum
						},
						take: 1
					});

					if (bannedIPs === 0) {
						console.log(`Banning ${cidr}`);
						await this.prisma.bannedIP.create({
							data: {
								cidr,
								suspensionReason: reason!,
								userId,
								ipv4Min: ipNum,
								ipv4Max: ipNum
							}
						});
					}
				}

				await this.cascadeBan(userId, ip, cidr, reason);
			}
		} else {
			// Audit BUG-13: players banned only because they shared this
			// user's address are unbanned with them (their pixels come back
			// through the regular unban path).
			const victims = await this.prisma.user.findMany({
				where: { bannedViaUserId: userId, banned: true },
				select: { id: true }
			});
			for (const victim of victims) {
				console.log(`Unbanning ${victim.id} (banned via user ${userId})`);
				await this.userService.ban(victim.id, false, null, true);
			}
			await this.prisma.user.updateMany({ where: { bannedViaUserId: userId }, data: { bannedViaUserId: null } });
			// Only this user's own rows go (audit X-13). A cascade victim who is
			// unbanned on their own has no rows: the origin's row keeps the
			// shared address banned until the origin is unbanned too.
			await this.releaseAddressesOf(userId);
		}
	}

	/**
	 * The same-address cascade of one ban (audit X-11, owner decision Q7):
	 * bans the other accounts that registered on or last used `ip`, but never
	 * a staff account, and none at all when more than IP_CASCADE_MAX_ACCOUNTS
	 * share the address. Cascade bans are recursive, so they start no cascade
	 * of their own. The list of banned accounts goes to the log.
	 */
	private async cascadeBan(originId: number, ip: string, cidr: string, reason: BanReason | null): Promise<void> {
		const sharing = await this.prisma.user.findMany({
			where: {
				OR: [
					{ registrationIP: ip },
					{ lastIP: ip }
				],
				banned: false
			},
			select: {
				id: true,
				name: true,
				nickname: true,
				role: true
			}
		});
		const staff = sharing.filter(user => isStaffRole(user.role));
		const candidates = sharing.filter(user => !isStaffRole(user.role));
		if (staff.length > 0) {
			console.log(`[Ban] IP cascade from user ${originId} on ${cidr} skips ${staff.length} staff account(s): ${staff.map(user => `#${user.id}`)
				.join(", ")}`);
		}
		if (candidates.length > IP_CASCADE_MAX_ACCOUNTS) {
			console.warn(`[Ban] IP cascade from user ${originId} on ${cidr} bans nobody: ${candidates.length} accounts share the address (limit ${IP_CASCADE_MAX_ACCOUNTS})`);
			return;
		}

		const cascaded: string[] = [];
		for (const user of candidates) {
			await this.userService.ban(user.id, true, reason, true);
			// Provenance (audit BUG-13): the unban of the origin lifts the cascade.
			const stamped = await this.prisma.user.updateMany({ where: { id: user.id, banned: true }, data: { bannedViaUserId: originId } });
			if (stamped.count > 0) {
				cascaded.push(`${user.nickname || user.name}#${user.id}`);
			}
		}
		if (cascaded.length > 0) {
			console.log(`[Ban] IP cascade from user ${originId} on ${cidr} banned ${cascaded.length} account(s): ${cascaded.join(", ")}`);
		}
	}

	/**
	 * Delete the BannedIP rows this user's ban created (audit X-13): a ban
	 * writes its rows with `userId` set to the banned user, so exactly those
	 * rows go. Imported IP-list rows (`userId` NULL) and the rows of other,
	 * still-banned users stay, even when they cover the same address.
	 */
	private async releaseAddressesOf(userId: number): Promise<void> {
		const rows = await this.prisma.bannedIP.findMany({ where: { userId }, select: { cidr: true } });
		if (rows.length === 0) return;
		console.log(`Unbanning ${rows.map(row => row.cidr)
			.join(", ")} (rows of user ${userId})`);
		await this.prisma.bannedIP.deleteMany({ where: { userId } });
	}

	messageForBanReason(reason: BanReason): string {
		return banReasonMessages.get(reason) ?? "Other";
	}
}
