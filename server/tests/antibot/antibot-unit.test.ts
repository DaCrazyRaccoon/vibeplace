import { describe, expect, it } from "vitest";
import {
	canonicalEmail,
	checkPaintTicket,
	cleanCommitId,
	findBursts,
	findRings,
	ipKey,
	ipv6Prefix48,
	issuePaintTicket,
	LiveDetector
} from "../../src/services/antibot.js";

const T0 = Date.UTC(2026, 11, 2, 12, 0, 0);

describe("canonicalEmail", () => {
	it("folds Gmail dots, +tags, case and googlemail.com", () => {
		expect(canonicalEmail(" John.Smith+farm7@GMail.com "))
			.toBe("johnsmith@gmail.com");
		expect(canonicalEmail("j.o.h.n.smith@googlemail.com"))
			.toBe("johnsmith@gmail.com");
	});
	it("removes +tags everywhere but keeps dots outside Gmail", () => {
		expect(canonicalEmail("first.last+x@outlook.com"))
			.toBe("first.last@outlook.com");
		expect(canonicalEmail("a.b@example.org"))
			.toBe("a.b@example.org");
	});
	it("keeps a leading + (no local part left otherwise)", () => {
		expect(canonicalEmail("+abc@example.org"))
			.toBe("+abc@example.org");
	});
});

describe("ipKey and the /48 prefix", () => {
	it("is a 16-hex keyed hash, never the address", () => {
		const key = ipKey("203.0.113.9");
		expect(key)
			.toMatch(/^[\da-f]{16}$/);
		expect(key).not.toContain("203");
		expect(ipKey("203.0.113.9"))
			.toBe(key);
		expect(ipKey("203.0.113.10")).not.toBe(key);
	});
	it("groups an IPv6 /64 and treats IPv4-mapped addresses as IPv4", () => {
		expect(ipKey("2001:db8:1:2::1"))
			.toBe(ipKey("2001:db8:1:2:ffff::9"));
		expect(ipKey("2001:db8:1:3::1")).not.toBe(ipKey("2001:db8:1:2::1"));
		expect(ipKey("::ffff:203.0.113.9"))
			.toBe(ipKey("203.0.113.9"));
		expect(ipKey(undefined))
			.toBeNull();
	});
	it("gives the /48 of an IPv6 address and nothing for IPv4", () => {
		expect(ipv6Prefix48("2001:db8:1:2::1"))
			.toBe("2001:db8:1::/48");
		expect(ipv6Prefix48("2001:db8:1:ff00::1"))
			.toBe("2001:db8:1::/48");
		expect(ipv6Prefix48("203.0.113.9"))
			.toBeNull();
	});
});

describe("paint ticket", () => {
	it("accepts its own ticket for the same user and session until it expires", () => {
		const { ticket, expiresAt } = issuePaintTicket(7, "session-a", T0);
		expect(checkPaintTicket(ticket, 7, "session-a", T0 + 1000))
			.toBe(true);
		expect(checkPaintTicket(ticket, 7, "session-a", expiresAt + 1))
			.toBe(false);
	});
	it("refuses another session, another user, a changed expiry and junk", () => {
		const { ticket } = issuePaintTicket(7, "session-a", T0);
		expect(checkPaintTicket(ticket, 7, "session-b", T0))
			.toBe(false);
		expect(checkPaintTicket(ticket, 8, "session-a", T0))
			.toBe(false);
		const [id, expires, mac] = ticket.split(".");
		expect(checkPaintTicket(`${id}.${Number(expires) + 60_000}.${mac}`, 7, "session-a", T0))
			.toBe(false);
		expect(checkPaintTicket(undefined, 7, "session-a", T0))
			.toBe(false);
		expect(checkPaintTicket("a.b", 7, "session-a", T0))
			.toBe(false);
	});
	it("commit ids are short and plain", () => {
		expect(cleanCommitId("3f2a-77"))
			.toBe("3f2a-77");
		expect(cleanCommitId("x".repeat(41)))
			.toBeNull();
		expect(cleanCommitId("a b"))
			.toBeNull();
		expect(cleanCommitId(5))
			.toBeNull();
	});
});

