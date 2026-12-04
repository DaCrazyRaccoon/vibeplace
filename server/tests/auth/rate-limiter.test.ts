import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter, rateLimitKey, rateLimiter } from "../../src/services/rate-limiter.js";
import { agent } from "../helpers/app.js";

/**
 * Unit tests — no database; only the singleton test at the end goes through
 * the HTTP app (a /login path that answers before any query). The limiter reads
 * ENABLE_RATE_LIMIT on EVERY checkRateLimit call, so each test switches it
 * explicitly. Fake timers drive both Date.now() and the 60 s cleanup
 * interval the constructor starts; every limiter is destroyed afterwards.
 */

const WINDOW = 100_000; // the sweep drops an entry once its window has passed (see below)
const LOGIN_WINDOW = 300_000; // routes/auth.ts default for /login
const MAX = 5;

let limiter: RateLimiter;
let previousFlag: string | undefined;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
	vi.setSystemTime(1_700_000_000_000);
	previousFlag = process.env["ENABLE_RATE_LIMIT"];
	process.env["ENABLE_RATE_LIMIT"] = "true";
	limiter = new RateLimiter();
});

afterEach(() => {
	limiter.destroy();
	if (previousFlag === undefined) {
		delete process.env["ENABLE_RATE_LIMIT"];
	} else {
		process.env["ENABLE_RATE_LIMIT"] = previousFlag;
	}
	vi.useRealTimers();
});

describe("RateLimiter — on unless ENABLE_RATE_LIMIT is false (Batch 3, BUG-8)", () => {
	it("always allows, reports the full allowance, and records no entry", () => {
		process.env["ENABLE_RATE_LIMIT"] = "false";
		for (let i = 0; i < 20; i++) {
			expect(limiter.checkRateLimit("1.1.1.1", MAX, WINDOW)).toEqual({ allowed: true, remaining: MAX, resetTime: Date.now() + WINDOW });
		}
		expect(limiter.getStats()).toEqual({ totalIPs: 0, blockedIPs: 0 });
	});

	it("'1', 'TRUE', 'yes', '' and an unset flag all leave it ON", () => {
		for (const [i, value] of ["1", "TRUE", "yes", "", undefined].entries()) {
			if (value === undefined) {
				delete process.env["ENABLE_RATE_LIMIT"];
			} else {
				process.env["ENABLE_RATE_LIMIT"] = value;
			}
			const ip = `1.1.2.${i}`;
			expect(limiter.checkRateLimit(ip, 1, WINDOW).allowed).toBe(true);
			expect(limiter.checkRateLimit(ip, 1, WINDOW).allowed).toBe(false);
		}
		expect(limiter.getStats().totalIPs).toBe(5);
	});
	
	it("'false', 'FALSE', '0', 'off' and 'no' turn it off", () => {
		for (const value of ["false", "FALSE", "0", "off", "no"]) {
			process.env["ENABLE_RATE_LIMIT"] = value;
			expect(limiter.checkRateLimit("1.1.3.1", 1, WINDOW).allowed).toBe(true);
			expect(limiter.checkRateLimit("1.1.3.1", 1, WINDOW).allowed).toBe(true);
		}
		expect(limiter.getStats().totalIPs).toBe(0);
	});
});

