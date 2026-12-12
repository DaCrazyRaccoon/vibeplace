import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateChargeRecharge } from "../../src/utils/charges.js";

describe("utils/charges calculateChargeRecharge", () => {
	const NOW = new Date("2026-01-01T00:00:00.000Z");

	beforeAll(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
	});

	afterAll(() => {
		vi.useRealTimers();
	});

	const secondsAgo = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

	it("returns the current value unchanged when already at or above the maximum", () => {
		expect(calculateChargeRecharge(30, 30, secondsAgo(3600), 30_000)).toBe(30);
		expect(calculateChargeRecharge(40, 30, secondsAgo(3600), 30_000)).toBe(40);
	});

	it("adds one charge per cooldown elapsed", () => {
		expect(calculateChargeRecharge(10, 30, secondsAgo(60), 30_000)).toBe(12);
		expect(calculateChargeRecharge(10, 30, secondsAgo(45), 30_000)).toBe(11.5);
		expect(calculateChargeRecharge(0, 30, secondsAgo(0), 30_000)).toBe(0);
	});

	it("caps the result at the maximum", () => {
		expect(calculateChargeRecharge(10, 30, secondsAgo(100_000), 30_000)).toBe(30);
		expect(calculateChargeRecharge(29.9, 30, secondsAgo(30), 30_000)).toBe(30);
	});

	it("treats a zero cooldown as an instant full recharge", () => {
		expect(calculateChargeRecharge(1, 30, secondsAgo(1), 0)).toBe(30);
	});

	it("does not clamp at zero when the last update lies in the future", () => {
		expect(calculateChargeRecharge(10, 30, secondsAgo(-60), 30_000)).toBe(8);
		expect(calculateChargeRecharge(1, 30, secondsAgo(-60), 30_000)).toBe(-1);
	});

	it("uses the exact elapsed milliseconds (fractional charges)", () => {
		expect(calculateChargeRecharge(0, 30, new Date(NOW.getTime() - 100), 30_000)).toBeCloseTo(100 / 30_000, 12);
	});

	it("stands still while banned or timed out", () => {
		expect(calculateChargeRecharge(10, 30, secondsAgo(3600), 30_000, { banned: true, timeoutUntil: secondsAgo(9999) })).toBe(10);
		expect(calculateChargeRecharge(10, 30, secondsAgo(3600), 30_000, { banned: 1, timeoutUntil: null })).toBe(10);
		expect(calculateChargeRecharge(10, 30, secondsAgo(3600), 30_000, { banned: false, timeoutUntil: secondsAgo(-60) })).toBe(10);
	});

	it("counts from the end of a timeout that ran out", () => {
		expect(calculateChargeRecharge(10, 30, secondsAgo(3600), 30_000, { banned: false, timeoutUntil: secondsAgo(60) })).toBe(12);
		expect(calculateChargeRecharge(10, 30, secondsAgo(60), 30_000, { banned: 0, timeoutUntil: secondsAgo(3600) })).toBe(12);
	});
});
