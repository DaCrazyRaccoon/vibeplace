/**
 * src/map/paint-preview-layer.ts on a fake WebGL context: the layer reads the
 * queue in the frame it draws, uploads only what changed and draws the fill
 * and the border of a chunk in one call.
 */
import { describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { WORLD_PIXELS, globalPixelToLngLat } from "@/game/coords";
import { BORDER_FROM_PX, BORDER_FULL_PX, PaintPreviewLayer, borderStrength, borderWidth, paletteBytes } from "@/map/paint-preview-layer";
import type { QueuedPixel } from "@/map/paint-queue";

const px = (globalX: number, globalY: number, colorIndex = 7): QueuedPixel => ({ globalX, globalY, colorIndex, cost: 1 }) as QueuedPixel;

type FakeGL = WebGL2RenderingContext & Record<string, ReturnType<typeof vi.fn>>;

/** A context where every call succeeds and every constant is its own name. */
function fakeGL(): FakeGL {
  const calls = new Map<string, ReturnType<typeof vi.fn>>();
  const make = (name: string) => {
    if (name === "getShaderParameter" || name === "getProgramParameter") return vi.fn(() => true);
    if (name.startsWith("create")) return vi.fn(() => ({ made: name }));
    if (name === "getAttribLocation") return vi.fn(() => 0);
    if (name === "getUniformLocation") return vi.fn((_program: unknown, uniform: string) => ({ uniform }));
    return vi.fn();
  };
  return new Proxy({ drawingBufferWidth: 1280, drawingBufferHeight: 800 } as Record<string, unknown>, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name === name.toUpperCase()) return name;
      if (!calls.has(name)) calls.set(name, make(name));
      return calls.get(name);
    },
    has: () => true,
  }) as unknown as FakeGL;
}