describe("RateLimiter — counting and blocking", () => {
	it("allows maxAttempts calls, counting remaining down, then blocks the next one for twice the window", () => {
		const start = Date.now();
		for (let i = 1; i <= MAX; i++) {
			expect(limiter.checkRateLimit("2.2.2.2", MAX, WINDOW)).toEqual({ allowed: true, remaining: MAX - i, resetTime: start + WINDOW });
		}
		vi.advanceTimersByTime(1000);
		expect(limiter.checkRateLimit("2.2.2.2", MAX, WINDOW)).toEqual({ allowed: false, remaining: 0, resetTime: start + 1000 + 2 * WINDOW });
		expect(limiter.getStats()).toEqual({ totalIPs: 1, blockedIPs: 1 });
		// Calls while blocked are not counted and keep the same resetTime.
		vi.advanceTimersByTime(1000);
		expect(limiter.checkRateLimit("2.2.2.2", MAX, WINDOW)).toEqual({ allowed: false, remaining: 0, resetTime: start + 1000 + 2 * WINDOW });
	});

	it("lifts the block once blockUntil has passed and starts a fresh window", () => {
		for (let i = 0; i <= MAX; i++) limiter.checkRateLimit("3.3.3.3", MAX, WINDOW);
		expect(limiter.checkRateLimit("3.3.3.3", MAX, WINDOW).allowed).toBe(false);
		vi.advanceTimersByTime(2 * WINDOW - 1);
		expect(limiter.checkRateLimit("3.3.3.3", MAX, WINDOW).allowed).toBe(false);
		vi.advanceTimersByTime(1);
		expect(limiter.checkRateLimit("3.3.3.3", MAX, WINDOW)).toEqual({ allowed: true, remaining: MAX - 1, resetTime: Date.now() + WINDOW });
		expect(limiter.getStats()).toEqual({ totalIPs: 1, blockedIPs: 0 });
	});

	it("resets the count once the window has elapsed since the FIRST attempt", () => {
		for (let i = 0; i < 3; i++) limiter.checkRateLimit("4.4.4.4", MAX, WINDOW);
		vi.advanceTimersByTime(WINDOW);
		expect(limiter.checkRateLimit("4.4.4.4", MAX, WINDOW).remaining).toBe(MAX - 4); // exactly WINDOW: not yet
		vi.advanceTimersByTime(1);
		expect(limiter.checkRateLimit("4.4.4.4", MAX, WINDOW)).toEqual({ allowed: true, remaining: MAX - 1, resetTime: Date.now() + WINDOW });
	});

	it("keeps one counter per scope and address, so login and signup do not share a window (Batch 3, BUG-8b)", () => {
		for (let i = 0; i < 3; i++) expect(limiter.checkRateLimit("5.5.5.5", 5, WINDOW, "login").allowed).toBe(true);
		expect(limiter.checkRateLimit("5.5.5.5", 2, WINDOW, "signup")).toEqual({ allowed: true, remaining: 1, resetTime: Date.now() + WINDOW });
		expect(limiter.getStats().totalIPs).toBe(2);
		// Callers that pass no scope share the default one.
		expect(limiter.checkRateLimit("5.5.5.6", 2, WINDOW).allowed).toBe(true);
		expect(limiter.checkRateLimit("5.5.5.6", 2, WINDOW).allowed).toBe(true);
		expect(limiter.checkRateLimit("5.5.5.6", 2, WINDOW).allowed).toBe(false);
		limiter.recordAttempt("5.5.5.5", true, "login");
		expect(limiter.checkRateLimit("5.5.5.5", 5, WINDOW, "login").remaining).toBe(2);
	});

	it("recordAttempt(true) credits one attempt back; recordAttempt(false) and unknown IPs are no-ops", () => {
		limiter.recordAttempt("6.6.6.6", true); // unknown IP: nothing happens, no entry appears
		expect(limiter.getStats().totalIPs).toBe(0);
		for (let i = 0; i < 4; i++) limiter.checkRateLimit("6.6.6.6", MAX, WINDOW);
		limiter.recordAttempt("6.6.6.6", false);
		expect(limiter.checkRateLimit("6.6.6.6", MAX, WINDOW)).toMatchObject({ allowed: true, remaining: 0 }); // 5th
		limiter.recordAttempt("6.6.6.6", true); // 5 → 4
		expect(limiter.checkRateLimit("6.6.6.6", MAX, WINDOW)).toMatchObject({ allowed: true, remaining: 0 }); // 5th again
		expect(limiter.checkRateLimit("6.6.6.6", MAX, WINDOW).allowed).toBe(false); // 6th
	});

	it("crediting never pushes the count below zero", () => {
		limiter.checkRateLimit("7.7.7.7", MAX, WINDOW); // 1
		limiter.recordAttempt("7.7.7.7", true); // 0
		limiter.recordAttempt("7.7.7.7", true); // still 0
		expect(limiter.checkRateLimit("7.7.7.7", MAX, WINDOW).remaining).toBe(MAX - 1);
	});

	it("a credited success while blocked does not unblock — only time does", () => {
		for (let i = 0; i <= MAX; i++) limiter.checkRateLimit("8.8.8.8", MAX, WINDOW);
		limiter.recordAttempt("8.8.8.8", true);
		expect(limiter.checkRateLimit("8.8.8.8", MAX, WINDOW).allowed).toBe(false);
	});

	it("uses 5 attempts in 5 minutes when the caller passes no limits (a block then lasts 10 minutes)", () => {
		const start = Date.now();
		for (let i = 0; i < 5; i++) expect(limiter.checkRateLimit("9.9.9.2").allowed).toBe(true);
		expect(limiter.checkRateLimit("9.9.9.2")).toEqual({ allowed: false, remaining: 0, resetTime: start + 600_000 });
	});

	it("resetTime while allowed is the start of the window plus the window, for whatever window the caller passes", () => {
		const start = Date.now();
		limiter.checkRateLimit("9.9.9.1", MAX, 5000);
		vi.advanceTimersByTime(2000);
		expect(limiter.checkRateLimit("9.9.9.1", MAX, 5000).resetTime).toBe(start + 5000);
	});
});

