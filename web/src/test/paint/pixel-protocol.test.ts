/**
 * src/map/pixel-protocol.ts — the "opx://" MapLibre protocol: registration
 * lifecycle and the tile loader (real HTTP path and the mock renderer).
 * maplibre-gl is never loaded in jsdom; addProtocol/removeProtocol are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiState = vi.hoisted(() => ({ mode: "real" as "real" | "mock" }));

// The types module carries ApiError, which the auth store reads in its catch
// block — a mock without it turns a rejected refresh into an unhandled
// rejection that can fail an unrelated test file.
vi.mock("@/api", async () => ({
  ...(await vi.importActual<typeof import("@/api/types")>("@/api/types")),
  get API_MODE() {
    return apiState.mode;
  },
}));

vi.mock("maplibre-gl", () => ({
  addProtocol: vi.fn(),
  removeProtocol: vi.fn(),
}));

vi.mock("@/api/mock", () => ({
  getMockTilePixels: vi.fn(() => []),
  getMockPixelsVersion: vi.fn(() => 0),
  subscribeMockPixelChanges: vi.fn(() => () => {}),
}));

import * as maplibregl from "maplibre-gl";
import { getMockPixelsVersion, getMockTilePixels, subscribeMockPixelChanges } from "@/api/mock";
import { registerPixelProtocol, unregisterPixelProtocol } from "@/map/pixel-protocol";
import { PIXEL_TILES } from "@/map/constants";
import { PALETTE } from "@/game/palette";

type Loader = (
  params: { url: string },
  abortController: AbortController,
) => Promise<{ data: ArrayBuffer }>;

const addProtocol = vi.mocked(maplibregl.addProtocol);
const removeProtocol = vi.mocked(maplibregl.removeProtocol);
const mockTilePixels = vi.mocked(getMockTilePixels);
const mockVersion = vi.mocked(getMockPixelsVersion);
const mockSubscribe = vi.mocked(subscribeMockPixelChanges);

function loader(): Loader {
  registerPixelProtocol();
  return addProtocol.mock.calls[0][1] as unknown as Loader;
}

function okResponse(data: ArrayBuffer) {
  return { ok: true, status: 200, arrayBuffer: async () => data } as unknown as Response;
}

beforeEach(() => {
  unregisterPixelProtocol();
  addProtocol.mockClear();
  removeProtocol.mockClear();
  mockTilePixels.mockClear().mockReturnValue([]);
  mockVersion.mockClear().mockReturnValue(0);
  mockSubscribe.mockClear();
  apiState.mode = "real";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("registerPixelProtocol / unregisterPixelProtocol", () => {
  it("registers the 'opx' protocol once with an async loader", () => {
    registerPixelProtocol();
    expect(addProtocol).toHaveBeenCalledTimes(1);
    expect(addProtocol).toHaveBeenCalledWith(PIXEL_TILES.protocol, expect.any(Function));
    expect(PIXEL_TILES.protocol).toBe("opx");
  });

  it("is idempotent — a second register call is a no-op", () => {
    registerPixelProtocol();
    registerPixelProtocol();
    expect(addProtocol).toHaveBeenCalledTimes(1);
  });

  it("does not touch the mock world in real API mode (Batch 1, P10)", async () => {
    registerPixelProtocol();
    // Wait until every pending dynamic import has settled (audit T-14): a
    // wrong import of the mock helpers would have subscribed by now. The
    // mock-mode test below shows the same wait is long enough.
    await vi.dynamicImportSettled();
    expect(mockSubscribe).not.toHaveBeenCalled();
  });

  it("subscribes to mock pixel changes on register in mock API mode", async () => {
    apiState.mode = "mock";
    registerPixelProtocol();
    registerPixelProtocol();
    // The mock helpers load through a dynamic import (Batch 1, P10), so the
    // subscription lands once that import settles; a second register call
    // stays a no-op.
    await vi.dynamicImportSettled();
    expect(mockSubscribe).toHaveBeenCalledWith(expect.any(Function));
    expect(mockSubscribe).toHaveBeenCalledTimes(1);
  });

  it("unregister removes the protocol and allows a fresh register", () => {
    registerPixelProtocol();
    unregisterPixelProtocol();
    expect(removeProtocol).toHaveBeenCalledWith("opx");
    registerPixelProtocol();
    expect(addProtocol).toHaveBeenCalledTimes(2);
  });

  it("unregister without a prior register does nothing", () => {
    unregisterPixelProtocol();
    expect(removeProtocol).not.toHaveBeenCalled();
  });
});

describe("loader — real API mode", () => {
  it("fetches the native tile endpoint for z11", async () => {
    const data = new ArrayBuffer(3);
    const fetchMock = vi.fn().mockResolvedValue(okResponse(data));
    vi.stubGlobal("fetch", fetchMock);
    const result = await loader()({ url: "opx://pixels/11/1024/1023.png" }, new AbortController());
    expect(fetchMock).toHaveBeenCalledWith(`${PIXEL_TILES.httpUrl}/1024/1023.png`, { signal: expect.any(AbortSignal) });
    expect(result).toEqual({ data });
    expect(result.data).toBe(data);
  });

  it("fetches the overview pyramid for z < 11 (level = 11 − z)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(0)));
    vi.stubGlobal("fetch", fetchMock);
    await loader()({ url: "opx://pixels/8/12/34.png" }, new AbortController());
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^${PIXEL_TILES.overviewUrl}/3/12/34\\.png\\?m=\\d+$`)), { signal: expect.any(AbortSignal) });
    await loader()({ url: "opx://pixels/4/1/2.png" }, new AbortController());
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`^${PIXEL_TILES.overviewUrl}/7/1/2\\.png\\?m=\\d+$`)), { signal: expect.any(AbortSignal) });
  });

  it("cuts z > 11 tiles out of the native tile that holds them, downloaded once", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(0)));
    vi.stubGlobal("fetch", fetchMock);
    const load = loader();
    // z12 (5, 6) and (4, 7) are both pieces of native tile (2, 3).
    await Promise.all([
      load({ url: "opx://pixels/12/5/6.png" }, new AbortController()),
      load({ url: "opx://pixels/12/4/7.png" }, new AbortController()),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${PIXEL_TILES.httpUrl}/2/3.png`);
  });

  it("decodes the native tile once and answers each piece as PNG bytes cut from it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(8))));
    const native = { width: 1000, height: 1000, close: vi.fn() };
    const createBitmap = vi.fn().mockResolvedValue(native);
    vi.stubGlobal("createImageBitmap", createBitmap);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], { type: "image/png" })),
    );
    const load = loader();
    // z13 (41, 50) and (43, 49) are pieces of native tile (10, 12): 250 px each.
    const [a, b] = await Promise.all([
      load({ url: "opx://pixels/13/41/50.png" }, new AbortController()),
      load({ url: "opx://pixels/13/43/49.png" }, new AbortController()),
    ]);
    expect(createBitmap).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(native, 250, 500, 250, 250, 0, 0, 250, 250);
    expect(drawImage).toHaveBeenCalledWith(native, 750, 250, 250, 250, 0, 0, 250, 250);
    expect(a.data).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(b.data as ArrayBuffer)[0]).toBe(0x89);
  });

  it("answers the placeholder for a piece of a tile that is not a full native tile", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(8))));
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 1, height: 1, close }));
    const result = await loader()({ url: "opx://pixels/12/900/900.png" }, new AbortController());
    expect(new Uint8Array(result.data as ArrayBuffer)[0]).toBe(0x89);
    expect(close).toHaveBeenCalled();
  });

  it("accepts negative tile coordinates in the URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(0)));
    vi.stubGlobal("fetch", fetchMock);
    await loader()({ url: "opx://pixels/11/-1/-2.png" }, new AbortController());
    expect(fetchMock).toHaveBeenCalledWith(`${PIXEL_TILES.httpUrl}/-1/-2.png`, { signal: expect.any(AbortSignal) });
  });

  it("rejects a malformed URL without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(loader()({ url: "opx://pixels/11/abc.png" }, new AbortController())).rejects.toThrow(
      "Malformed pixel tile url: opx://pixels/11/abc.png",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes MapLibre's abort signal to fetch and reports a cancelled tile as aborted (Batch 4, P16)", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const pending = loader()({ url: "opx://pixels/11/1/1.png" }, controller);
    expect(fetchMock.mock.calls[0][1]).toEqual({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
  });


  it("answers a transparent placeholder for a non-OK response instead of the mock renderer or an error (Batch 4, BUG-38)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 } as Response));
    const result = await loader()({ url: "opx://pixels/11/5/6.png" }, new AbortController());
    const bytes = new Uint8Array(result.data as ArrayBuffer);
    // PNG signature: the map draws an empty tile and refreshes it on the next cycle.
    expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(mockTilePixels).not.toHaveBeenCalled();
  });


  it("answers the transparent placeholder for a network failure too, and hands out a fresh buffer each time", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const first = await loader()({ url: "opx://pixels/11/5/6.png" }, new AbortController());
    const second = await loader()({ url: "opx://pixels/11/5/6.png" }, new AbortController());
    expect(new Uint8Array(first.data as ArrayBuffer)[0]).toBe(0x89);
    expect(first.data).not.toBe(second.data);
  });

  it("never consults the mock world in real mode", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(new ArrayBuffer(0))));
    await loader()({ url: "opx://pixels/11/5/6.png" }, new AbortController());
    expect(mockTilePixels).not.toHaveBeenCalled();
    expect(mockVersion).not.toHaveBeenCalled();
  });
});

describe("loader — mock API mode", () => {
  interface FakeCtx {
    fillStyle: string;
    fillRect: ReturnType<typeof vi.fn>;
  }

  function installCanvas(bytes = [1, 2, 3]) {
    const ctx: FakeCtx = { fillStyle: "", fillRect: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => ctx as unknown as CanvasRenderingContext2D,
    );
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
        const buffer = new Uint8Array(bytes).buffer;
        callback({ arrayBuffer: async () => buffer } as unknown as Blob);
      });
    return { ctx, toBlob };
  }

  // The tile cache is module state: a fresh world version per test empties it.
  let worldVersion = 0;

  beforeEach(() => {
    apiState.mode = "mock";
    vi.stubGlobal("fetch", vi.fn());
    worldVersion += 1;
    mockVersion.mockReturnValue(worldVersion);
  });

  it("returns an empty buffer without fetching when no 2D context exists", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const result = await loader()({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    expect(result.data.byteLength).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockVersion).toHaveBeenCalled();
  });

  it("renders a native tile from the mock world's pixels for that tile", async () => {
    const { ctx } = installCanvas();
    mockTilePixels.mockReturnValue([
      { x: 10, y: 20, colorId: 7 },
      { x: 11, y: 21, colorId: 0 }, // eraser: skipped
      { x: 12, y: 22, colorId: 99 }, // unknown: skipped
    ]);
    const result = await loader()({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    expect(mockTilePixels).toHaveBeenCalledWith(3, 4);
    expect(mockTilePixels).toHaveBeenCalledTimes(1);
    const [r, g, b] = PALETTE[7].rgba;
    expect(ctx.fillRect).toHaveBeenCalledWith(10, 20, 1, 1);
    expect(ctx.fillRect.mock.calls.some((c) => c[0] === 11 && c[1] === 21)).toBe(false);
    expect(ctx.fillRect.mock.calls.some((c) => c[0] === 12 && c[1] === 22)).toBe(false);
    expect(ctx.fillStyle).toBe(`rgb(${r},${g},${b})`);
    expect(Array.from(new Uint8Array(result.data))).toEqual([1, 2, 3]);
  });

  it("renders an overview tile by scanning the 2^level × 2^level covered native tiles", async () => {
    const { ctx } = installCanvas();
    mockTilePixels.mockImplementation((tileX, tileY) =>
      tileX === 4 * 2 + 1 && tileY === 4 * 5 + 0 ? [{ x: 500, y: 500, colorId: 5 }] : [],
    );
    await loader()({ url: "opx://pixels/9/2/5.png" }, new AbortController()); // level 2
    expect(mockTilePixels).toHaveBeenCalledTimes(16);
    expect(mockTilePixels).toHaveBeenCalledWith(8, 20);
    expect(mockTilePixels).toHaveBeenCalledWith(11, 23);
    // dx = 1, dy = 0: (1000 + 500) / 4 → 375, (0 + 500) / 4 → 125
    expect(ctx.fillRect).toHaveBeenCalledWith(375, 125, 1, 1);
  });

  it("renders the native tile that holds a z > 11 tile", async () => {
    installCanvas();
    // z13 (13, 22) is a piece of native tile (3, 5).
    await loader()({ url: "opx://pixels/13/13/22.png" }, new AbortController());
    expect(mockTilePixels).toHaveBeenCalledWith(3, 5);
    expect(mockTilePixels).toHaveBeenCalledTimes(1);
  });

  it("serves a cached copy for a repeated tile (no re-render) and hands out fresh buffers", async () => {
    const { toBlob } = installCanvas();
    const load = loader();
    const first = await load({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    const second = await load({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    expect(toBlob).toHaveBeenCalledTimes(1);
    expect(second.data).not.toBe(first.data);
    expect(Array.from(new Uint8Array(second.data))).toEqual([1, 2, 3]);
  });

  it("caches per level", async () => {
    const { toBlob } = installCanvas();
    const load = loader();
    await load({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    await load({ url: "opx://pixels/10/3/4.png" }, new AbortController());
    expect(toBlob).toHaveBeenCalledTimes(2);
  });

  it("drops the cache when the mock world version changes", async () => {
    const { toBlob } = installCanvas();
    const load = loader();
    await load({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    mockVersion.mockReturnValue(worldVersion + 1000);
    await load({ url: "opx://pixels/11/3/4.png" }, new AbortController());
    expect(toBlob).toHaveBeenCalledTimes(2);
  });

  it("evicts the oldest entry past 128 cached tiles", async () => {
    const { toBlob } = installCanvas();
    const load = loader();
    for (let i = 0; i < 129; i++) {
      await load({ url: `opx://pixels/11/${i}/0.png` }, new AbortController());
    }
    expect(toBlob).toHaveBeenCalledTimes(129);
    await load({ url: "opx://pixels/11/1/0.png" }, new AbortController()); // still cached
    expect(toBlob).toHaveBeenCalledTimes(129);
    await load({ url: "opx://pixels/11/0/0.png" }, new AbortController()); // evicted → re-rendered
    expect(toBlob).toHaveBeenCalledTimes(130);
  });

  it("renders the seeded speckle noise deterministically per tile", async () => {
    const { ctx } = installCanvas();
    const drawn: unknown[][] = [];
    ctx.fillRect.mockImplementation((...args: unknown[]) => {
      drawn.push([ctx.fillStyle, ...args]);
    });
    const load = loader();
    // Tile (2,5) draws speckles; tile (7,9) draws none, so comparing two runs
    // of (7,9) compared [] with [] and could not fail (audit T-14).
    await load({ url: "opx://pixels/11/2/5.png" }, new AbortController());
    const firstRun = drawn.splice(0);
    expect(firstRun).toHaveLength(55);
    mockVersion.mockReturnValue(worldVersion + 1000); // bust the cache so the tile is drawn again
    await load({ url: "opx://pixels/11/2/5.png" }, new AbortController());
    expect(drawn).toEqual(firstRun);
  });

  it("draws no speckles on a tile whose seed says so", async () => {
    const { ctx } = installCanvas();
    await loader()({ url: "opx://pixels/11/7/9.png" }, new AbortController());
    expect(ctx.fillRect).not.toHaveBeenCalled();
  });
});
