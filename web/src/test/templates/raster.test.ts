/**
 * templates/raster.ts, loadImage only: decoding an image and refusing one
 * too large to draw. jsdom loads no images, so Image is a stand-in that
 * reports the size (or the failure) a test gives it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());

import { MAX_DECODE_PIXELS, MAX_DECODE_SIDE, gridRgba, loadImage } from "@/templates/raster";
import { isEdgePixel } from "@/templates/progress";
import { markerRadius } from "@/templates/TemplateLayer";

/** What the next decoded image reports: its size, or "error" when it cannot be decoded. */
let next: { w: number; h: number } | "error";

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private url = "";

  get src() {
    return this.url;
  }
  set src(url: string) {
    this.url = url;
    const result = next;
    queueMicrotask(() => {
      if (result === "error") return this.onerror?.();
      this.naturalWidth = result.w;
      this.naturalHeight = result.h;
      this.onload?.();
    });
  }
}

function decode(result: typeof next) {
  next = result;
  vi.stubGlobal("Image", FakeImage);
  return loadImage("data:image/png;base64,AAAA");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadImage", () => {
  it("gives the decoded image, loaded from the URL", async () => {
    const image = await decode({ w: 40, h: 20 });
    expect(image).toBeInstanceOf(FakeImage);
    expect(image.src).toBe("data:image/png;base64,AAAA");
    expect(image).toMatchObject({ naturalWidth: 40, naturalHeight: 20 });
  });

  it("takes an image right at the limits", async () => {
    expect(MAX_DECODE_SIDE).toBe(8192);
    expect(MAX_DECODE_PIXELS).toBe(16_777_216);
    await expect(decode({ w: MAX_DECODE_SIDE, h: MAX_DECODE_PIXELS / MAX_DECODE_SIDE })).resolves.toBeInstanceOf(FakeImage);
    await expect(decode({ w: 4096, h: 4096 })).resolves.toBeInstanceOf(FakeImage);
  });

  it("refuses an image wider or taller than the longest side", async () => {
    await expect(decode({ w: MAX_DECODE_SIDE + 1, h: 1 })).rejects.toThrow("image too large");
    await expect(decode({ w: 1, h: MAX_DECODE_SIDE + 1 })).rejects.toThrow("image too large");
  });

  it("refuses an image with too many pixels, each side within the limit", async () => {
    await expect(decode({ w: MAX_DECODE_SIDE, h: MAX_DECODE_PIXELS / MAX_DECODE_SIDE + 1 })).rejects.toThrow("image too large");
    await expect(decode({ w: 4097, h: 4097 })).rejects.toThrow("image too large");
  });

  it("refuses an image with no pixels", async () => {
    await expect(decode({ w: 0, h: 20 })).rejects.toThrow("empty image");
    await expect(decode({ w: 20, h: 0 })).rejects.toThrow("empty image");
  });

  it("fails when the image cannot be decoded", async () => {
    await expect(decode("error")).rejects.toThrow("image could not be decoded");
  });
});

describe("isEdgePixel", () => {
  // 5 x 5: colour 1 everywhere, a 2 at (3, 2) and a hole at (1, 1).
  const w = 5;
  const h = 5;
  const indices = new Int16Array(w * h).fill(1);
  indices[2 * w + 3] = 2;
  indices[1 * w + 1] = -1;
  const kept = (mode: "all" | "outer") => {
    const out: string[] = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (indices[y * w + x]! >= 0 && isEdgePixel(indices, w, h, x, y, mode)) out.push(`${x},${y}`);
    return out;
  };

  it("always keeps the image border", () => {
    expect(isEdgePixel(indices, w, h, 0, 2, "outer")).toBe(true);
    expect(isEdgePixel(indices, w, h, 4, 4, "all")).toBe(true);
  });

  it("outer keeps only pixels touching a transparent one, corners included", () => {
    expect(kept("outer")).toEqual(["2,1", "1,2", "2,2"]);
  });

  it("all also keeps pixels touching another colour", () => {
    expect(kept("all")).toEqual(["2,1", "3,1", "1,2", "2,2", "3,2", "2,3", "3,3"]);
  });
});

describe("gridRgba: missing pixels only", () => {
  const alpha = (data: Uint8ClampedArray) => Array.from({ length: data.length / 4 }, (_, p) => data[p * 4 + 3]);

  it("leaves out the pixels the canvas already has", () => {
    const indices = Int16Array.from([5, 5, 5, 5, 5]);
    const skip = Uint8Array.from([1, 0, 1, 1, 0]);
    expect(alpha(gridRgba(indices, 5, 1, null, "off", skip))).toEqual([0, 255, 0, 0, 255]);
  });

  it("marks each drawn pixel with a half see-through square, the pixel itself at full colour", () => {
    const indices = Int16Array.from([-1, -1, -1, -1, -1, -1, -1, 5, -1, -1, -1, -1, -1, -1, -1]);
    const data = gridRgba(indices, 5, 3, null, "off", null, 1);
    expect(alpha(data)).toEqual([0, 150, 150, 150, 0, 0, 150, 255, 150, 0, 0, 150, 150, 150, 0]);
  });

  it("keeps the selected-colour filter", () => {
    const indices = Int16Array.from([5, 7, 5]);
    expect(alpha(gridRgba(indices, 3, 1, 7, "off", Uint8Array.from([0, 0, 0])))).toEqual([0, 255, 0]);
  });

  it("marks larger the further out the map is, and not at all close in", () => {
    expect(markerRadius(8)).toBe(3);
    expect(markerRadius(11.5)).toBe(1);
    expect(markerRadius(13)).toBe(0);
  });
});
