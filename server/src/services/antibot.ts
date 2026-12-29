import { Prisma, PrismaClient } from "@prisma/client";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIPv6 } from "node:net";
import type { Request, Response } from "@tinyhttp/app";
import { JWT_SECRET } from "../config/auth.js";
import { envNumber } from "../config/env.js";
import { rateLimitKey } from "./rate-limiter.js";
import { isStaffRole } from "../utils/roles.js";

/**
 * Anti-bot layer (vibeplace). Everything here is OFF unless its setting is
 * set, so a server without these keys behaves exactly as before.
 *
 * - Turnstile (TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY): the human check at
 *   signup and login, and the step-up check on paint.
 * - ANTIBOT_ENABLED=1: paint log (PaintEvent), live detectors (fixed cadence,
 *   probe-then-paint), the batch detectors (account rings, registration
 *   farms), BotFlag rows for staff review, signup signals.
 * - Step-up: with ANTIBOT_ENABLED and Turnstile, a flagged account or an
 *   account younger than ANTIBOT_NEW_ACCOUNT_HOURS must pass the human check
 *   again every ANTIBOT_VERIFY_MINUTES to paint. ANTIBOT_STEPUP=false turns
 *   only the step-up off.
 * - ANTIBOT_PAINT_TICKET=1: a paint needs a short-lived signed ticket from
 *   GET /antibot/ticket (stops raw HTTP scripts, not browser bots).
 *
 * A detector NEVER bans, times out or writes BannedIP rows (the same-address
 * cascade bans everyone behind one carrier address). It writes a BotFlag;
 * staff decide.
 *
 * Thresholds come from the openplace.live bot audit (2026-09-19): fixed
 * cadence (one request every 1.0-1.3 s, same size), probe-then-paint (1 px,
 * then all charges 29-36 s later), rotation rings (accounts on one address
 * that take turns on one tile 15-120 s apart), registration farms (accounts
 * made minutes apart on one address).
 */

// ---------------------------------------------------------------- settings

function flag(name: string): boolean {
	const value = (process.env[name] ?? "").trim()
		.toLowerCase();
	return value === "1" || value === "true" || value === "yes" || value === "on";
}

export function antibotEnabled(): boolean {
	return flag("ANTIBOT_ENABLED");
}

export function turnstileSiteKey(): string | null {
	const value = (process.env["TURNSTILE_SITE_KEY"] ?? "").trim();
	return value === "" ? null : value;
}

function turnstileSecret(): string | null {
	const value = (process.env["TURNSTILE_SECRET_KEY"] ?? "").trim();
	return value === "" ? null : value;
}

/** Both Turnstile keys are set: signup and login ask for the human check. */
export function turnstileConfigured(): boolean {
	return turnstileSiteKey() !== null && turnstileSecret() !== null;
}

export function stepUpEnabled(): boolean {
	const off = ["false", "0", "off", "no"].includes((process.env["ANTIBOT_STEPUP"] ?? "").trim()
		.toLowerCase());
	return antibotEnabled() && turnstileConfigured() && !off;
}

export function paintTicketRequired(): boolean {
	return flag("ANTIBOT_PAINT_TICKET");
}

const newAccountMs = () => envNumber("ANTIBOT_NEW_ACCOUNT_HOURS", 24, 0) * 60 * 60 * 1000;
const verifyWindowMs = () => envNumber("ANTIBOT_VERIFY_MINUTES", 30, 1) * 60 * 1000;
export const logDays = () => envNumber("ANTIBOT_LOG_DAYS", 30, 1);

// ------------------------------------------------------------- keyed hashes

function subKey(label: string): Buffer {
	return createHmac("sha256", JWT_SECRET)
		.update(`antibot:${label}`)
		.digest();
}

/**
 * A 16-hex keyed hash of the client address, IPv6 per /64 (rateLimitKey).
 * The paint log and the signal rows store only this: the same address gives
 * the same key, and nobody can read the address back from it.
 */
export function ipKey(ip: string | undefined | null): string | null {
	if (!ip) return null;
	return createHmac("sha256", subKey("ip"))
		.update(rateLimitKey(ip))
		.digest("hex")
		.slice(0, 16);
}

