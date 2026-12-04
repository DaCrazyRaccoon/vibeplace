/**
 * src/map/native-tiles.ts — the small LRU of decoded native tiles shared by
 * the eyedropper and the report snapshot (audit P-53), and the release of
 * the bitmaps it drops (audit P-52k).
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fetchNativeTile, invalidateNativeTiles } from "@/map/native-tiles";
import { PIXEL_TILES, nativeTileUrl } from "@/map/constants";

interface FakeBitmap {
  url: string;
  close: Mock;
}

let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let decodeMock: Mock<(blob: { url: string }) => Promise<FakeBitmap>>;

beforeEach(() => {
  vi.useFakeTimers();
  invalidateNativeTiles();
  vi.runAllTimers();
  fetchMock = vi.fn((url: string) =>
    Promise.resolve({ ok: true, blob: () => Promise.resolve({ url }) } as unknown as Response),
  );
  decodeMock = vi.fn((blob: { url: string }) => Promise.resolve({ url: blob.url, close: vi.fn() }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", decodeMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const read = (x: number, y: number) => fetchNativeTile(x, y) as unknown as Promise<FakeBitmap | null>;

describe("fetchNativeTile", () => {
  it("downloads a tile once, without the HTTP cache, and reuses the decoded bitmap", async () => {
    const first = await read(3, 4);
    const second = await read(3, 4);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(nativeTileUrl(3, 4), { cache: "no-store" });
    expect(decodeMock).toHaveBeenCalledTimes(1);
  });

  it("shares one download between concurrent reads", async () => {
    const [a, b] = await Promise.all([read(1, 1), read(1, 1)]);
    expect(a).toBe(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never serves a tile older than one map refresh interval", async () => {
    const first = await read(3, 4);
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs);
    const second = await read(3, 4);
    expect(second).not.toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.runAllTimers();
    expect(first!.close).toHaveBeenCalledTimes(1);
  });

  it("answers null for a missing tile, a network error or a bad image, and does not keep the failure", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false } as Response);
    expect(await read(1, 1)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await read(1, 1)).toBeNull();
    decodeMock.mockRejectedValueOnce(new Error("bad png"));
    expect(await read(1, 1)).toBeNull();
    // Each read tried again; the next one succeeds.
    expect(await read(1, 1)).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("keeps the four most recently used tiles and closes the one it drops", async () => {
    const first = await read(0, 0);
    await read(1, 0);
    await read(2, 0);
    await read(3, 0);
    await read(0, 0); // most recent again
    await read(4, 0); // drops (1, 0)
    vi.runAllTimers();
    expect(first!.close).not.toHaveBeenCalled();
    fetchMock.mockClear();
    await read(0, 0);
    await read(2, 0);
    expect(fetchMock).not.toHaveBeenCalled();
    await read(1, 0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("invalidateNativeTiles", () => {
  it("drops the given tiles; the next read downloads again; the old bitmap closes one task later", async () => {
    const tile = await read(5, 6);
    const other = await read(7, 8);
    invalidateNativeTiles([{ tileX: 5, tileY: 6 }]);
    await Promise.resolve();
    // A reader in the current task can still draw it.
    expect(tile!.close).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(tile!.close).toHaveBeenCalledTimes(1);
    expect(other!.close).not.toHaveBeenCalled();
    fetchMock.mockClear();
    await read(5, 6);
    await read(7, 8);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("without tiles drops everything (the map's periodic refresh)", async () => {
    await read(1, 1);
    await read(2, 2);
    invalidateNativeTiles();
    fetchMock.mockClear();
    await read(1, 1);
    await read(2, 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
