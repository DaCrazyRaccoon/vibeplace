import { describe, expect, it } from "vitest";
import { accountCooldownMs, verifiedCooldownCapMs } from "../../src/config/cooldown.js";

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
