import { isIPv6 } from "node:net";

interface RateLimitEntry {
	count: number;
	firstAttempt: number;
	lastAttempt: number;
	/** The window this entry counts in; the sweep drops the entry once it has passed (audit X-8). */
	windowMs: number;
	blocked: boolean;
	blockUntil?: number;
}

/**
 * Rate limiting is ON unless ENABLE_RATE_LIMIT is explicitly false
 * (audit BUG-8: it used to be off unless the value was exactly "true",
 * so "1" — the documented way to enable it — left every limit off).
 */
export function isRateLimitEnabled(): boolean {
	const value = (process.env["ENABLE_RATE_LIMIT"] ?? "").trim()
		.toLowerCase();
	return !["false", "0", "off", "no"].includes(value);
}

/** The eight 16-bit groups of a valid IPv6 address (an embedded IPv4 tail fills the last two). */
function ipv6Groups(ip: string): number[] {
	const parse = (part: string) => (part === ""
		? []
		: part.split(":")
			.flatMap((group) => {
				if (!group.includes(".")) {
					return [Number.parseInt(group, 16)];
				}
				const [a = 0, b = 0, c = 0, d = 0] = group.split(".")
					.map(Number);
				return [(a << 8) | b, (c << 8) | d];
			}));
	const [head = "", tail = ""] = ip.split("::");
	const headGroups = parse(head);
	const tailGroups = parse(tail);
	return [
		...headGroups,
		...Array.from({ length: 8 - headGroups.length - tailGroups.length }, () => 0),
		...tailGroups
	];
}

/**
 * The part of a client address a limit counts on (audit X-9). An IPv6 client
 * usually holds a whole /64, so its limits count on that prefix
 * ("2001:db8:1:2::/64"); an IPv4 address, also in the IPv4-mapped IPv6 form
 * (::ffff:192.0.2.1), counts on the full address. Anything that is not an IP
 * address is returned unchanged.
 */
export function rateLimitKey(ip: string): string {
	const address = ip.trim()
		.toLowerCase()
		.replace(/%.*$/, ""); // zone id (fe80::1%eth0)
	if (!isIPv6(address)) {
		return ip;
	}
	const groups = ipv6Groups(address);
	if (groups.slice(0, 5)
		.every(group => group === 0) && groups[5] === 0xFF_FF) {
		const [high = 0, low = 0] = groups.slice(6);
		return [high >> 8, high & 0xFF, low >> 8, low & 0xFF].join(".");
	}
	return `${groups.slice(0, 4)
		.map(group => group.toString(16))
		.join(":")}::/64`;
}

export class RateLimiter {
	private attempts = new Map<string, RateLimitEntry>();
	private cleanupInterval: NodeJS.Timeout;

	constructor() {
		this.cleanupInterval = setInterval(this.cleanup.bind(this), 60_000);
	}

	private cleanup(): void {
		const now = Date.now();
		for (const [key, entry] of this.attempts.entries()) {
			// A block outlives its window (audit B4-11).
			if (entry.blocked && entry.blockUntil && now < entry.blockUntil) {
				continue;
			}
			// An entry lives as long as its own window (audit X-8). The old rule
			// dropped entries after five idle minutes, so every longer window
			// (signup 1 h, reset 10 min) started again after a short pause.
			if (now - entry.firstAttempt > entry.windowMs) {
				this.attempts.delete(key);
			}
		}
	}

	/**
	 * `scope` separates the counters of different routes (audit BUG-8b):
	 * login, signup, reset and paint no longer share one window per address.
	 * IPv6 addresses count per /64 (see rateLimitKey).
	 */
	checkRateLimit(ip: string, maxAttempts = 5, windowMs = 300_000, scope = "default"): {
		allowed: boolean;
		remaining: number;
		resetTime: number;
	} {
		if (!isRateLimitEnabled()) {
			return {
				allowed: true,
				remaining: maxAttempts,
				resetTime: Date.now() + windowMs
			};
		}

		const now = Date.now();
		const key = `${scope}:${rateLimitKey(ip)}`;
		let entry = this.attempts.get(key);

		if (!entry) {
			entry = {
				count: 0,
				firstAttempt: now,
				lastAttempt: now,
				windowMs,
				blocked: false
			};
			this.attempts.set(key, entry);
		}
		entry.windowMs = windowMs;

		if (entry.blocked && entry.blockUntil && now < entry.blockUntil) {
			return {
				allowed: false,
				remaining: 0,
				resetTime: entry.blockUntil
			};
		}

		if (entry.blocked && entry.blockUntil && now >= entry.blockUntil) {
			entry.blocked = false;
			entry.count = 0;
			entry.firstAttempt = now;
		}

		if (now - entry.firstAttempt > windowMs) {
			entry.count = 0;
			entry.firstAttempt = now;
		}

		entry.count++;
		entry.lastAttempt = now;

		if (entry.count > maxAttempts) {
			entry.blocked = true;
			entry.blockUntil = now + (windowMs * 2);
			return {
				allowed: false,
				remaining: 0,
				resetTime: entry.blockUntil
			};
		}

		return {
			allowed: true,
			remaining: maxAttempts - entry.count,
			resetTime: entry.firstAttempt + windowMs
		};
	}

	recordAttempt(ip: string, success: boolean, scope = "default"): void {
		const entry = this.attempts.get(`${scope}:${rateLimitKey(ip)}`);
		if (entry && success) {
			entry.count = Math.max(0, entry.count - 1);
		}
	}

	/**
	 * Failure counter for one key, e.g. one account (audit X-9: the per-username
	 * login lock). Unlike checkRateLimit, only recordFailure counts; the check
	 * itself does not. The key is used as it is (no IPv6 grouping).
	 */
	isLocked(key: string, maxFailures: number, scope: string): boolean {
		if (!isRateLimitEnabled()) {
			return false;
		}
		const entry = this.attempts.get(`${scope}:${key}`);
		if (!entry) {
			return false;
		}
		if (Date.now() - entry.firstAttempt > entry.windowMs) {
			this.attempts.delete(`${scope}:${key}`);
			return false;
		}
		return entry.count >= maxFailures;
	}

	/** Counts one failure for `key` in a window that starts at the first failure. */
	recordFailure(key: string, windowMs: number, scope: string): void {
		if (!isRateLimitEnabled()) {
			return;
		}
		const now = Date.now();
		let entry = this.attempts.get(`${scope}:${key}`);
		if (!entry || now - entry.firstAttempt > entry.windowMs) {
			entry = {
				count: 0,
				firstAttempt: now,
				lastAttempt: now,
				windowMs,
				blocked: false
			};
			this.attempts.set(`${scope}:${key}`, entry);
		}
		entry.count++;
		entry.lastAttempt = now;
	}

	/** Forgets the failures of `key` (a successful sign-in). */
	clearFailures(key: string, scope: string): void {
		this.attempts.delete(`${scope}:${key}`);
	}

	getStats(): { totalIPs: number; blockedIPs: number } {
		let blockedIPs = 0;
		for (const entry of this.attempts.values()) {
			if (entry.blocked) blockedIPs++;
		}
		return {
			totalIPs: this.attempts.size,
			blockedIPs
		};
	}

	destroy(): void {
		if (this.cleanupInterval) {
			clearInterval(this.cleanupInterval);
		}
	}
}

export const rateLimiter = new RateLimiter();
