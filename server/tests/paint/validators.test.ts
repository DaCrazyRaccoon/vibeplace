import { describe, expect, it } from "vitest";
import { validateColorId, validatePaginationPage, validatePixelCoordinates, validateSeason, validateTileCoordinates } from "../../src/validators/common.js";
import { MAX_PIXELS_PER_REQUEST } from "../../src/config/pixel.js";
import { validatePaintPixels, validatePixelInfo } from "../../src/validators/pixel.js";

describe("validators/common", () => {
	describe("validateSeason", () => {
		it("accepts only the literal s0", () => {
			expect(validateSeason("s0")).toBe(true);
			expect(validateSeason("s1")).toBe(false);
			expect(validateSeason("S0")).toBe(false);
			expect(validateSeason("")).toBe(false);
			expect(validateSeason("0")).toBe(false);
		});
	});

	describe("validateTileCoordinates", () => {
		it("accepts only integers inside the 2048x2048 world (Batch 3, D23)", () => {
			expect(validateTileCoordinates(0, 0)).toBe(true);
			expect(validateTileCoordinates(2047, 2047)).toBe(true);
			expect(validateTileCoordinates(-5, 3)).toBe(false);
			expect(validateTileCoordinates(3, -1)).toBe(false);
			expect(validateTileCoordinates(2048, 0)).toBe(false);
			expect(validateTileCoordinates(70_000, 3)).toBe(false);
			expect(validateTileCoordinates(5000, 5000)).toBe(false);
		});

		it("rejects NaN and fractional values", () => {
			expect(validateTileCoordinates(Number.NaN, 1)).toBe(false);
			expect(validateTileCoordinates(1, Number.NaN)).toBe(false);
			expect(validateTileCoordinates(1.5, 1)).toBe(false);
			expect(validateTileCoordinates(1, Number.POSITIVE_INFINITY)).toBe(false);
		});

	});

	describe("validateColorId", () => {
		it("accepts integers 0..63 only", () => {
			expect(validateColorId(0)).toBe(true);
			expect(validateColorId(63)).toBe(true);
			expect(validateColorId(64)).toBe(false);
			expect(validateColorId(-1)).toBe(false);
			expect(validateColorId(2.5)).toBe(false);
			expect(validateColorId(Number.NaN)).toBe(false);
		});
	});

	describe("validatePixelCoordinates", () => {
		it("accepts integers inside [0, 1000)", () => {
			expect(validatePixelCoordinates(0, 0)).toBe(true);
			expect(validatePixelCoordinates(999, 999)).toBe(true);
			expect(validatePixelCoordinates(500, 0)).toBe(true);
		});

		it("rejects values outside the tile, fractions and NaN", () => {
			expect(validatePixelCoordinates(-1, 0)).toBe(false);
			expect(validatePixelCoordinates(0, -1)).toBe(false);
			expect(validatePixelCoordinates(1000, 0)).toBe(false);
			expect(validatePixelCoordinates(0, 1000)).toBe(false);
			expect(validatePixelCoordinates(1.5, 0)).toBe(false);
			expect(validatePixelCoordinates(Number.NaN, 0)).toBe(false);
		});
	});

	describe("validatePaginationPage", () => {
		it("accepts non-negative integers only", () => {
			expect(validatePaginationPage(0)).toBe(true);
			expect(validatePaginationPage(12)).toBe(true);
			expect(validatePaginationPage(-1)).toBe(false);
			expect(validatePaginationPage(1.5)).toBe(false);
			expect(validatePaginationPage(Number.NaN)).toBe(false);
		});
	});
});

describe("validators/pixel", () => {
	describe("validatePaintPixels", () => {
		const valid = { season: "s0", tileX: 1024, tileY: 1024, colors: [5, 6], coords: [1, 1, 2, 2] };

		it("returns null for a well-formed request", () => {
			expect(validatePaintPixels(valid)).toBeNull();
		});

		it("rejects a wrong season with the generic message", () => {
			expect(validatePaintPixels({ ...valid, season: "s1" })).toBe("Bad Request");
		});

		it("rejects non-integer tile coordinates", () => {
			expect(validatePaintPixels({ ...valid, tileX: Number.NaN })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, tileY: 1.5 })).toBe("Bad Request");
		});

		it("rejects missing or non-array colors and coords", () => {
			expect(validatePaintPixels({ ...valid, colors: undefined as unknown as number[] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, coords: undefined as unknown as number[] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: 5 as unknown as number[] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, coords: "1,1" as unknown as number[] })).toBe("Bad Request");
		});

		it("rejects coords whose length is not twice the colors length", () => {
			expect(validatePaintPixels({ ...valid, coords: [1, 1, 2] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5] })).toBe("Bad Request");
		});

		it("accepts empty arrays", () => {
			expect(validatePaintPixels({ ...valid, colors: [], coords: [] })).toBeNull();
		});

		it("rejects colour ids outside 0..63 and coordinates outside the tile (Batch 3, D23)", () => {
			expect(validatePaintPixels({ ...valid, colors: [0, 63], coords: [0, 0, 999, 999] })).toBeNull();
			expect(validatePaintPixels({ ...valid, colors: [-1], coords: [1, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [64], coords: [1, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [1.5], coords: [1, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [Number.NaN], coords: [1, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: ["5" as unknown as number], coords: [1, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5], coords: [-5, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5], coords: [1, 1000] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5], coords: [1.5, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5], coords: [null as unknown as number, 1] })).toBe("Bad Request");
			expect(validatePaintPixels({ ...valid, colors: [5, 5], coords: [1, 1, 2, Number.NaN] })).toBe("Bad Request");
		});
		
		it("caps the number of pixels in one request", () => {
			const colors = Array.from({ length: MAX_PIXELS_PER_REQUEST }, () => 1);
			const coords = Array.from({ length: MAX_PIXELS_PER_REQUEST * 2 }, () => 1);
			expect(validatePaintPixels({ ...valid, colors, coords })).toBeNull();
			expect(validatePaintPixels({ ...valid, colors: [...colors, 1], coords: [...coords, 1, 1] })).toBe("Bad Request");
		});

	});

	describe("validatePixelInfo", () => {
		const valid = { season: "s0", tileX: 1024, tileY: 1024, x: 10, y: 20 };

		it("returns null for a well-formed request", () => {
			expect(validatePixelInfo(valid)).toBeNull();
		});

		it("rejects a wrong season, non-integer tiles and out-of-tile pixels", () => {
			expect(validatePixelInfo({ ...valid, season: "s2" })).toBe("Bad Request");
			expect(validatePixelInfo({ ...valid, tileX: Number.NaN })).toBe("Bad Request");
			expect(validatePixelInfo({ ...valid, x: 1000 })).toBe("Bad Request");
			expect(validatePixelInfo({ ...valid, y: -1 })).toBe("Bad Request");
			expect(validatePixelInfo({ ...valid, x: Number.NaN })).toBe("Bad Request");
		});

		it("rejects negative tile coordinates (Batch 3, D23)", () => {
			expect(validatePixelInfo({ ...valid, tileX: -1 })).toBe("Bad Request");
		});
	});
});