/** "2001:db8:1::/48" for an IPv6 address, null for IPv4 (the /48 signup counter). */
export function ipv6Prefix48(ip: string): string | null {
	const key = rateLimitKey(ip);
	if (!key.endsWith("::/64")) return null;
	const groups = key.slice(0, -"::/64".length)
		.split(":");
	if (groups.length !== 4 || !isIPv6(`${groups.join(":")}::`)) return null;
	return `${groups.slice(0, 3)
		.join(":")}::/48`;
}

/**
 * The address that one inbox receives at: lower case, +tag removed, and for
 * Gmail the dots removed and googlemail.com folded into gmail.com. Two
 * accounts with the same canonical email are the same person.
 */
export function canonicalEmail(email: string): string {
	const trimmed = email.trim()
		.toLowerCase();
	const at = trimmed.lastIndexOf("@");
	if (at <= 0) return trimmed;
	let local = trimmed.slice(0, at);
	let domain = trimmed.slice(at + 1);
	const plus = local.indexOf("+");
	if (plus > 0) local = local.slice(0, plus);
	if (domain === "googlemail.com") domain = "gmail.com";
	if (domain === "gmail.com") local = local.replaceAll(".", "");
	return `${local}@${domain}`;
}

export function canonicalEmailHash(email: string): string {
	return createHmac("sha256", subKey("email"))
		.update(canonicalEmail(email))
		.digest("hex");
}

// ----------------------------------------------------------- device cookie

export const DEVICE_COOKIE = "opd";
const DEVICE_ID = /^[\w-]{22}$/;

function readCookie(req: Request, name: string): string | undefined {
	const parsed = (req as Request & { cookies?: Record<string, string> }).cookies;
	const value = parsed?.[name];
	return typeof value === "string" ? value : undefined;
}

/** The device id of the request's `opd` cookie, or null. */
export function deviceIdOf(req: Request): string | null {
	const value = readCookie(req, DEVICE_COOKIE);
	return value && DEVICE_ID.test(value) ? value : null;
}

function deviceCookie(id: string): string {
	const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : "";
	return `${DEVICE_COOKIE}=${id}; HttpOnly; Path=/; Max-Age=${400 * 24 * 60 * 60}; SameSite=Lax${secure}`;
}

/**
 * The request's device id; a request without one gets a new random id in a
 * first-party cookie (anti-bot only). `extraCookies` are other Set-Cookie
 * values of the same answer (the session cookie), kept in the header.
 */
export function ensureDeviceId(req: Request, res: Response, extraCookies: string[] = []): string | null {
	if (!antibotEnabled()) {
		if (extraCookies.length > 0) res.setHeader("Set-Cookie", extraCookies);
		return null;
	}
	const existing = deviceIdOf(req);
	if (existing) {
		if (extraCookies.length > 0) res.setHeader("Set-Cookie", extraCookies);
		return existing;
	}
	const id = randomBytes(16)
		.toString("base64url");
	res.setHeader("Set-Cookie", [...extraCookies, deviceCookie(id)]);
	return id;
}

// -------------------------------------------------------------- Turnstile

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult = "ok" | "invalid" | "unavailable";

/** Replaceable in tests (never call Cloudflare from a test). */
export const turnstileTransport = {
	fetch: (url: string, init: RequestInit) => fetch(url, init)
};

/**
 * Server-side check of a Turnstile token (Cloudflare siteverify). "invalid":
 * missing, expired, reused or failed token. "unavailable": Cloudflare did not
 * answer; the caller decides whether that blocks (signup) or not (login,
 * step-up).
 */
export async function verifyTurnstile(token: unknown, ip: string | undefined): Promise<TurnstileResult> {
	const secret = turnstileSecret();
	if (!secret) return "ok";
	if (typeof token !== "string" || token.length === 0 || token.length > 2048) return "invalid";
	const body = new URLSearchParams({ secret, response: token });
	if (ip) body.set("remoteip", ip);
	try {
		const answer = await turnstileTransport.fetch(SITEVERIFY_URL, {
			method: "POST",
			body,
			signal: AbortSignal.timeout(8000)
		});
		if (!answer.ok) {
			console.warn(`[antibot] Turnstile siteverify answered HTTP ${answer.status}`);
			return "unavailable";
		}
		const result = await answer.json() as { success?: boolean; "error-codes"?: string[] };
		if (result.success === true) return "ok";
		const codes = result["error-codes"] ?? [];
		// A wrong secret is our fault, not the player's.
		if (codes.some(code => code === "invalid-input-secret" || code === "missing-input-secret" || code === "internal-error")) {
			console.error(`[antibot] Turnstile siteverify error: ${codes.join(", ")}`);
			return "unavailable";
		}
		return "invalid";
	} catch (error) {
		console.warn("[antibot] Turnstile siteverify unreachable:", (error as Error).message);
		return "unavailable";
	}
}

