/**
 * src/map/area-outline-layer.ts: which pixels the staff outline marks, how a
 * mark looks at each zoom, and the layer on a fake WebGL context.
 */
import { describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { WORLD_PIXELS, globalPixelToLngLat } from "@/game/coords";
import {
  AreaOutlineLayer,
  MARK_MIN_PX,
  OUTLINE_CELLS,
  outlineLevel,
  outlineLook,
  pixelSize,
  tickedPixels,
} from "@/map/area-outline-layer";
import { CHUNK } from "@/map/paint-preview-chunks";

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

/** A still map that looks at the pixels x0..x1, y0..y1 at `zoom`. */
function fakeMap(x0: number, x1: number, y0: number, y1: number, zoom: number) {
  const lng = (x: number) => (x / WORLD_PIXELS) * 360 - 180;
  const lat = (y: number) => globalPixelToLngLat(0, y).lat;
  const canvas = { clientWidth: 1280, clientHeight: 800, width: 1280, height: 800 };
  return {
    getBounds: () => ({ getWest: () => lng(x0), getEast: () => lng(x1), getNorth: () => lat(y0), getSouth: () => lat(y1) }),
    getCanvas: () => canvas,
    isMoving: () => false,
    getBearing: () => 0,
    getPitch: () => 0,
    getCenter: () => ({ lng: lng((x0 + x1) / 2), lat: lat((y0 + y1) / 2) }),
    getZoom: () => zoom,
  } as unknown as maplibregl.Map;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const args = { defaultProjectionData: { mainMatrix: IDENTITY } } as unknown as maplibregl.CustomRenderMethodInput;
/** The zoom at which a game pixel is `size` CSS pixels. */
const zoomFor = (size: number) => Math.log2((size * WORLD_PIXELS) / 512);
const uniform = (gl: FakeGL, name: string) =>
  vi.mocked(gl.uniform1f).mock.calls.filter((call) => (call[0] as unknown as { uniform: string }).uniform === name).at(-1)![1];

describe("tickedPixels", () => {
  const parts = [
    { x0: 1000, y0: 2000, pixels: { painters: [{ userId: 7, xy: [0, 0, 3, 1] }, { userId: 8, xy: [5, 5] }], count: 3, truncated: false } },
    { x0: 0, y0: 2000, pixels: { painters: [{ userId: 8, xy: [2, 9] }], count: 1, truncated: false } },
  ];

  it("gives the world pixels of the ticked painters only, each part from its own corner", () => {
    expect([...tickedPixels(parts, new Set([7]))]).toEqual([1000, 2000, 1003, 2001]);
    expect([...tickedPixels(parts, new Set([8]))]).toEqual([1005, 2005, 2, 2009]);
    expect(tickedPixels(parts, new Set([7, 8]))).toHaveLength(8);
  });

  it("is empty when nobody is ticked, or a ticked painter has no pixels here", () => {
    expect(tickedPixels(parts, new Set())).toHaveLength(0);
    expect(tickedPixels(parts, new Set([99]))).toHaveLength(0);
  });
});

describe("outline look", () => {
  it("draws exact pixels while one is at least the smallest mark, then the coarsest grid that keeps marks that large", () => {
    expect(outlineLevel(40)).toBe(0);
    expect(outlineLevel(MARK_MIN_PX)).toBe(0);
    expect(OUTLINE_CELLS[outlineLevel(2)]).toBe(2);
    expect(OUTLINE_CELLS[outlineLevel(0.3)]).toBe(16);
    for (const size of [2.9, 1, 0.5, 0.2, 0.06]) {
      const cell = OUTLINE_CELLS[outlineLevel(size)]!;
      expect(size * cell).toBeGreaterThanOrEqual(MARK_MIN_PX);
      expect(size * cell).toBeLessThan(MARK_MIN_PX * 2);
    }
    // Further out than the coarsest grid covers: still the coarsest grid.
    expect(outlineLevel(0.001)).toBe(OUTLINE_CELLS.length - 1);
  });

  it("small marks are a strong tint without a border; large ones a dark edge, a ring and a faint tint", () => {
    expect(outlineLook(3)).toEqual({ line: 1, ring: 0, dark: 0, tint: 0.7 });
    const mid = outlineLook(5);
    expect(mid.ring).toBe(1);
    expect(mid.dark).toBe(0);
    const large = outlineLook(40);
    expect(large.ring).toBe(1);
    expect(large.dark).toBe(1);
    expect(large.tint).toBeCloseTo(0.2);
    expect(large.line).toBe(2.5);
  });

  it("knows the size of a game pixel at a zoom", () => {
    expect(pixelSize(zoomFor(8))).toBeCloseTo(8);
  });
});

describe("AreaOutlineLayer", () => {
  it("marks each pixel in every grid, and a coarse mark is on when any pixel in it is", () => {
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000, 1001, 2000, 1010, 2000, -1, 5, WORLD_PIXELS, 5]);
    expect(layer.levels.map((level) => level.cell)).toEqual([...OUTLINE_CELLS]);
    expect([...layer.levels[0]!.chunks.values()].map((chunk) => chunk.count)).toEqual([3]);
    // 8-pixel marks: 1000 and 1001 share one, 1010 is the next.
    expect([...layer.levels[3]!.chunks.values()].map((chunk) => chunk.count)).toEqual([2]);
    expect([...layer.levels[6]!.chunks.values()].map((chunk) => chunk.count)).toEqual([1]);
  });

  it("setPixels replaces what was marked", () => {
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000, 5000, 2000]);
    expect(layer.levels[0]!.chunks.size).toBe(2);
    layer.setPixels([1000, 2001]);
    const [chunk] = layer.levels[0]!.chunks.values();
    expect(layer.levels[0]!.chunks.size).toBe(1);
    expect(chunk!.count).toBe(1);
    layer.setPixels([]);
    expect(layer.levels.every((level) => level.chunks.size === 0)).toBe(true);
  });

  it("draws nothing and builds no program without pixels", () => {
    const gl = fakeGL();
    const layer = new AreaOutlineLayer("outline");
    layer.onAdd(fakeMap(900, 1100, 1900, 2100, zoomFor(8)));
    layer.render(gl, args);
    expect(gl.createProgram).not.toHaveBeenCalled();
    expect(gl.drawArrays).not.toHaveBeenCalled();
  });

  it("close up it draws the exact pixels, one quad a chunk in view, with a border", () => {
    const gl = fakeGL();
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000, 1001, 2000, 900_000, 2000]);
    layer.onAdd(fakeMap(900, 1100, 1900, 2100, zoomFor(16)));
    layer.render(gl, args);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    const data = vi.mocked(gl.texImage2D).mock.calls[0]!.at(-1) as unknown as Uint8Array;
    const at = ((2000 - 1792) * CHUNK + (1000 - 768)) * 2;
    expect([data[at + 1], data[at + 3], data[at + 5]]).toEqual([255, 255, 0]);
    expect(uniform(gl, "u_scale")).toBeCloseTo(16);
    expect(uniform(gl, "u_dark")).toBe(1);
    // The next frame uploads nothing.
    layer.render(gl, args);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
  });

  it("zoomed out it draws the coarse grid: marks of at least 3 CSS pixels, no border", () => {
    const gl = fakeGL();
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000]);
    layer.onAdd(fakeMap(0, 4000, 0, 4000, zoomFor(0.2)));
    layer.render(gl, args);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);
    // 16 game pixels a mark at a fifth of a CSS pixel a game pixel.
    expect(uniform(gl, "u_scale")).toBeCloseTo(3.2);
    expect(uniform(gl, "u_ring")).toBe(0);
    expect(uniform(gl, "u_dark")).toBe(0);
    const matrix = vi.mocked(gl.uniformMatrix4fv).mock.calls[0]![2] as Float32Array;
    expect(matrix[0]! * WORLD_PIXELS).toBeCloseTo(16);
  });

  it("new pixels drop the old textures; a style swap frees everything and uploads again", () => {
    const gl = fakeGL();
    const map = fakeMap(900, 1100, 1900, 2100, zoomFor(16));
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000]);
    layer.onAdd(map);
    layer.render(gl, args);
    layer.setPixels([1001, 2000]);
    layer.render(gl, args);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    layer.onRemove(map, gl);
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2);
    layer.render(gl, args);
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
    layer.onAdd(map);
    layer.render(gl, args);
    expect(gl.createProgram).toHaveBeenCalledTimes(2);
    expect(gl.texImage2D).toHaveBeenCalledTimes(3);
  });

  it("a shader that does not build is reported once and the map keeps drawing", () => {
    const gl = fakeGL();
    vi.mocked(gl.getShaderParameter).mockReturnValue(false);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const layer = new AreaOutlineLayer("outline");
    layer.setPixels([1000, 2000]);
    layer.onAdd(fakeMap(900, 1100, 1900, 2100, zoomFor(16)));
    expect(() => layer.render(gl, args)).not.toThrow();
    layer.render(gl, args);
    expect(error).toHaveBeenCalledTimes(1);
    expect(gl.drawArrays).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