describe("LiveDetector: fixed cadence (audit group A)", () => {
	it("flags 20 pixels every ~1.1 s within two minutes", () => {
		const detector = new LiveDetector();
		const found = [];
		for (let i = 0; i < 40; i++) {
			const at = T0 + i * 1100 + (i % 3) * 60;
			found.push(...detector.observe(1, at, 20, `c${i}`));
		}
		const cadence = found.find(d => d.kind === "cadence");
		expect(cadence)
			.toBeDefined();
		expect(cadence!.details)
			.toMatchObject({ commonSize: 20 });
	});

	it("does not flag a fast human whose gaps and sizes vary", () => {
		const detector = new LiveDetector();
		const found = [];
		let at = T0;
		for (let i = 0; i < 60; i++) {
			at += 300 + ((i * 7919) % 2900); // 0.3-3.2 s, irregular
			found.push(...detector.observe(2, at, 1 + ((i * 31) % 17), `h${i}`));
		}
		expect(found.filter(d => d.kind === "cadence"))
			.toEqual([]);
	});

	it("merges the per-tile requests of one paint press (same commit id)", () => {
		const detector = new LiveDetector();
		const found = [];
		// 25 presses, each sent as 4 tile requests a few ms apart, every 3 s.
		for (let press = 0; press < 25; press++) {
			for (let tile = 0; tile < 4; tile++) {
				found.push(...detector.observe(3, T0 + press * 3000 + tile * 30, 50, `press${press}`));
			}
		}
		expect(found)
			.toEqual([]);
	});

	it("does not merge untagged requests that are a second apart", () => {
		const detector = new LiveDetector();
		const found = [];
		for (let i = 0; i < 40; i++) found.push(...detector.observe(4, T0 + i * 1000, 20, null));
		expect(found.some(d => d.kind === "cadence"))
			.toBe(true);
	});
});

describe("LiveDetector: probe then paint (audit group B)", () => {
	function probeCycle(detector: LiveDetector, userId: number, start: number, gapMs: number) {
		return [
			...detector.observe(userId, start, 1, `p${start}`),
			...detector.observe(userId, start + gapMs, 30, `b${start}`),
			// The batch group closes when the next request arrives.
			...detector.observe(userId, start + gapMs + 600_000, 3, `n${start}`)
		];
	}

	it("flags the sixth probe pattern of one day", () => {
		const detector = new LiveDetector();
		const found = [];
		for (let i = 0; i < 6; i++) found.push(...probeCycle(detector, 5, T0 + i * 3_600_000, 31_900));
		const probes = found.filter(d => d.kind === "probe");
		expect(probes)
			.toHaveLength(1);
		expect(probes[0]!.details)
			.toMatchObject({ probesToday: 6 });
	});

	it("ignores five a day, and gaps outside 29-36 s", () => {
		const detector = new LiveDetector();
		const found = [];
		for (let i = 0; i < 5; i++) found.push(...probeCycle(detector, 6, T0 + i * 3_600_000, 32_000));
		for (let i = 0; i < 10; i++) found.push(...probeCycle(detector, 7, T0 + i * 3_600_000, 45_000));
		expect(found)
			.toEqual([]);
	});
});

describe("findRings (audit group C)", () => {
	it("finds three accounts that take turns, and a device-shared pair", () => {
		const ring = [1, 2, 3, 1, 2, 3, 1].slice(1)
			.map((b, i) => ({ a: [1, 2, 3, 1, 2, 3][i]!, b, sameDevice: 0 }));
		const device = Array.from({ length: 4 }, () => ({ a: 10, b: 11, sameDevice: 1 }));
		const found = findRings([...ring, ...device]);
		expect(found)
			.toContainEqual({ members: [1, 2, 3], handoffs: 6, deviceHandoffs: 0 });
		expect(found)
			.toContainEqual({ members: [10, 11], handoffs: 4, deviceHandoffs: 4 });
	});
	it("ignores a pair with few handoffs (two players who share an address)", () => {
		const pair = Array.from({ length: 9 }, () => ({ a: 20, b: 21, sameDevice: 0 }));
		expect(findRings(pair))
			.toEqual([]);
	});
});

describe("findBursts (audit group D)", () => {
	it("finds five signups inside two hours from one key, not five spread over a day", () => {
		const burst = [0, 2, 5, 9, 14].map((minute, i) => ({ userId: 100 + i, key: "farm", at: T0 + minute * 60_000 }));
		const spread = [0, 5, 10, 15, 20].map((hour, i) => ({ userId: 200 + i, key: "cafe", at: T0 + hour * 3_600_000 }));
		const found = findBursts([...burst, ...spread], 5, 2 * 3_600_000);
		expect(found.get("farm"))
			.toEqual([100, 101, 102, 103, 104]);
		expect(found.has("cafe"))
			.toBe(false);
	});
});