export const HUMAN_CHECK_FAILED = "Please complete the human check and try again.";

// ------------------------------------------------------- step-up state

/** userId -> time until which the account counts as verified (memory only). */
const verifiedUntil = new Map<number, number>();

export function markVerified(userId: number, now = Date.now()): number {
	const until = now + verifyWindowMs();
	verifiedUntil.set(userId, until);
	return until;
}

export function isVerified(userId: number, now = Date.now()): boolean {
	const until = verifiedUntil.get(userId);
	if (until === undefined) return false;
	if (until <= now) {
		verifiedUntil.delete(userId);
		return false;
	}
	return true;
}

/** userId -> { open flag?, read at } (60 s cache of BotFlag). */
const openFlagCache = new Map<number, { open: boolean; at: number }>();
const FLAG_CACHE_MS = 60_000;

export async function hasOpenFlag(prisma: PrismaClient, userId: number, now = Date.now()): Promise<boolean> {
	const cached = openFlagCache.get(userId);
	if (cached && now - cached.at < FLAG_CACHE_MS) return cached.open;
	const row = await prisma.botFlag.findFirst({ where: { userId, status: "open" }, select: { id: true } });
	openFlagCache.set(userId, { open: row !== null, at: now });
	return row !== null;
}

export function forgetFlagCache(userId: number): void {
	openFlagCache.delete(userId);
}

/**
 * True when this paint must wait for a human check: step-up is on, the
 * account is not staff, has not passed the check in the window, and is new
 * or has an open flag. A database error never blocks a paint (fail open).
 */
export async function requiresChallenge(prisma: PrismaClient, user: { id: number; role: string; createdAt: Date }, now = Date.now()): Promise<boolean> {
	if (!stepUpEnabled()) return false;
	if (isStaffRole(user.role)) return false;
	if (isVerified(user.id, now)) return false;
	if (now - user.createdAt.getTime() < newAccountMs()) return true;
	try {
		return await hasOpenFlag(prisma, user.id, now);
	} catch (error) {
		console.error("[antibot] flag lookup failed (paint allowed):", error);
		return false;
	}
}

// ----------------------------------------------------------- paint ticket

const TICKET_TTL_MS = 10 * 60 * 1000;

function ticketMac(payload: string): string {
	return createHmac("sha256", subKey("ticket"))
		.update(payload)
		.digest("base64url");
}

/** A signed ticket for one session, valid TICKET_TTL_MS. */
export function issuePaintTicket(userId: number, sessionId: string, now = Date.now()): { ticket: string; expiresAt: number } {
	const expiresAt = now + TICKET_TTL_MS;
	const payload = `${userId}.${expiresAt}`;
	return { ticket: `${payload}.${ticketMac(`${payload}.${sessionId}`)}`, expiresAt };
}

