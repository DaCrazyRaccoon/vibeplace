/**
 * src/api/mock.ts persistence (dev only, audit P-51): every mutation used to
 * serialise the whole mock world into localStorage at once; now the writes
 * of one burst coalesce into one write 500 ms later, with the latest state,
 * and a page that goes away writes at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { installLocalStorage, storageMethods } from "../components/helpers/dom";

// A working Storage (the test runtime's global localStorage can be a stub).
installLocalStorage();

const DB_KEY = "openplace:mock:db:v1";

let api: OpenplaceApi;
let setItem: MockInstance<(key: string, value: string) => void>;

const writes = () => setItem.mock.calls.filter(([key]) => key === DB_KEY);

/** Run one mock call to the end (its latency is a 0 ms timer in tests). */
async function run<T>(call: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(0);
  return call;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetMockDB();
  api = createMockClient();
  await run(api.login({ username: "demo", password: "any-password" }));
  await vi.advanceTimersByTimeAsync(1_000);
  setItem = vi.spyOn(storageMethods(), "setItem");
});

afterEach(() => {
  setItem.mockRestore();
  vi.useRealTimers();
});

describe("mock saveDB (audit P-51)", () => {
  it("coalesces a burst of mutations into one write with the latest world, 500 ms later", async () => {
    for (let i = 0; i < 3; i++) {
      await run(api.paint("s0", 1024, 1024, { colors: [7], coords: [10 + i, 10] }));
    }
    expect(writes()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(499);
    expect(writes()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes()).toHaveLength(1);
    const saved = JSON.parse(writes()[0][1] as string) as { pixelsByTile: Record<string, Record<string, unknown>> };
    expect(Object.keys(saved.pixelsByTile["1024,1024"] ?? {})).toEqual(expect.arrayContaining(["10,10", "11,10", "12,10"]));
  });

  it("writes at once when the page goes away", async () => {
    await run(api.paint("s0", 1024, 1024, { colors: [7], coords: [20, 20] }));
    expect(writes()).toHaveLength(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(writes()).toHaveLength(1);
    // The pending timer was cancelled: no second write.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(writes()).toHaveLength(1);
  });

  it("resetMockDB writes the new world at once", () => {
    resetMockDB();
    expect(writes()).toHaveLength(1);
  });
});
