import { describe, expect, it } from "vitest";
import { calculateLevel } from "../../src/utils/levels.js";

describe("utils/levels", () => {
	describe("calculateLevel", () => {
		it("is 0 for no pixels and 1 for exactly 30", () => {
			expect(calculateLevel(0)).toBe(0);
			expect(calculateLevel(30)).toBeCloseTo(1, 12);
		});

		it("follows (painted / 30) ^ 0.65 without the +1 the paint service adds", () => {
			expect(calculateLevel(60)).toBeCloseTo(2 ** 0.65, 12);
			expect(calculateLevel(3000)).toBeCloseTo(100 ** 0.65, 12);
			expect(calculateLevel(1)).toBeCloseTo((1 / 30) ** 0.65, 12);
		});

		it("is monotonic", () => {
			expect(calculateLevel(31)).toBeGreaterThan(calculateLevel(30));
			expect(calculateLevel(1000)).toBeGreaterThan(calculateLevel(999));
		});

		it("counts a negative total as 0 instead of answering NaN, like the paint service (Batch 4, D-13)", () => {
			expect(calculateLevel(-1)).toBe(0);
			expect(calculateLevel(-1_000_000)).toBe(0);
		});
	});

});
