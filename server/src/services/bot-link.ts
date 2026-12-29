import crypto from "crypto";

/**
 * The outside Discord bot (a separate program on the private Docker network)
 * and the link codes that tie a player account to a Discord account.
 *
 * Everything here is off unless BOT_API_KEY holds at least 32 characters.
 * Link codes live in memory only: a restart drops the pending ones and the
 * player asks for a new code.
 */

/** Shortest BOT_API_KEY that switches the bot routes on. */
export const BOT_API_KEY_MIN_LENGTH = 32;

/** The configured key, or null when the bot routes are off. Read per call, never logged. */
export function botApiKey(): string | null {
	const key = process.env["BOT_API_KEY"] ?? "";
	return key.length >= BOT_API_KEY_MIN_LENGTH ? key : null;
}

export function botLinkEnabled(): boolean {
	return botApiKey() !== null;
}

function sha256(value: string): Buffer {
	return crypto.createHash("sha256")
		.update(value, "utf8")
		.digest();
}

/**
 * True when `authorization` is `Bearer <key>`. Both sides are hashed
 * first, so the comparison takes the same time for every length and content.
 */
function isBearer(key: string | null, authorization: string | undefined): boolean {
	if (key === null || typeof authorization !== "string") return false;
	const match = /^Bearer (.+)$/.exec(authorization);
	const given = match?.[1] ?? "";
	const same = crypto.timingSafeEqual(sha256(given), sha256(key));
	return same && match !== null;
}

/** When the bot last called with the right key; null since the start of the server. */
let seenAt: Date | null = null;

export function botSeenAt(): Date | null {
	return seenAt;
}

export function isBotAuthorization(authorization: string | undefined): boolean {
	const ok = isBearer(botApiKey(), authorization);
	if (ok) seenAt = new Date();
	return ok;
}

/** The key of `GET /deck/counts` (routes/deck.ts), or null when that route is off. Read per call, never logged. */
export function deckKey(): string | null {
	const key = process.env["DECK_KEY"] ?? "";
	return key.length >= BOT_API_KEY_MIN_LENGTH ? key : null;
}

export function isDeckAuthorization(authorization: string | undefined): boolean {
	return isBearer(deckKey(), authorization);
}

/** No 0/O, 1/I: the code is typed by hand into Discord. */
export const LINK_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const LINK_CODES_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

interface PendingCode {
	userId: number;
	expiresAt: number;
}

/** Raw code (no dash) -> the account it links. */
const codes = new Map<string, PendingCode>();
/** Account -> its one pending raw code. */
const codeOfUser = new Map<number, string>();
/** Account -> times of the codes it asked for in the last hour. */
const issued = new Map<number, number[]>();

/** Upper case, without dashes and spaces: `abcd-efgh` and `ABCD EFGH` are the same code. */
export function normalizeLinkCode(raw: string): string {
	return raw.replaceAll(/[\s-]/g, "")
		.toUpperCase();
}

function formatLinkCode(raw: string): string {
	return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function randomCode(): string {
	let code = "";
	for (let i = 0; i < LINK_CODE_LENGTH; i++) {
		code += LINK_CODE_ALPHABET[crypto.randomInt(LINK_CODE_ALPHABET.length)];
	}
	return code;
}

function dropCodeOf(userId: number): void {
	const previous = codeOfUser.get(userId);
	if (previous !== undefined) {
		codes.delete(previous);
		codeOfUser.delete(userId);
	}
}

/**
 * A new code for the account; its previous code stops working. Null when the
 * account already asked for LINK_CODES_PER_HOUR codes within the hour.
 */
export function createLinkCode(userId: number, now = Date.now()): { code: string; expiresAt: Date } | null {
	const recent = (issued.get(userId) ?? []).filter(at => at > now - HOUR_MS);
	if (recent.length >= LINK_CODES_PER_HOUR) {
		issued.set(userId, recent);
		return null;
	}
	recent.push(now);
	issued.set(userId, recent);

	dropCodeOf(userId);
	let raw = randomCode();
	while (codes.has(raw)) raw = randomCode();
	const expiresAt = now + LINK_CODE_TTL_MS;
	codes.set(raw, { userId, expiresAt });
	codeOfUser.set(userId, raw);
	return { code: formatLinkCode(raw), expiresAt: new Date(expiresAt) };
}

/** The account a code links, without using the code up. Null for an unknown or expired code. */
export function peekLinkCode(code: string, now = Date.now()): number | null {
	const entry = codes.get(normalizeLinkCode(code));
	return entry && entry.expiresAt > now ? entry.userId : null;
}

/** Uses the code up: the account it links, or null. A code works once. */
export function takeLinkCode(code: string, now = Date.now()): number | null {
	const raw = normalizeLinkCode(code);
	const entry = codes.get(raw);
	if (!entry) return null;
	codes.delete(raw);
	if (codeOfUser.get(entry.userId) === raw) codeOfUser.delete(entry.userId);
	return entry.expiresAt > now ? entry.userId : null;
}

/** Drops expired codes and old rate-limit marks. */
export function sweepLinkCodes(now = Date.now()): void {
	for (const [raw, entry] of codes) {
		if (entry.expiresAt <= now) {
			codes.delete(raw);
			if (codeOfUser.get(entry.userId) === raw) codeOfUser.delete(entry.userId);
		}
	}
	for (const [userId, times] of issued) {
		const recent = times.filter(at => at > now - HOUR_MS);
		if (recent.length === 0) issued.delete(userId);
		else issued.set(userId, recent);
	}
}

/** Tests only: forget every code and rate-limit mark. */
export function resetLinkCodes(): void {
	codes.clear();
	codeOfUser.clear();
	issued.clear();
}

// The timer never keeps the process alive.
setInterval(() => sweepLinkCodes(), 60 * 1000)
	.unref();