describe("RateLimiter — cleanup (every 60 s, an entry lives for its own window; blocks are kept)", () => {
	it("keeps a BLOCKED entry through the sweep until blockUntil has passed (Batch 3, B4-11)", () => {
		for (let i = 0; i <= MAX; i++) limiter.checkRateLimit("9.9.9.9", MAX, LOGIN_WINDOW);
		const blocked = limiter.checkRateLimit("9.9.9.9", MAX, LOGIN_WINDOW);
		expect(blocked.allowed).toBe(false);
		expect(blocked.resetTime).toBe(Date.now() + 2 * LOGIN_WINDOW);
		vi.advanceTimersByTime(6 * 60_000);
		expect(limiter.getStats()).toEqual({ totalIPs: 1, blockedIPs: 1 });
		expect(limiter.checkRateLimit("9.9.9.9", MAX, LOGIN_WINDOW).allowed).toBe(false);
		// Past blockUntil (10 minutes) the window is over too, and the next sweep drops the entry.
		vi.advanceTimersByTime(5 * 60_000);
		expect(limiter.getStats()).toEqual({ totalIPs: 0, blockedIPs: 0 });
		expect(limiter.checkRateLimit("9.9.9.9", MAX, LOGIN_WINDOW)).toEqual({ allowed: true, remaining: MAX - 1, resetTime: Date.now() + LOGIN_WINDOW });
	});

	it("blocked hits do not refresh the entry: it stays blocked through the sweeps for the whole block", () => {
		const HOUR = 3_600_000;
		for (let i = 0; i < 3; i++) limiter.checkRateLimit("9.9.9.8", 2, HOUR);
		vi.advanceTimersByTime(4 * 60_000);
		expect(limiter.checkRateLimit("9.9.9.8", 2, HOUR).allowed).toBe(false);
		vi.advanceTimersByTime(2 * 60_000);
		expect(limiter.getStats()).toEqual({ totalIPs: 1, blockedIPs: 1 });
		expect(limiter.checkRateLimit("9.9.9.8", 2, HOUR).allowed).toBe(false);
		vi.advanceTimersByTime(2 * HOUR);
		expect(limiter.checkRateLimit("9.9.9.8", 2, HOUR).allowed).toBe(true);
	});

	it("drops an entry once its window has passed since the FIRST attempt, even if it was used recently (Batch 2, X-8)", () => {
		limiter.checkRateLimit("10.10.10.10", MAX, WINDOW);
		vi.advanceTimersByTime(90_000);
		limiter.checkRateLimit("10.10.10.10", MAX, WINDOW); // 90 s later, same window
		vi.advanceTimersByTime(30_000); // sweep at 120 s: 120 s > 100 s window
		expect(limiter.getStats().totalIPs).toBe(0);
	});

	it("keeps an entry with a long window through a long pause, so a 1-hour signup window is not restarted after 5 idle minutes (Batch 2, X-8)", () => {
		const HOUR = 3_600_000;
		expect(limiter.checkRateLimit("10.10.10.11", 2, HOUR, "signup").remaining).toBe(1);
		expect(limiter.checkRateLimit("10.10.10.11", 2, HOUR, "signup").remaining).toBe(0);
		vi.advanceTimersByTime(30 * 60_000); // 30 idle minutes: the old sweep dropped the entry after 5
		expect(limiter.getStats().totalIPs).toBe(1);
		expect(limiter.checkRateLimit("10.10.10.11", 2, HOUR, "signup").allowed).toBe(false);
	});

	it("keeps an unblocked entry until its window has passed, then drops it", () => {
		limiter.checkRateLimit("10.10.10.12", MAX, LOGIN_WINDOW);
		vi.advanceTimersByTime(LOGIN_WINDOW);
		expect(limiter.getStats().totalIPs).toBe(1); // sweep at exactly 300 s: not yet
		vi.advanceTimersByTime(60_000);
		expect(limiter.getStats().totalIPs).toBe(0);
	});

	it("getStats counts entries and how many of them are blocked", () => {
		limiter.checkRateLimit("11.11.11.1", MAX, WINDOW);
		for (let i = 0; i <= MAX; i++) limiter.checkRateLimit("11.11.11.2", MAX, WINDOW);
		expect(limiter.getStats()).toEqual({ totalIPs: 2, blockedIPs: 1 });
	});

	it("destroy() stops the cleanup timer, after which nothing is ever evicted", () => {
		expect(vi.getTimerCount()).toBe(1);
		limiter.destroy();
		expect(vi.getTimerCount()).toBe(0);
		limiter.checkRateLimit("12.12.12.12", MAX, WINDOW);
		vi.advanceTimersByTime(60 * 60_000);
		expect(limiter.getStats().totalIPs).toBe(1);
	});
});

