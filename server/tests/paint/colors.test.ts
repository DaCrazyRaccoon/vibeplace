import { describe, expect, it } from "vitest";
import { checkColorUnlocked, COLOR_PALETTE } from "../../src/utils/colors.js";

describe("utils/colors", () => {
	describe("COLOR_PALETTE", () => {
		it("has exactly the ids 0..63", () => {
			const ids = Object.keys(COLOR_PALETTE)
				.map(Number)
				.sort((a, b) => a - b);
			expect(ids).toEqual(Array.from({ length: 64 }, (_, i) => i));
		});

		it("marks 0..31 as free and 32..63 as paid", () => {
			for (let id = 0; id < 32; id++) expect(COLOR_PALETTE[id]!.paid).toBe(false);
			for (let id = 32; id < 64; id++) expect(COLOR_PALETTE[id]!.paid).toBe(true);
		});

		it("uses black for both the transparent id 0 and the opaque id 1", () => {
			expect(COLOR_PALETTE[0]!.rgb).toEqual([0, 0, 0]);
			expect(COLOR_PALETTE[1]!.rgb).toEqual([0, 0, 0]);
		});

		it("stores three byte-range channels per colour", () => {
			for (const entry of Object.values(COLOR_PALETTE)) {
				expect(entry.rgb).toHaveLength(3);
				for (const channel of entry.rgb) {
					expect(Number.isInteger(channel)).toBe(true);
					expect(channel).toBeGreaterThanOrEqual(0);
					expect(channel).toBeLessThanOrEqual(255);
				}
			}
		});

		it("keeps a few anchor colours stable", () => {
			expect(COLOR_PALETTE[5]!.rgb).toEqual([255, 255, 255]);
			expect(COLOR_PALETTE[7]!.rgb).toEqual([237, 28, 36]);
			expect(COLOR_PALETTE[32]!.rgb).toEqual([170, 170, 170]);
			expect(COLOR_PALETTE[63]!.rgb).toEqual([205, 197, 158]);
		});
	});

	describe("checkColorUnlocked", () => {
		it("treats every id below 32 as unlocked whatever the bitmap says", () => {
			expect(checkColorUnlocked(0, 0)).toBe(true);
			expect(checkColorUnlocked(31, 0)).toBe(true);
			expect(checkColorUnlocked(5, -1)).toBe(true);
		});

		it("maps id 32 to bit 0 and id 63 to bit 31 of the bitmap", () => {
			expect(checkColorUnlocked(32, 0)).toBe(false);
			expect(checkColorUnlocked(32, 1)).toBe(true);
			expect(checkColorUnlocked(33, 1)).toBe(false);
			expect(checkColorUnlocked(33, 2)).toBe(true);
			expect(checkColorUnlocked(63, 0x7F_FF_FF_FF)).toBe(false);
			expect(checkColorUnlocked(63, -1)).toBe(true);
			expect(checkColorUnlocked(63, -2_147_483_648)).toBe(true);
		});

		it("refuses negative and fractional ids (Batch 3, D23)", () => {
			expect(checkColorUnlocked(-1, 0)).toBe(false);
			expect(checkColorUnlocked(-1, -1)).toBe(false);
			expect(checkColorUnlocked(1.5, 0)).toBe(false);
			expect(checkColorUnlocked(1.5, -1)).toBe(false);
		});

		it("refuses ids of 64 and above whatever the bitmap says (Batch 3, D23)", () => {
			expect(checkColorUnlocked(64, 0)).toBe(false);
			expect(checkColorUnlocked(64, 1)).toBe(false);
			expect(checkColorUnlocked(96, 1)).toBe(false);
			expect(checkColorUnlocked(100, 1 << 4)).toBe(false);
			expect(checkColorUnlocked(100, -1)).toBe(false);
		});

		it("refuses NaN and Infinity", () => {
			expect(checkColorUnlocked(Number.NaN, 0)).toBe(false);
			expect(checkColorUnlocked(Number.NaN, 1)).toBe(false);
			expect(checkColorUnlocked(Number.POSITIVE_INFINITY, -1)).toBe(false);
		});

	});
});
