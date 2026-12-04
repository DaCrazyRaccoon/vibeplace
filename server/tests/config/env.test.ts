import { afterEach, describe, expect, it, vi } from "vitest";
import { envNumber } from "../../src/config/env.js";

const NAME = "OPENPLACE_TEST_ENV_NUMBER";

describe("envNumber (audit B2-36, R-54)", () => {
	afterEach(() => {
		delete process.env[NAME];
		vi.restoreAllMocks();
	});

	function read(raw: string | undefined, fallback: number, min?: number): { value: number; warned: boolean } {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		if (raw === undefined) delete process.env[NAME];
		else process.env[NAME] = raw;
		const value = min === undefined ? envNumber(NAME, fallback) : envNumber(NAME, fallback, min);
		return { value, warned: warn.mock.calls.length > 0 };
	}

	it("uses the default for an unset or empty value, silently", () => {
		expect(read(undefined, 30)).toEqual({ value: 30, warned: false });
		expect(read("", 30)).toEqual({ value: 30, warned: false });
		expect(read("  ", 30)).toEqual({ value: 30, warned: false });
	});

	it("reads plain decimal numbers like parseInt did", () => {
		expect(read("12", 30, 1)).toEqual({ value: 12, warned: false });
		expect(read(" 3600000 ", 60_000, 1)).toEqual({ value: 3_600_000, warned: false });
	});

	it("keeps 0 as a real value without a minimum, and as the default with a minimum of 1", () => {
		expect(read("0", 30)).toEqual({ value: 0, warned: false });
		expect(read("0", 30, 1)).toEqual({ value: 30, warned: false });
	});

	it("warns and uses the default for a malformed or too small value", () => {
		expect(read("30s", 30, 1)).toEqual({ value: 30, warned: true });
		expect(read("-5", 30, 1)).toEqual({ value: 30, warned: true });
		expect(read("abc", 30)).toEqual({ value: 30, warned: true });
	});

	it("reads exponent and fraction forms exactly", () => {
		expect(read("1e3", 30, 1)).toEqual({ value: 1000, warned: false });
		expect(read("1.5", 30, 1)).toEqual({ value: 1.5, warned: false });
	});
});
