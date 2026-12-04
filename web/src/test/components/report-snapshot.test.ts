import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { captureAreaSnapshot } from "@/components/map/report-snapshot";
import { invalidateNativeTiles } from "@/map/native-tiles";
import { PIXEL_TILES } from "@/map/constants";
import { WORLD_PIXELS } from "@/game/coords";
import { installCanvasStub, type FakeContext2D } from "./helpers/dom";

/** Snapshot geometry (private constants of the module, locked here). */
const AREA = 96;
const SCALE = 6;
const OUT = AREA * SCALE; // 576 px output

const tileUrl = (tx: number, ty: number) => `${PIXEL_TILES.httpUrl}/${tx}/${ty}.png`;

interface FakeTileBitmap {
  width: number;
  height: number;
  url: string;
  close: Mock;
}

/** fetch answers every tile with a pseudo-blob tagged by URL; createImageBitmap turns it into a tagged bitmap. */
function okTile(url: string): Response {
  return { ok: true, blob: () => Promise.resolve({ url }) } as unknown as Response;
}

let canvasState: ReturnType<typeof installCanvasStub>;
let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let decodeMock: Mock<(blob: { url: string }) => Promise<FakeTileBitmap>>;

/** The 576×576 snapshot context (the only canvas this module creates). */
const snapshotCtx = (): FakeContext2D => canvasState.contexts.find((c) => c.canvas.width === OUT)!;
/** drawImage calls with the bitmap replaced by the tile URL it came from. */
const drawnTiles = () =>
  snapshotCtx().drawImage.mock.calls.map(([bitmap, ...rest]) => [(bitmap as FakeTileBitmap).url, ...rest]);
const fetchedUrls = () => fetchMock.mock.calls.map(([url]) => url);

beforeEach(() => {
  // Decoded tiles are shared module state (audit P-53): start empty.
  invalidateNativeTiles();
  canvasState = installCanvasStub();
  fetchMock = vi.fn((url: string) => Promise.resolve(okTile(url)));
  decodeMock = vi.fn((blob: { url: string }) =>
    Promise.resolve<FakeTileBitmap>({ width: 1000, height: 1000, url: blob.url, close: vi.fn() }),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", decodeMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("captureAreaSnapshot — composition", () => {
  it("fetches the covering tile uncached, draws the 96×96 window at ×6 and highlights the pixel", async () => {
    const file = await captureAreaSnapshot(1024500, 1024500);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(tileUrl(1024, 1024), { cache: "no-store" });
    expect(decodeMock).toHaveBeenCalledTimes(1);

    expect(file).toBeInstanceOf(File);
    expect(file!.name).toBe("area-snapshot.png");
    expect(file!.type).toBe("image/png");

    const ctx = snapshotCtx();
    expect(ctx.canvas.width).toBe(OUT);
    expect(ctx.canvas.height).toBe(OUT);
    // Neutral background under transparent (unpainted) pixels, no smoothing.
    expect(ctx.fillStyle).toBe("#f2ede7");
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, OUT, OUT);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    // The window starts 48 px before the pixel → tile-local (452, 452).
    expect(drawnTiles()).toEqual([[tileUrl(1024, 1024), 452, 452, AREA, AREA, 0, 0, OUT, OUT]]);
    // White 4 px halo, then the 2 px danger outline, around the pixel at (288, 288).
    expect(ctx.strokeRect.mock.calls).toEqual([
      [286, 286, SCALE + 4, SCALE + 4],
      [287, 287, SCALE + 2, SCALE + 2],
    ]);
    expect(ctx.strokeStyle).toBe("#C22730");
    expect(ctx.lineWidth).toBe(2);
  });

  it("stitches the four tiles the window overlaps, each clipped to its intersection", async () => {
    await captureAreaSnapshot(1000010, 2000020);
    // window: x 999962..1000057, y 1999972..2000067
    expect([...fetchedUrls()].sort()).toEqual(
      [tileUrl(999, 1999), tileUrl(999, 2000), tileUrl(1000, 1999), tileUrl(1000, 2000)].sort(),
    );
    const calls = drawnTiles();
    expect(calls).toHaveLength(4);
    expect(calls).toEqual(
      expect.arrayContaining([
        [tileUrl(999, 1999), 962, 972, 38, 28, 0, 0, 228, 168],
        [tileUrl(1000, 1999), 0, 972, 58, 28, 228, 0, 348, 168],
        [tileUrl(999, 2000), 962, 0, 38, 68, 0, 168, 228, 408],
        [tileUrl(1000, 2000), 0, 0, 58, 68, 228, 168, 348, 408],
      ]),
    );
  });

  it("wraps the tile column across the antimeridian", async () => {
    await captureAreaSnapshot(10, 1024500);
    // window x −38..57 → columns −1 (served as 2047) and 0, in loop order
    expect(fetchedUrls()).toEqual([tileUrl(2047, 1024), tileUrl(0, 1024)]);
    expect(drawnTiles()).toEqual(
      expect.arrayContaining([
        [tileUrl(2047, 1024), 962, 452, 38, AREA, 0, 0, 228, OUT],
        [tileUrl(0, 1024), 0, 452, 58, AREA, 228, 0, 348, OUT],
      ]),
    );
    // The pixel keeps its centred highlight (48 px into the window).
    expect(snapshotCtx().strokeRect.mock.calls[0]).toEqual([286, 286, SCALE + 4, SCALE + 4]);
  });

  it("clamps the window at the top of the world and highlights the pixel at its true offset", async () => {
    await captureAreaSnapshot(500, 10);
    expect(fetchedUrls()).toEqual([tileUrl(0, 0)]);
    expect(drawnTiles()).toEqual([[tileUrl(0, 0), 452, 0, AREA, AREA, 0, 0, OUT, OUT]]);
    // startY clamps to 0 → the pixel sits 10 game px (60 output px) from the top.
    expect(snapshotCtx().strokeRect.mock.calls).toEqual([
      [286, 58, SCALE + 4, SCALE + 4],
      [287, 59, SCALE + 2, SCALE + 2],
    ]);
  });

  it("clamps the window at the bottom of the world", async () => {
    await captureAreaSnapshot(500, WORLD_PIXELS - 5);
    expect(fetchedUrls()).toEqual([tileUrl(0, 2047)]);
    // startY = WORLD − 96 → tile-local y 904; the pixel is 91 game px down.
    expect(drawnTiles()).toEqual([[tileUrl(0, 2047), 452, 904, AREA, AREA, 0, 0, OUT, OUT]]);
    expect(snapshotCtx().strokeRect.mock.calls[1]).toEqual([287, 91 * SCALE - 1, SCALE + 2, SCALE + 2]);
  });
});

