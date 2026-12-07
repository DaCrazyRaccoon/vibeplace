/**
 * templates/raster.ts, loadImage only: decoding an image and refusing one
 * too large to draw. jsdom loads no images, so Image is a stand-in that
 * reports the size (or the failure) a test gives it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());

import { MAX_DECODE_PIXELS, MAX_DECODE_SIDE, loadImage } from "@/templates/raster";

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
