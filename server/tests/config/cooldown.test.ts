import { describe, expect, it } from "vitest";
import { accountCooldownMs, boostedCooldownMs, quietFactorFor, streakFactorFor, verifiedCooldownCapMs } from "../../src/config/cooldown.js";

/** config/cooldown.ts: the faster recharge of accounts with a verified email or a linked Discord. */
describe("verified cooldown", () => {
	it("is off when neither interval is set", () => {
		expect(verifiedCooldownCapMs(true, true, 0, 0))
			.toBe(Number.POSITIVE_INFINITY);
		// The test run sets neither variable: an account keeps its own interval.
		expect(accountCooldownMs(30_000, true, true))
			.toBe(30_000);
	});

	it("gives each account the intervals it has a right to", () => {
		expect(verifiedCooldownCapMs(false, false, 20_000, 10_000))
			.toBe(Number.POSITIVE_INFINITY);
		expect(verifiedCooldownCapMs(true, false, 20_000, 10_000))
			.toBe(20_000);
		expect(verifiedCooldownCapMs(false, true, 20_000, 10_000))
			.toBe(10_000);
	});

	it("takes the fastest when both apply", () => {
		expect(verifiedCooldownCapMs(true, true, 20_000, 10_000))
			.toBe(10_000);
		expect(verifiedCooldownCapMs(true, true, 5000, 10_000))
			.toBe(5000);
		expect(verifiedCooldownCapMs(true, true, 0, 10_000))
			.toBe(10_000);
	});
});

/** config/cooldown.ts: the quiet-server and streak boosts. */
describe("recharge boosts", () => {
	it("is off unless a player count is set", () => {
		expect(quietFactorFor(0, 0, 0.5))
			.toBe(1);
		expect(quietFactorFor(0, 10, 1))
			.toBe(1);
	});

	it("is fastest alone and gone at the player count, in steps of 5%", () => {
		expect(quietFactorFor(0, 11, 0.5))
			.toBe(0.5);
		expect(quietFactorFor(1, 11, 0.5))
			.toBe(0.5);
		expect(quietFactorFor(2, 11, 0.5))
			.toBe(0.55);
		expect(quietFactorFor(6, 11, 0.5))
			.toBe(0.75);
		expect(quietFactorFor(11, 11, 0.5))
			.toBe(1);
		expect(quietFactorFor(40, 11, 0.5))
			.toBe(1);
	});

	it("takes a share off per streak day, up to the day limit", () => {
		expect(streakFactorFor(0, 5, 6))
			.toBe(1);
		expect(streakFactorFor(3, 5, 6))
			.toBeCloseTo(0.85);
		expect(streakFactorFor(40, 5, 6))
			.toBeCloseTo(0.7);
		expect(streakFactorFor(3, 0, 6))
			.toBe(1);
	});

	it("never goes under the floor and never slows an interval down", () => {
		expect(boostedCooldownMs(30_000, 0, 0.5, 5000))
			.toBe(15_000);
		expect(boostedCooldownMs(8000, 0, 0.5, 5000))
			.toBe(5000);
		// Already under the floor: left as it is.
		expect(boostedCooldownMs(2000, 0, 0.5, 5000))
			.toBe(2000);
		expect(boostedCooldownMs(30_000, 0, 1, 5000))
			.toBe(30_000);
	});
});
