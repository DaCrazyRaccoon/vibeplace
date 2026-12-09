import { afterEach, describe, expect, it, vi } from "vitest";
import { AllianceImageReadError, dataUrlBytes, readAllianceImage } from "@/game/alliance-image";

function stubBitmap(width: number, height: number) {
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close })));
  return close;
}

/** A canvas whose encoder answers with `sizes` bytes per call, in order. */
function stubCanvas(sizes: number[]) {
  const drawImage = vi.fn();
  const toDataURL = vi.fn((type: string) => `data:${type};base64,${"A".repeat(Math.ceil(((sizes.shift() ?? 0) * 4) / 3))}`);
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }), toDataURL };
  const real = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) =>
    tag === "canvas" ? (canvas as unknown as HTMLCanvasElement) : real(tag)) as typeof document.createElement);
  return { canvas, drawImage, toDataURL };
}

const png = (bytes = 3) => new File([new Uint8Array(bytes)], "a.png", { type: "image/png" });

async function reason(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AllianceImageReadError);
  return (error as AllianceImageReadError).reason;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readAllianceImage", () => {
  it("refuses a type the server does not store", async () => {
    stubBitmap(10, 10);
    expect(await reason(readAllianceImage(new File(["x"], "a.gif", { type: "image/gif" }), "avatar"))).toBe("type");
  });

  it("says so when the file is not an image the browser can decode", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => Promise.reject(new Error("bad"))));
    expect(await reason(readAllianceImage(png(), "avatar"))).toBe("read");
  });

  it("sends a file inside the limits as it is", async () => {
    const close = stubBitmap(256, 256);
    const url = await readAllianceImage(png(), "avatar");
    expect(url).toBe("data:image/png;base64,AAAA");
    expect(close).toHaveBeenCalled();
  });

  it("crops a larger image around its centre to the full size", async () => {
    stubBitmap(2000, 1000);
    const { canvas, drawImage, toDataURL } = stubCanvas([1000]);
    const url = await readAllianceImage(png(), "banner");
    expect([canvas.width, canvas.height]).toEqual([960, 320]);
    // 2000 x 1000 covers 960 x 320 at 0.48: 960 x 480, 80 cut above and below.
    expect(drawImage.mock.calls[0].slice(1)).toEqual([0, -80, 960, 480]);
    expect(toDataURL).toHaveBeenCalledTimes(1);
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("never enlarges a small side: a wide strip keeps its height", async () => {
    stubBitmap(1024, 100);
    const { canvas } = stubCanvas([1000]);
    await readAllianceImage(png(), "avatar");
    expect([canvas.width, canvas.height]).toEqual([256, 100]);
  });

  it("re-encodes a heavy file, stepping down to JPEG until it fits", async () => {
    stubBitmap(256, 256);
    const { toDataURL } = stubCanvas([400_000, 350_000, 200_000]);
    const url = await readAllianceImage(png(400_000), "avatar");
    expect(toDataURL.mock.calls.map((call) => call[0])).toEqual(["image/png", "image/jpeg", "image/jpeg"]);
    expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(dataUrlBytes(url)).toBeLessThanOrEqual(300 * 1024);
  });

  it("gives up when no encoding fits 300 KB", async () => {
    stubBitmap(256, 256);
    stubCanvas([400_000, 400_000, 400_000]);
    expect(await reason(readAllianceImage(png(400_000), "avatar"))).toBe("size");
  });
});
