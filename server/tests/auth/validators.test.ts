import { describe, expect, it } from "vitest";
import { validateUpdateUser } from "../../src/validators/user.js";

/**
 * validators/user.ts — the pure checks POST /me/update runs before
 * UserService.updateUser. The route maps the request's `name` onto the
 * `nickname` field (the validator's route-less `name` branch was removed in Batch 7).
 */

const INVALID_NICK = "The nickname contains invalid characters (HTML/script tags not allowed)";

describe("validateUpdateUser — types", () => {
	it("returns null for an empty input and when every field is undefined", () => {
		expect(validateUpdateUser({})).toBeNull();
		const explicitUndefined = { nickname: undefined, discord: undefined };
		expect(validateUpdateUser(explicitUndefined as unknown as Parameters<typeof validateUpdateUser>[0])).toBeNull();
	});

	it("rejects a non-string nickname or discord with the matching format message, checked in that order", () => {
		expect(validateUpdateUser({ nickname: 5 as unknown as string })).toBe("Invalid nickname format");
		expect(validateUpdateUser({ discord: 5 as unknown as string })).toBe("Invalid discord format");
		expect(validateUpdateUser({ nickname: 2 as unknown as string, discord: 3 as unknown as string })).toBe("Invalid nickname format");
	});

	it("takes only nickname and discord (Batch 7: the name branch and showLastPixel had no caller)", () => {
		expect(validateUpdateUser({ showLastPixel: "yes" } as unknown as Parameters<typeof validateUpdateUser>[0])).toBeNull();
	});
});

describe("validateUpdateUser — nickname (what POST /me/update sends)", () => {
	it("empty or whitespace-only nicknames are 'The nickname cannot be empty'", () => {
		expect(validateUpdateUser({ nickname: "" })).toBe("The nickname cannot be empty");
		expect(validateUpdateUser({ nickname: "   " })).toBe("The nickname cannot be empty");
	});

	it("checks forbidden characters BEFORE the length, measures the TRIMMED value, and allows exactly 16", () => {
		expect(validateUpdateUser({ nickname: `<${"a".repeat(40)}` })).toBe(INVALID_NICK);
		expect(validateUpdateUser({ nickname: "a".repeat(17) })).toBe("The nickname has more than 16 characters");
		expect(validateUpdateUser({ nickname: "a".repeat(16) })).toBeNull();
		expect(validateUpdateUser({ nickname: `  ${"a".repeat(16)}  ` })).toBeNull();
	});

	it("blocks <, >, 'javascript:' and on…= handlers, case-insensitively; the bare word script passes (Batch 3, B2-19)", () => {
		for (const nickname of ["<b>", "a>b", "javascript:1", "JavaScript:x", "onload=1", "Jonas=1", "on_x=1", "ONCLICK = x"]) {
			expect(validateUpdateUser({ nickname })).toBe(INVALID_NICK);
		}
		for (const nickname of ["Tom & Jerry", "Bob's \"quote\"", "Neo", "a=b", "on", "on=", "on x =1", "scrip t", "Descripta", "SCRIPT"]) {
			expect(validateUpdateUser({ nickname })).toBeNull();
		}
	});
});

describe("validateUpdateUser — discord", () => {
	it("accepts word characters and dots up to 32 characters; blank values pass through untouched", () => {
		expect(validateUpdateUser({ discord: "cool.user_1" })).toBeNull();
		expect(validateUpdateUser({ discord: "a".repeat(32) })).toBeNull();
		expect(validateUpdateUser({ discord: `  ${"a".repeat(32)}  ` })).toBeNull();
		expect(validateUpdateUser({ discord: "" })).toBeNull();
		expect(validateUpdateUser({ discord: "   " })).toBeNull();
	});

	it("rejects more than 32 trimmed characters (checked first) and anything outside [A-Za-z0-9_.]", () => {
		expect(validateUpdateUser({ discord: "a".repeat(33) })).toBe("The discord has more than 32 characters");
		expect(validateUpdateUser({ discord: "!".repeat(33) })).toBe("The discord has more than 32 characters");
		for (const discord of ["bad name", "name!", "näme", "a-b", "a b", "<script>"]) {
			expect(validateUpdateUser({ discord })).toBe("Invalid discord username format");
		}
	});
});