describe("captureAreaSnapshot — failures", () => {
  it("skips tiles that answer non-ok, throw or fail to decode, and still returns the file", async () => {
    fetchMock.mockImplementation((url: string) =>
      url === tileUrl(999, 1999)
        ? Promise.resolve({ ok: false } as Response)
        : url === tileUrl(1000, 1999)
          ? Promise.reject(new Error("offline"))
          : Promise.resolve(okTile(url)),
    );
    decodeMock.mockImplementation((blob: { url: string }) =>
      blob.url === tileUrl(999, 2000)
        ? Promise.reject(new Error("bad png"))
        : Promise.resolve<FakeTileBitmap>({ width: 1000, height: 1000, url: blob.url, close: vi.fn() }),
    );
    const file = await captureAreaSnapshot(1000010, 2000020);
    expect(file).toBeInstanceOf(File);
    expect(drawnTiles()).toEqual([[tileUrl(1000, 2000), 0, 0, 58, 68, 228, 168, 348, 408]]);
    expect(snapshotCtx().strokeRect).toHaveBeenCalledTimes(2);
  });

  it("returns null before fetching anything when the canvas has no 2d context", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(await captureAreaSnapshot(1024500, 1024500)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns null when the canvas yields no blob", async () => {
    canvasState.blob = null;
    expect(await captureAreaSnapshot(1024500, 1024500)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null instead of throwing when composing fails", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(() => {
      throw new Error("tainted canvas");
    });
    await expect(captureAreaSnapshot(1024500, 1024500)).resolves.toBeNull();
  });

  it("P-53 (AUDIT Appendix B): a second report nearby reuses the decoded tiles instead of downloading them again", async () => {
    await captureAreaSnapshot(1000010, 2000020);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await captureAreaSnapshot(1000020, 2000030);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(decodeMock).toHaveBeenCalledTimes(4);
    // The map re-requested its tiles meanwhile: the next report downloads again.
    invalidateNativeTiles();
    await captureAreaSnapshot(1000010, 2000020);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });
});