/** A still map that looks at the pixels x0..x1, y0..y1. */
function fakeMap(x0: number, x1: number, y0: number, y1: number, moving = false) {
  const lng = (x: number) => (x / WORLD_PIXELS) * 360 - 180;
  const lat = (y: number) => globalPixelToLngLat(0, y).lat;
  const canvas = { clientWidth: 1280, clientHeight: 800, width: 1280, height: 800 };
  return {
    getBounds: () => ({ getWest: () => lng(x0), getEast: () => lng(x1), getNorth: () => lat(y0), getSouth: () => lat(y1) }),
    getCanvas: () => canvas,
    isMoving: () => moving,
    getBearing: () => 0,
    getPitch: () => 0,
    getCenter: () => ({ lng: lng((x0 + x1) / 2), lat: lat((y0 + y1) / 2) }),
    getZoom: () => 15,
  } as unknown as maplibregl.Map;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const args = { defaultProjectionData: { mainMatrix: IDENTITY } } as unknown as maplibregl.CustomRenderMethodInput;

describe("PaintPreviewLayer", () => {
  it("is a 2d custom layer", () => {
    const layer = new PaintPreviewLayer("preview", () => []);
    expect(layer).toMatchObject({ id: "preview", type: "custom", renderingMode: "2d" });
  });

  it("draws nothing and builds no program for an empty queue", () => {
    const gl = fakeGL();
    const layer = new PaintPreviewLayer("preview", () => []);
    layer.onAdd(fakeMap(0, 1000, 0, 1000));
    layer.render(gl, args);
    expect(gl.createProgram).not.toHaveBeenCalled();
    expect(gl.drawArrays).not.toHaveBeenCalled();
  });

  it("reads the queue in the frame it draws: the upload and the draw are one render call", () => {
    const gl = fakeGL();
    let queue = [px(1000, 2000)];
    const layer = new PaintPreviewLayer("preview", () => queue);
    layer.onAdd(fakeMap(900, 1100, 1900, 2100));
    layer.render(gl, args);
    // The palette, then the one chunk.
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);
    // A frame with the same queue uploads nothing.
    layer.render(gl, args);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
    // The queue changed since the last frame: this frame shows it.
    queue = [px(1000, 2000), px(1003, 2000, 0)];
    layer.render(gl, args);
    expect(gl.texImage2D).toHaveBeenCalledTimes(3);
    const data = vi.mocked(gl.texImage2D).mock.calls.at(-1)!.at(-1) as unknown as Uint8Array;
    const at = ((2000 - 1792) * 256 + (1003 - 768)) * 2;
    expect([data[at], data[at + 1]]).toEqual([0, 255]);
    expect(gl.drawArrays).toHaveBeenCalledTimes(3);
  });

  it("draws only the chunks in view, and a date-line chunk in each world copy", () => {
    const gl = fakeGL();
    const layer = new PaintPreviewLayer("preview", () => [px(WORLD_PIXELS - 3, 500), px(2, 500), px(900_000, 500)]);
    layer.onAdd(fakeMap(WORLD_PIXELS - 100, WORLD_PIXELS + 100, 400, 600));
    layer.render(gl, args);
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
    const xs = vi.mocked(gl.uniformMatrix4fv).mock.calls.map((call) => Math.round((call[2] as Float32Array)[12]! * WORLD_PIXELS));
    // Clip x of the two corners: just west of the world's east edge, and on it.
    expect(xs.sort((a, b) => a - b)).toEqual([WORLD_PIXELS - 256, WORLD_PIXELS]);
  });

  it("deletes the texture of a chunk that emptied", () => {
    const gl = fakeGL();
    let queue = [px(1000, 2000)];
    const layer = new PaintPreviewLayer("preview", () => queue);
    layer.onAdd(fakeMap(900, 1100, 1900, 2100));
    layer.render(gl, args);
    queue = [];
    layer.render(gl, args);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    expect(layer.chunks.chunks.size).toBe(0);
  });

  it("a style swap (remove, add again) keeps the queue and uploads it again", () => {
    const gl = fakeGL();
    const map = fakeMap(900, 1100, 1900, 2100);
    const queue = [px(1000, 2000)];
    const layer = new PaintPreviewLayer("preview", () => queue);
    layer.onAdd(map);
    layer.render(gl, args);
    layer.onRemove(map, gl);
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
    layer.render(gl, args);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);
    layer.onAdd(map);
    layer.render(gl, args);
    expect(gl.createProgram).toHaveBeenCalledTimes(2);
    expect(gl.texImage2D).toHaveBeenCalledTimes(4);
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
  });

  it("a shader that does not build is reported once and the map keeps drawing", () => {
    const gl = fakeGL();
    vi.mocked(gl.getShaderParameter).mockReturnValue(false);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const layer = new PaintPreviewLayer("preview", () => [px(1000, 2000)]);
    layer.onAdd(fakeMap(900, 1100, 1900, 2100));
    expect(() => layer.render(gl, args)).not.toThrow();
    layer.render(gl, args);
    expect(error).toHaveBeenCalledTimes(1);
    expect(gl.drawArrays).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("border look", () => {
  it("has no border on small pixels and a full one on large pixels", () => {
    expect(borderStrength(BORDER_FROM_PX - 1)).toBe(0);
    expect(borderStrength(BORDER_FROM_PX)).toBe(0);
    expect(borderStrength(BORDER_FULL_PX)).toBe(1);
    expect(borderStrength(40)).toBe(1);
    const mid = borderStrength((BORDER_FROM_PX + BORDER_FULL_PX) / 2);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it("is 1 CSS pixel wide, up to 2 on very large pixels", () => {
    expect(borderWidth(6)).toBe(1);
    expect(borderWidth(36)).toBe(1.5);
    expect(borderWidth(200)).toBe(2);
  });

  it("the palette texture holds each colour at its id", () => {
    const bytes = paletteBytes();
    expect(bytes).toHaveLength(256 * 4);
    expect([...bytes.slice(7 * 4, 7 * 4 + 4)]).toEqual([237, 28, 36, 255]);
  });
});
