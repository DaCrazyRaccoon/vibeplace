/**
 * templates/aseprite.ts: what is refused before any pixel is drawn. Drawing
 * itself needs a real canvas and is checked in a browser.
 */
import { describe, expect, it } from "vitest";
import { AsepriteError, asepriteToCanvas, isAsepriteName } from "@/templates/aseprite";

function header(width: number, height: number, depth = 32, frames = 1): ArrayBuffer {
  const buffer = new ArrayBuffer(128 + 16);
  const dv = new DataView(buffer);
  dv.setUint16(4, 0xa5e0, true);
  dv.setUint16(6, frames, true);
  dv.setUint16(8, width, true);
  dv.setUint16(10, height, true);
  dv.setUint16(12, depth, true);
  dv.setUint32(128, 16, true);
  dv.setUint16(132, 0xf1fa, true);
  return buffer;
}

describe("Aseprite files", () => {
  it("knows them by name", () => {
    expect(isAsepriteName("Knight.aseprite")).toBe(true);
    expect(isAsepriteName("KNIGHT.ASE")).toBe(true);
    expect(isAsepriteName("knight.png")).toBe(false);
  });

  it("refuses a file that is not one", async () => {
    await expect(asepriteToCanvas(new ArrayBuffer(200), 8192, 16_777_216)).rejects.toMatchObject({ tooLarge: false });
    await expect(asepriteToCanvas(new ArrayBuffer(10), 8192, 16_777_216)).rejects.toBeInstanceOf(AsepriteError);
  });

  it("refuses a sprite above the limits as too large", async () => {
    await expect(asepriteToCanvas(header(9000, 10), 8192, 16_777_216)).rejects.toMatchObject({ tooLarge: true });
    await expect(asepriteToCanvas(header(5000, 5000), 8192, 16_777_216)).rejects.toMatchObject({ tooLarge: true });
  });

  it("refuses an empty sprite, an unknown depth and a file without layers", async () => {
    await expect(asepriteToCanvas(header(0, 10), 8192, 16_777_216)).rejects.toMatchObject({ tooLarge: false });
    await expect(asepriteToCanvas(header(10, 10, 24), 8192, 16_777_216)).rejects.toMatchObject({ tooLarge: false });
    await expect(asepriteToCanvas(header(10, 10), 8192, 16_777_216)).rejects.toThrow("no layers");
  });
});
