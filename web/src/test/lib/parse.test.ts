import { describe, expect, it } from "vitest";
import { parsePositiveId, parseWholeNumber } from "@/lib/parse";

describe("parsePositiveId (audit T-7)", () => {
  it.each([
    ["12", 12],
    [" 7 ", 7],
    ["007", 7],
  ])("accepts %j as %i", (text, value) => {
    expect(parsePositiveId(text)).toBe(value);
  });

  it.each(["12abc", "1.9", "0", "-3", "", "  ", "1e3", "+5", "abc", "9007199254740993"])("rejects %j", (text) => {
    expect(parsePositiveId(text)).toBeNull();
  });
});

describe("parseWholeNumber (audit T-7)", () => {
  it.each([
    ["+1000", 1000],
    ["-1000", -1000],
    ["0", 0],
    [" 7", 7],
  ])("accepts %j as %i", (text, value) => {
    expect(parseWholeNumber(text)).toBe(value);
  });

  it.each(["12abc", "1.9", "", "1,000", "--1", "12.0"])("rejects %j", (text) => {
    expect(parseWholeNumber(text)).toBeNull();
  });
});