export function checkPaintTicket(ticket: unknown, userId: number, sessionId: string, now = Date.now()): boolean {
	if (typeof ticket !== "string" || ticket.length > 200) return false;
	const parts = ticket.split(".");
	if (parts.length !== 3) return false;
	const [id, expires, mac] = parts as [string, string, string];
	if (Number(id) !== userId || !/^\d+$/.test(expires) || Number(expires) < now) return false;
	const expected = Buffer.from(ticketMac(`${id}.${expires}.${sessionId}`));
	const given = Buffer.from(mac);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

// --------------------------------------------------------------- BotFlag

export type FlagKind = "cadence" | "probe" | "ring" | "farm";

/** Live listeners of new flags (the staff stream); set by routes/antibot.ts. */
export const flagListeners: ((flag: { userId: number; kind: FlagKind }) => void)[] = [];

/** Closes the open flags of banned accounts: whatever banned them, nothing is left to review. Returns how many. */
export async function closeFlagsOfBanned(prisma: PrismaClient, now = Date.now()): Promise<number> {
	try {
		const count = await prisma.$executeRaw`UPDATE BotFlag f JOIN User u ON u.id = f.userId SET f.status = 'actioned', f.resolvedAt = ${new Date(now)} WHERE f.status = 'open' AND u.banned = 1`;
		if (count > 0) openFlagCache.clear();
		return count;
	} catch (error) {
		console.warn("[antibot] closing flags of banned accounts failed:", error);
		return 0;
	}
}

const FLAG_KIND_NAMES: Record<string, string> = { cadence: "machine rhythm", probe: "probe then paint", ring: "account ring", farm: "signup farm" };

/** The other account ids that a ring or farm flag names. */
export function flagPartnerIds(details: unknown): number[] {
	const parsed = details as { partners?: unknown; accounts?: unknown } | null;
	const list = parsed?.partners ?? parsed?.accounts;
	return Array.isArray(list) ? list.filter((id): id is number => Number.isInteger(id)) : [];
}

/** The automatic staff note of a reviewed flag, for the account's history. */
export function flagNote(kind: string, partners: { id: number; name: string }[], outcome: "cleared" | "timeout", note: string): string {
	const together = partners.length > 0
		? ` together with ${partners.map(partner => `${partner.name} (#${partner.id})`)
			.join(", ")}`
		: "";
	const end = outcome === "cleared" ? "Dismissed, not confirmed as a bot." : "Timed out for 3 days.";
	return `Triggered the anti-bot system${together}: ${FLAG_KIND_NAMES[kind] ?? kind}. ${end}${note ? ` ${note}` : ""}`.slice(0, 2000);
}

const REVIEWED_QUIET_MS = 24 * 60 * 60 * 1000;

/**
 * True when staff dismissed (or timed out) the same finding in the last 24
 * hours. The detectors look back a day, so without this the flag came back
 * minutes after the decision. A new linked account is a new finding.
 */
async function alreadyReviewed(prisma: PrismaClient, userId: number, kind: FlagKind, details: Record<string, unknown>, now: number): Promise<boolean> {
	const reviewed = await prisma.botFlag.findFirst({
		where: { userId, kind, status: { in: ["cleared", "timeout"] }, resolvedAt: { gte: new Date(now - REVIEWED_QUIET_MS) } },
		orderBy: { id: "desc" },
		select: { details: true }
	});
	if (!reviewed) return false;
	let known: number[] = [];
	try {
		known = flagPartnerIds(JSON.parse(reviewed.details ?? "null"));
	} catch { /* cut-off evidence names nobody */ }
	return flagPartnerIds(details)
		.every(id => known.includes(id));
}

/** userId:kind -> last write; a detector writes one hit per minute at most. */
const lastFlagWrite = new Map<string, number>();

/**
 * Opens a flag, or counts one more hit on the open flag of that kind.
 * Errors are logged, never thrown (the paint already succeeded).
 */
export async function raiseFlag(prisma: PrismaClient, userId: number, kind: FlagKind, details: Record<string, unknown>, now = Date.now()): Promise<void> {
	const key = `${userId}:${kind}`;
	const last = lastFlagWrite.get(key);
	if (last !== undefined && now - last < 60_000) return;
	lastFlagWrite.set(key, now);
	try {
		// A banned account is already dealt with: the paint log still holds its
		// last day, which would open a new flag at every detector pass.
		const account = await prisma.user.findUnique({ where: { id: userId }, select: { banned: true } });
		if (!account || account.banned) return;
		const open = await prisma.botFlag.findFirst({ where: { userId, kind, status: "open" }, select: { id: true } });
		const text = JSON.stringify(details)
			.slice(0, 60_000);
		if (open) {
			await prisma.botFlag.update({ where: { id: open.id }, data: { hits: { increment: 1 }, details: text } });
			return;
		}
		if (await alreadyReviewed(prisma, userId, kind, details, now)) return;
		await prisma.botFlag.create({ data: { userId, kind, details: text } });
		openFlagCache.set(userId, { open: true, at: now });
		console.log(`[antibot] flagged user ${userId}: ${kind}`);
		for (const listener of flagListeners) listener({ userId, kind });
	} catch (error) {
		console.error(`[antibot] could not write the ${kind} flag of user ${userId}:`, error);
	}
}

// --------------------------------------------------------- live detectors

/** One paint press: the per-tile requests of one commit merge into one group. */
interface PaintGroup {
	start: number;
	last: number;
	size: number;
	commitId: string | null;
}

interface UserTrack {
	groups: PaintGroup[];
	probeDay: string;
	probeHits: number;
	lastSeen: number;
}

/** Thresholds (bot audit 2026-09-19, recommendations 3 and 4). */
export const CADENCE = {
	windowMs: 120_000,
	minGroups: 30,
	maxMedianGapMs: 1500,
	maxGapVariation: 0.35,
	minSameSizeShare: 0.6
};
export const PROBE = { minGapMs: 29_000, maxGapMs: 36_000, minBatch: 5, hitsPerDay: 5 };
const MERGE_MS = 400;

export interface Detection {
	kind: FlagKind;
	details: Record<string, unknown>;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Per-account timing detectors over the accepted paints, in memory. Pure
 * except for the clock passed in, so tests drive it directly.
 */
export class LiveDetector {
	private tracks = new Map<number, UserTrack>();

	/** Feeds one accepted paint request; returns what it detected. */
	observe(userId: number, at: number, pixels: number, commitId: string | null): Detection[] {
		let track = this.tracks.get(userId);
		if (!track) {
			track = { groups: [], probeDay: "", probeHits: 0, lastSeen: at };
			this.tracks.set(userId, track);
		}
		track.lastSeen = at;
		const previous = track.groups.at(-1);
		// The SPA sends one commit id per paint press: its per-tile requests
		// merge by id. Requests without an id (old clients, scripts) merge only
		// when they follow each other at once (one press, several tiles).
		const sameCommit = commitId !== null && previous?.commitId === commitId;
		const untaggedBurst = commitId === null && previous?.commitId === null && at - previous.last < MERGE_MS;
		if (previous && (sameCommit || untaggedBurst)) {
			previous.size += pixels;
			previous.last = at;
			return [];
		}
		track.groups.push({ start: at, last: at, size: pixels, commitId });
		// Only closed groups count (the newest one may still grow).
		const closed = track.groups.slice(0, -1);
		const found: Detection[] = [];
		const probe = this.checkProbe(track, closed);
		if (probe) found.push(probe);
		const cadence = this.checkCadence(closed, at);
		if (cadence) found.push(cadence);
		// Keep what the next checks need: the cadence window, and at least
		// the three newest groups for the probe pattern.
		const keepFrom = at - CADENCE.windowMs - 5000;
		while (track.groups.length > 3 && track.groups[0]!.start < keepFrom) track.groups.shift();
		return found;
	}

	private checkProbe(track: UserTrack, closed: PaintGroup[]): Detection | null {
		const batch = closed.at(-1);
		const probe = closed.at(-2);
		if (!batch || !probe) return null;
		const gap = batch.start - probe.start;
		if (probe.size !== 1 || batch.size < PROBE.minBatch || gap < PROBE.minGapMs || gap > PROBE.maxGapMs) return null;
		const day = new Date(batch.start)
			.toISOString()
			.slice(0, 10);
		if (track.probeDay !== day) {
			track.probeDay = day;
			track.probeHits = 0;
		}
		track.probeHits++;
		if (track.probeHits <= PROBE.hitsPerDay) return null;
		return { kind: "probe", details: { probesToday: track.probeHits, lastGapMs: gap, lastBatch: batch.size } };
	}

	private checkCadence(closed: PaintGroup[], now: number): Detection | null {
		const recent = closed.filter(group => group.start >= now - CADENCE.windowMs);
		if (recent.length < CADENCE.minGroups) return null;
		const gaps = recent.slice(1)
			.map((group, i) => group.start - recent[i]!.start);
		const medianGap = median(gaps);
		if (medianGap > CADENCE.maxMedianGapMs) return null;
		const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
		const variation = mean > 0 ? Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length) / mean : 0;
		const sizes = new Map<number, number>();
		for (const group of recent) sizes.set(group.size, (sizes.get(group.size) ?? 0) + 1);
		const [commonSize, commonCount] = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]!;
		const sameSizeShare = commonCount / recent.length;
		if (variation > CADENCE.maxGapVariation && sameSizeShare < CADENCE.minSameSizeShare) return null;
		return {
			kind: "cadence",
			details: {
				requests: recent.length,
				windowSeconds: CADENCE.windowMs / 1000,
				medianGapMs: Math.round(medianGap),
				gapVariation: Math.round(variation * 100) / 100,
				commonSize,
				sameSizeShare: Math.round(sameSizeShare * 100) / 100
			}
		};
	}

	/** Drops accounts idle for more than 10 minutes, unless they hold today's probe count. */
	sweep(now = Date.now()): void {
		const today = new Date(now)
			.toISOString()
			.slice(0, 10);
		for (const [userId, track] of this.tracks) {
			if (now - track.lastSeen > 10 * 60_000 && (track.probeHits === 0 || track.probeDay !== today)) {
				this.tracks.delete(userId);
			}
		}
	}

	size(): number {
		return this.tracks.size;
	}
}

export const liveDetector = new LiveDetector();

// ------------------------------------------------------------ paint log

export interface PaintRecord {
	userId: number;
	role: string;
	ip: string | undefined;
	deviceId: string | null;
	commitId: string | null;
	tileX: number;
	tileY: number;
	coords: number[];
	pixels: number;
}

/** A client commit id: letters, digits and dashes, at most 40. */
export function cleanCommitId(value: unknown): string | null {
	return typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : null;
}

/**
 * Logs one accepted paint and runs the live detectors (anti-bot on only).
 * Staff paints are logged but never flagged. Never throws.
 */
export async function recordPaint(prisma: PrismaClient, record: PaintRecord, now = Date.now()): Promise<void> {
	if (!antibotEnabled() || record.pixels <= 0) return;
	try {
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let maxX = 0;
		let maxY = 0;
		for (let i = 0; i + 1 < record.coords.length; i += 2) {
			const x = record.coords[i]!;
			const y = record.coords[i + 1]!;
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
		if (!Number.isFinite(minX)) {
			minX = 0;
			minY = 0;
		}
		await prisma.paintEvent.create({
			data: {
				userId: record.userId,
				createdAt: new Date(now),
				tileX: record.tileX,
				tileY: record.tileY,
				pixels: record.pixels,
				minX,
				minY,
				maxX,
				maxY,
				ipKey: ipKey(record.ip),
				deviceId: record.deviceId,
				commitId: record.commitId
			}
		});
		if (isStaffRole(record.role)) return;
		for (const detection of liveDetector.observe(record.userId, now, record.pixels, record.commitId)) {
			await raiseFlag(prisma, record.userId, detection.kind, detection.details, now);
		}
	} catch (error) {
		console.error("[antibot] paint log failed:", error);
	}
}

// -------------------------------------------------------- batch detectors

/** Ring rules: accounts that take turns on one tile from one address or device. */
export const RING = { minGapS: 15, maxGapS: 120, pairHandoffs: 10, groupHandoffs: 6, groupSize: 3, deviceHandoffs: 4 };

interface Handoff {
	a: number;
	b: number;
	sameDevice: number;
}

/**
 * Groups the handoffs into rings (accounts linked by any handoff) and returns
 * the rings that pass the rule, with their evidence. Pure.
 */
export function findRings(handoffs: Handoff[]): { members: number[]; handoffs: number; deviceHandoffs: number }[] {
	const parent = new Map<number, number>();
	const root = (id: number): number => {
		let node = id;
		while (parent.get(node) !== undefined && parent.get(node) !== node) node = parent.get(node)!;
		parent.set(id, node);
		return node;
	};
	for (const { a, b } of handoffs) {
		if (!parent.has(a)) parent.set(a, a);
		if (!parent.has(b)) parent.set(b, b);
		const ra = root(a);
		const rb = root(b);
		if (ra !== rb) parent.set(ra, rb);
	}
	const rings = new Map<number, { members: Set<number>; handoffs: number; deviceHandoffs: number }>();
	for (const { a, b, sameDevice } of handoffs) {
		const r = root(a);
		const ring = rings.get(r) ?? { members: new Set<number>(), handoffs: 0, deviceHandoffs: 0 };
		ring.members.add(a);
		ring.members.add(b);
		ring.handoffs++;
		ring.deviceHandoffs += sameDevice ? 1 : 0;
		rings.set(r, ring);
	}
	return [...rings.values()]
		.filter(ring => ring.deviceHandoffs >= RING.deviceHandoffs ||
			(ring.members.size >= RING.groupSize && ring.handoffs >= RING.groupHandoffs) ||
			ring.handoffs >= RING.pairHandoffs)
		.map(ring => ({ members: [...ring.members].sort((x, y) => x - y), handoffs: ring.handoffs, deviceHandoffs: ring.deviceHandoffs }));
}

/** Farm rules: many signups from one address in a short time, or one device. */
export const FARM = { windowMs: 2 * 60 * 60 * 1000, perAddress: 5, perDevice: 3 };

/** Accounts in a burst of FARM.perAddress signups inside FARM.windowMs from one key. Pure. */
export function findBursts(rows: { userId: number; key: string; at: number }[], min: number, windowMs: number): Map<string, number[]> {
	const byKey = new Map<string, { userId: number; at: number }[]>();
	for (const row of rows) {
		const list = byKey.get(row.key) ?? [];
		list.push(row);
		byKey.set(row.key, list);
	}
	const found = new Map<string, number[]>();
	for (const [key, list] of byKey) {
		list.sort((a, b) => a.at - b.at);
		const members = new Set<number>();
		let start = 0;
		for (let end = 0; end < list.length; end++) {
			while (list[end]!.at - list[start]!.at > windowMs) start++;
			if (end - start + 1 >= min) {
				for (let i = start; i <= end; i++) members.add(list[i]!.userId);
			}
		}
		if (members.size > 0) found.set(key, [...members].sort((a, b) => a - b));
	}
	return found;
}

/** Staff and system accounts are never flagged. */
async function flaggableUsers(prisma: PrismaClient, ids: number[]): Promise<Set<number>> {
	if (ids.length === 0) return new Set();
	const rows = await prisma.user.findMany({
		where: { id: { in: ids }, role: { notIn: ["admin", "moderator", "owner"] } },
		select: { id: true }
	});
	return new Set(rows.filter(row => row.id > 0)
		.map(row => row.id));
}

/**
 * The batch detectors over the last 24 hours (every 10 minutes when the
 * anti-bot layer is on). Returns the number of rings and farms found.
 */
export async function runBatchDetectors(prisma: PrismaClient, now = Date.now()): Promise<{ rings: number; farms: number }> {
	if (!antibotEnabled()) return { rings: 0, farms: 0 };
	await closeFlagsOfBanned(prisma, now);
	const since = new Date(now - 24 * 60 * 60 * 1000);

	// Rings: consecutive paints on one tile by two accounts that share an
	// address key or a device, 15-120 s apart.
	const rows = await prisma.$queryRaw<{ a: number; b: number; sameDevice: number | bigint }[]>`
		SELECT prevUser AS a, userId AS b, (deviceId IS NOT NULL AND deviceId = prevDevice) AS sameDevice
		FROM (
			SELECT userId, ipKey, deviceId, createdAt,
				LAG(userId) OVER (PARTITION BY tileX, tileY ORDER BY createdAt, id) AS prevUser,
				LAG(ipKey) OVER (PARTITION BY tileX, tileY ORDER BY createdAt, id) AS prevIp,
				LAG(deviceId) OVER (PARTITION BY tileX, tileY ORDER BY createdAt, id) AS prevDevice,
				LAG(createdAt) OVER (PARTITION BY tileX, tileY ORDER BY createdAt, id) AS prevAt
			FROM PaintEvent
			WHERE createdAt >= ${since}
		) ordered
		WHERE prevUser IS NOT NULL AND prevUser <> userId
			AND ((ipKey IS NOT NULL AND ipKey = prevIp) OR (deviceId IS NOT NULL AND deviceId = prevDevice))
			AND TIMESTAMPDIFF(MICROSECOND, prevAt, createdAt) BETWEEN ${RING.minGapS * 1_000_000} AND ${RING.maxGapS * 1_000_000}
	`;
	const rings = findRings(rows.map(row => ({ a: Number(row.a), b: Number(row.b), sameDevice: Number(row.sameDevice) })));
	const ringIds = await flaggableUsers(prisma, rings.flatMap(ring => ring.members));
	for (const ring of rings) {
		for (const userId of ring.members) {
			if (!ringIds.has(userId)) continue;
			await raiseFlag(prisma, userId, "ring", {
				partners: ring.members.filter(id => id !== userId),
				handoffs: ring.handoffs,
				sharedDeviceHandoffs: ring.deviceHandoffs,
				hours: 24
			}, now);
		}
	}

	// Farms: bursts of signups from one address key, or several from one device.
	const signals = await prisma.accountSignal.findMany({
		where: { createdAt: { gte: since } },
		select: { userId: true, registrationIpKey: true, registrationDeviceId: true, createdAt: true }
	});
	const byAddress = findBursts(signals.filter(s => s.registrationIpKey)
		.map(s => ({ userId: s.userId, key: s.registrationIpKey!, at: s.createdAt.getTime() })), FARM.perAddress, FARM.windowMs);
	const byDevice = findBursts(signals.filter(s => s.registrationDeviceId)
		.map(s => ({ userId: s.userId, key: s.registrationDeviceId!, at: s.createdAt.getTime() })), FARM.perDevice, 24 * 60 * 60 * 1000);
	const farms = [...byAddress.values(), ...byDevice.values()];
	const farmIds = await flaggableUsers(prisma, farms.flat());
	for (const [source, groups] of [["address", byAddress], ["device", byDevice]] as const) {
		for (const members of groups.values()) {
			for (const userId of members) {
				if (!farmIds.has(userId)) continue;
				await raiseFlag(prisma, userId, "farm", { sameSignup: source, accounts: members.filter(id => id !== userId), hours: 24 }, now);
			}
		}
	}
	return { rings: rings.length, farms: farms.length };
}

/** Drops paint log rows older than ANTIBOT_LOG_DAYS (in chunks). */
export async function purgePaintLog(prisma: PrismaClient, now = Date.now()): Promise<number> {
	const cutoff = new Date(now - logDays() * 24 * 60 * 60 * 1000);
	let total = 0;
	for (;;) {
		const removed = await prisma.$executeRaw(Prisma.sql`DELETE FROM PaintEvent WHERE createdAt < ${cutoff} LIMIT 50000`);
		total += removed;
		if (removed < 50_000) return total;
	}
}

/** Signup signals of a new account (anti-bot on only). Never throws. */
export async function recordSignup(prisma: PrismaClient, input: { userId: number; ip: string | undefined; deviceId: string | null; email: string | null }): Promise<void> {
	if (!antibotEnabled()) return;
	try {
		await prisma.accountSignal.create({
			data: {
				userId: input.userId,
				emailCanonHash: input.email ? canonicalEmailHash(input.email) : null,
				registrationIpKey: ipKey(input.ip),
				registrationDeviceId: input.deviceId
			}
		});
	} catch (error) {
		console.error("[antibot] signup signal failed:", error);
	}
}

/** True when another account already uses the inbox of `email` (anti-bot on only). */
export async function canonicalEmailTaken(prisma: PrismaClient, email: string, exceptUserId?: number): Promise<boolean> {
	if (!antibotEnabled()) return false;
	const row = await prisma.accountSignal.findFirst({
		where: {
			emailCanonHash: canonicalEmailHash(email),
			...(exceptUserId === undefined ? {} : { userId: { not: exceptUserId } })
		},
		select: { userId: true }
	});
	return row !== null;
}

/** Stores the canonical-email hash of an account whose email changed. Never throws. */
export async function setCanonicalEmail(prisma: PrismaClient, userId: number, email: string | null): Promise<void> {
	if (!antibotEnabled()) return;
	try {
		const emailCanonHash = email ? canonicalEmailHash(email) : null;
		await prisma.accountSignal.upsert({
			where: { userId },
			create: { userId, emailCanonHash },
			update: { emailCanonHash }
		});
	} catch (error) {
		console.error("[antibot] canonical email update failed:", error);
	}
}

/**
 * Fills the canonical-email hash of accounts that had an email before the
 * anti-bot layer (500 per round, in the background after start).
 */
export async function backfillCanonicalEmails(prisma: PrismaClient, decrypt: (stored: string | null) => string | null): Promise<number> {
	if (!antibotEnabled()) return 0;
	let done = 0;
	let afterId = Number.MIN_SAFE_INTEGER;
	for (;;) {
		const users = await prisma.$queryRaw<{ id: number; email: string }[]>`
			SELECT u.id, u.email FROM User u
			LEFT JOIN AccountSignal s ON s.userId = u.id
			WHERE u.email IS NOT NULL AND u.id > ${afterId} AND (s.userId IS NULL OR s.emailCanonHash IS NULL)
			ORDER BY u.id LIMIT 500
		`;
		if (users.length === 0) return done;
		for (const user of users) {
			afterId = user.id;
			const plain = decrypt(user.email);
			if (!plain) continue;
			await setCanonicalEmail(prisma, user.id, plain);
			done++;
		}
	}
}
