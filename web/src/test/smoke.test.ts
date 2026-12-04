import { describe, expect, it } from "vitest";

describe("harness", () => {
  it("runs under jsdom with the real API mode", () => {
    expect(typeof window).toBe("object");
    expect(import.meta.env.VITE_API_MODE).toBe("real");
  });
});
