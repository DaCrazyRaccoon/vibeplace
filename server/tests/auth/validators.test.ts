import { describe, expect, it } from "vitest";
import { DISPLAY_NAME_RULE, OFFENSIVE_USERNAME, usernameRegex, UserService } from "../../src/services/user.js";
import { validateUpdateUser } from "../../src/validators/user.js";

/**
 * validators/user.ts — the pure checks POST /me/update runs before
 * UserService.updateUser. The route maps the request's `name` onto the
 * `nickname` field (the validator's route-less `name` branch was removed in Batch 7).
 * The display name rule itself is UserService.displayNameError.
 */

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
	it("leaves the display name rule to the service, which knows the stored name", () => {
		for (const nickname of ["", "   ", "Tom & Jerry", "<b>", "a".repeat(17)]) {
			expect(validateUpdateUser({ nickname })).toBeNull();
		}
	});
});

describe("UserService.displayNameError — the username rules for display names", () => {
	const RULE = "The display name must be 3 to 16 letters, digits, _ or -";

	it("exports the texts and one shared pattern", () => {
		expect(DISPLAY_NAME_RULE).toBe(RULE);
		expect(OFFENSIVE_USERNAME).toBe("Username contains offensive words");
		expect(usernameRegex.source).toBe("^[\\w-]{3,16}$");
	});

	it("accepts letters, digits, _ and -, 3 to 16 characters", () => {
		for (const name of ["Neo", "abc", "a".repeat(16), "Cool_Name-42", "___", "---", "ABCdef123"]) {
			expect(UserService.displayNameError(name), name).toBeNull();
			expect(UserService.isValidUsername(name), name).toBe(true);
		}
	});

	it("refuses spaces, emoji, accents, dots, other symbols, 2 and 17 characters, and the empty name", () => {
		for (const name of ["Tom Jerry", " Neo", "Neo ", "Neo\u{1F600}", "\u{1F600}\u{1F600}\u{1F600}", "Zoé", "José123", "a.b.c", "Tom&Jerry", "<b>x</b>", "a=b", "name!", "ab", "a".repeat(17), "", "Анна"]) {
			expect(UserService.displayNameError(name), name).toBe(RULE);
		}
	});

	it("refuses offensive words with the username answer, after the pattern", () => {
		expect(UserService.displayNameError("fuckface")).toBe("The display name contains offensive words");
		expect(UserService.displayNameError("shit_head")).toBe("The display name contains offensive words");
		expect(UserService.displayNameError("fuck this")).toBe(RULE);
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

