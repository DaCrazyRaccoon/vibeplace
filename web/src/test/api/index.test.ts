/**
 * Locks the adapter boundary (src/api/index.ts): which client is built for
 * which VITE_API_MODE value, and what the module re-exports. Both adapter
 * factories are mocked so no mock database is seeded in localStorage.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/client", () => ({
  createRealClient: vi.fn(() => ({ kind: "real" })),
}));

vi.mock("@/api/mock", () => ({
  createMockClient: vi.fn(() => ({ kind: "mock" })),
}));

async function loadIndex(mode: string | undefined) {
  vi.resetModules();
  vi.stubEnv("VITE_API_MODE", mode as string);
  const client = await import("@/api/client");
  const mock = await import("@/api/mock");
  // The mocked factories survive resetModules; count only this load's calls.
  vi.mocked(client.createRealClient).mockClear();
  vi.mocked(mock.createMockClient).mockClear();
  const index = await import("@/api");
  return { client, mock, index };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("adapter selection", () => {
  it("builds the real client when VITE_API_MODE is exactly 'real'", async () => {
    const { client, mock, index } = await loadIndex("real");
    expect(index.API_MODE).toBe("real");
    expect(index.api).toEqual({ kind: "real" });
    expect(client.createRealClient).toHaveBeenCalledTimes(1);
    expect(mock.createMockClient).not.toHaveBeenCalled();
  });

  it("builds the mock client when VITE_API_MODE is 'mock'", async () => {
    const { client, mock, index } = await loadIndex("mock");
    expect(index.API_MODE).toBe("mock");
    expect(index.api).toEqual({ kind: "mock" });
    expect(mock.createMockClient).toHaveBeenCalledTimes(1);
    expect(client.createRealClient).not.toHaveBeenCalled();
  });

  it("defaults to the mock client when VITE_API_MODE is unset", async () => {
    const { index } = await loadIndex(undefined);
    expect(index.API_MODE).toBe("mock");
    expect(index.api).toEqual({ kind: "mock" });
  });

  it.each(["REAL", "Real", "true", "1", "production", ""])(
    "treats VITE_API_MODE=%j as mock (exact lowercase match only)",
    async (value) => {
      const { index } = await loadIndex(value);
      expect(index.API_MODE).toBe("mock");
      expect(index.api).toEqual({ kind: "mock" });
    },
  );

  it("builds the adapter once at module load (api is a singleton)", async () => {
    const { client, index } = await loadIndex("real");
    const again = await import("@/api");
    expect(again.api).toBe(index.api);
    expect(client.createRealClient).toHaveBeenCalledTimes(1);
  });

  it.todo(
    "AUDIT F1-2: in real mode the mock adapter module is neither imported nor evaluated at boot",
  );
});

describe("re-exports", () => {
  it("re-exports ApiError and the type module's runtime values", async () => {
    const { index } = await loadIndex("real");
    const types = await import("@/api/types");
    expect(index.ApiError).toBe(types.ApiError);
    expect(index.SEASON).toBe("s0");
    expect(index.STORE_PRODUCTS).toBe(types.STORE_PRODUCTS);
    expect(index.BAN_REASON_MESSAGES).toBe(types.BAN_REASON_MESSAGES);
    expect(index.PRODUCT_FLAG).toBe(types.PRODUCT_FLAG);
  });
});
