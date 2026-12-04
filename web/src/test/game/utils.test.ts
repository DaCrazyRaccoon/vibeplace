import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";

describe("cn (clsx + tailwind-merge)", () => {
  it("returns an empty string with no inputs", () => {
    expect(cn()).toBe("");
  });

  it("joins plain class strings with a single space", () => {
    expect(cn("a", "b", "c")).toBe("a b c");
  });

  it("drops falsy values (false, null, undefined, empty string, 0)", () => {
    expect(cn("a", false, null, undefined, "", 0, "b")).toBe("a b");
    const hidden = false as boolean;
    expect(cn(hidden && "hidden", "block")).toBe("block");
  });

  it("supports object syntax with truthy keys only", () => {
    expect(cn({ a: true, b: false, c: 1, d: 0 })).toBe("a c");
  });

  it("flattens nested arrays", () => {
    expect(cn(["a", ["b", ["c"]]], "d")).toBe("a b c d");
  });

  it("splits multi-class strings", () => {
    expect(cn("px-2 py-2", "text-sm")).toBe("px-2 py-2 text-sm");
  });

  it("lets a later tailwind utility win over a conflicting earlier one", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("text-red-500", "text-blue-500")).toBe("text-blue-500");
    expect(cn("bg-red-500", { "bg-blue-500": true })).toBe("bg-blue-500");
  });

  it("resolves shorthand vs longhand conflicts (p-4 replaces px-2 py-2)", () => {
    expect(cn("px-2 py-2", "p-4")).toBe("p-4");
  });

  it("keeps a longhand that comes after the shorthand", () => {
    expect(cn("p-4", "px-2")).toBe("p-4 px-2");
  });

  it("keeps non-conflicting utilities in order", () => {
    expect(cn("flex items-center", "gap-2", "flex")).toBe("items-center gap-2 flex");
  });

  it("treats variant-prefixed utilities as separate groups", () => {
    expect(cn("bg-red-500 hover:bg-red-600", "bg-blue-500")).toBe(
      "hover:bg-red-600 bg-blue-500",
    );
    expect(cn("hover:bg-red-600", "hover:bg-blue-600")).toBe("hover:bg-blue-600");
  });

  it("does NOT dedupe repeated non-tailwind classes (only known utilities merge)", () => {
    expect(cn("a", "b", "a")).toBe("a b a");
    expect(cn("my-custom", "another_one", "my-custom")).toBe(
      "my-custom another_one my-custom",
    );
  });

  it("dedupes a repeated tailwind utility, keeping the last occurrence", () => {
    expect(cn("flex", "gap-2", "flex")).toBe("gap-2 flex");
  });

  it("handles conditional patterns used across the app", () => {
    const active = true;
    expect(cn("btn", active && "btn-active", !active && "btn-idle")).toBe("btn btn-active");
  });
});