describe("rateLimitKey — IPv6 clients count per /64 (Batch 2, X-9)", () => {
	it("keeps an IPv4 address and anything that is not an address unchanged", () => {
		expect(rateLimitKey("203.0.113.7")).toBe("203.0.113.7");
		expect(rateLimitKey("id:42")).toBe("id:42");
		expect(rateLimitKey("not-an-ip")).toBe("not-an-ip");
	});

	it("maps every spelling of one /64 to one key; the next /64 gets its own", () => {
		for (const ip of ["2001:db8:1:2:3:4:5:6", "2001:0DB8:0001:0002::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::", "2001:db8:1:2:0:0:0:1%eth0"]) {
			expect(rateLimitKey(ip), ip).toBe("2001:db8:1:2::/64");
		}
		expect(rateLimitKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
	});

	it("keys an IPv4-mapped IPv6 address on the IPv4 address", () => {
		expect(rateLimitKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
		expect(rateLimitKey("0:0:0:0:0:ffff:c000:201")).toBe("192.0.2.1");
	});

	it("two addresses in one /64 share a counter; another /64 has its own", () => {
		expect(limiter.checkRateLimit("2001:db8:5:6::1", 2, WINDOW, "login").allowed).toBe(true);
		expect(limiter.checkRateLimit("2001:db8:5:6::2", 2, WINDOW, "login").allowed).toBe(true);
		expect(limiter.checkRateLimit("2001:db8:5:6:aaaa::3", 2, WINDOW, "login").allowed).toBe(false);
		expect(limiter.checkRateLimit("2001:db8:5:7::1", 2, WINDOW, "login").allowed).toBe(true);
		expect(limiter.getStats()).toEqual({ totalIPs: 2, blockedIPs: 1 });
	});

	it("recordAttempt credits the counter of the whole /64", () => {
		limiter.checkRateLimit("2001:db8:8::1", 2, WINDOW);
		limiter.checkRateLimit("2001:db8:8::2", 2, WINDOW);
		limiter.recordAttempt("2001:db8:8::3", true);
		expect(limiter.checkRateLimit("2001:db8:8::4", 2, WINDOW)).toMatchObject({ allowed: true, remaining: 0 });
	});
});

describe("failure counter — the per-account login lock (Batch 2, X-9)", () => {
	it("locks a key after maxFailures failures; the check itself counts nothing", () => {
		for (let i = 0; i < 20; i++) expect(limiter.isLocked("id:1", 3, "acct")).toBe(false);
		for (let i = 0; i < 2; i++) limiter.recordFailure("id:1", WINDOW, "acct");
		expect(limiter.isLocked("id:1", 3, "acct")).toBe(false);
		limiter.recordFailure("id:1", WINDOW, "acct");
		expect(limiter.isLocked("id:1", 3, "acct")).toBe(true);
		expect(limiter.isLocked("id:2", 3, "acct")).toBe(false);
		expect(limiter.isLocked("id:1", 3, "other-scope")).toBe(false);
	});

	it("the lock ends once the window since the first failure has passed", () => {
		for (let i = 0; i < 3; i++) limiter.recordFailure("id:3", WINDOW, "acct");
		vi.advanceTimersByTime(WINDOW);
		expect(limiter.isLocked("id:3", 3, "acct")).toBe(true);
		vi.advanceTimersByTime(1);
		expect(limiter.isLocked("id:3", 3, "acct")).toBe(false);
		limiter.recordFailure("id:3", WINDOW, "acct"); // a fresh window
		expect(limiter.isLocked("id:3", 3, "acct")).toBe(false);
	});

	it("clearFailures forgets the key; failure keys are not grouped like IPv6 addresses", () => {
		for (let i = 0; i < 3; i++) limiter.recordFailure("2001:db8::1", WINDOW, "acct");
		expect(limiter.isLocked("2001:db8::2", 3, "acct")).toBe(false);
		expect(limiter.isLocked("2001:db8::1", 3, "acct")).toBe(true);
		limiter.clearFailures("2001:db8::1", "acct");
		expect(limiter.isLocked("2001:db8::1", 3, "acct")).toBe(false);
	});

	it("counts and locks nothing when ENABLE_RATE_LIMIT is false", () => {
		process.env["ENABLE_RATE_LIMIT"] = "false";
		for (let i = 0; i < 5; i++) limiter.recordFailure("id:4", WINDOW, "acct");
		expect(limiter.isLocked("id:4", 1, "acct")).toBe(false);
		expect(limiter.getStats().totalIPs).toBe(0);
	});
});

describe("rateLimiter singleton", () => {
	it("IPv6: an address blocked through it blocks /login for its whole /64, not for another /64 (Batch 2, X-9)", async () => {
		expect(rateLimiter.checkRateLimit("2001:db8:77:1::1", 0, LOGIN_WINDOW, "login").allowed).toBe(false);
		const sameNetwork = await (await agent()).post("/login")
			.set("cf-connecting-ip", "2001:db8:77:1:abcd::99")
			.send({ username: "nobody_here", password: "whatever1" });
		expect(sameNetwork.status).toBe(429);
		expect(sameNetwork.body).toEqual({ error: "Too many attempts. Please try again later." });
		const otherNetwork = await (await agent()).post("/login")
			.set("cf-connecting-ip", "2001:db8:77:2::1")
			.send({ username: "nobody_here", password: "whatever1" });
		expect(otherNetwork.status).toBe(401);
	});

	it("is the instance /login counts on: an address blocked through it gets 429 from the route", async () => {
		const ip = "198.51.100.71";
		expect(rateLimiter.checkRateLimit(ip, 0, LOGIN_WINDOW, "login").allowed).toBe(false);
		// The limiter check runs before any database read, so no user is needed.
		const res = await (await agent()).post("/login")
			.set("cf-connecting-ip", ip)
			.send({ username: "nobody_here", password: "whatever1" });
		expect(res.status).toBe(429);
		expect(res.body).toEqual({ error: "Too many attempts. Please try again later." });
		// Another address gets through the limiter to the (failing) credential check.
		const other = await (await agent()).post("/login")
			.set("cf-connecting-ip", "198.51.100.72")
			.send({ username: "nobody_here", password: "whatever1" });
		expect(other.status).toBe(401);
	});

	it("is the instance /auth/reset-password counts on, in its own scope: blocked there, the address can still try /login", async () => {
		const ip = "198.51.100.81";
		expect(rateLimiter.checkRateLimit(ip, 0, 600_000, "reset").allowed).toBe(false);
		// The limiter check runs before the token lookup, so no token row is needed.
		const res = await (await agent()).post("/auth/reset-password")
			.set("cf-connecting-ip", ip)
			.send({ token: "no-such-token", password: "longenough1" });
		expect(res.status).toBe(429);
		expect(res.body).toEqual({ error: "Too many password reset attempts. Please try again later." });
		const login = await (await agent()).post("/login")
			.set("cf-connecting-ip", ip)
			.send({ username: "nobody_here", password: "whatever1" });
		expect(login.status).toBe(401);
	});
});
