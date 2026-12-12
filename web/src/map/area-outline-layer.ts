/**
 * AreaOutlineLayer: the staff outline of the select area tool. It marks the
 * pixels of the ticked painters inside the rectangle, so a transparent pixel
 * or one painter's part of a one-colour picture can be seen.
 *
 * Same technique as the paint preview (paint-preview-layer.ts): the pixels
 * live in chunk textures and the fragment shader draws the border of a pixel
 * from its own texel, so the border is on the pixel at every zoom and does
 * not trail while panning. A draw costs one quad a chunk in view, whatever
 * the number of pixels.
 *
 * The look: magenta, which no map style uses and which is neither the blue of
 * the selection rectangle nor the black or white border of a queued pixel.
 * Close up a pixel gets a dark edge, a magenta ring inside it and a faint
 * magenta tint: one of the two tones reads on any colour. Smaller pixels drop
 * the dark edge, then the ring, and the tint grows stronger.
 *
 * Zoomed out, where a game pixel is under MARK_MIN_PX on screen, the layer
 * draws a coarser grid instead (2, 4, 8 … game pixels a mark): a mark is on
 * when any pixel in it is, so a lone pixel never vanishes.
 */
import type * as maplibregl from "maplibre-gl";
import type { AreaPixels } from "@/api/types";
import { WORLD_PIXELS } from "@/game/coords";
import { CHUNK, PixelChunks, chunkMatrix } from "./paint-preview-chunks";
import { beginChunks, bindChunk, buildProgram, quadBuffer, viewBounds, viewGeometry, type GL } from "./paint-preview-layer";

/** Game pixels a mark, from exact to coarse. */
export const OUTLINE_CELLS = [1, 2, 4, 8, 16, 32, 64] as const;
/** A mark is at least this many CSS pixels wide while a coarser grid is left. */
export const MARK_MIN_PX = 3;

/** MapLibre's tile size: the world is this many CSS pixels wide at zoom 0. */
const MAP_TILE_SIZE = 512;

/** CSS pixels a game pixel at a map zoom. */
export function pixelSize(zoom: number): number {
  return (MAP_TILE_SIZE * 2 ** zoom) / WORLD_PIXELS;
}

/** Index into OUTLINE_CELLS of the grid drawn when a game pixel is `size` CSS pixels. */
export function outlineLevel(size: number): number {
  for (let level = 0; level < OUTLINE_CELLS.length; level++) {
    if (size * OUTLINE_CELLS[level]! >= MARK_MIN_PX) return level;
  }
  return OUTLINE_CELLS.length - 1;
}

/** One server box [x0, y0, x1, y1] and the answer for it. */
export interface OutlinePart {
  x0: number;
  y0: number;
  pixels: AreaPixels;
}

/** World x, y pairs of the pixels of the ticked painters. */
export function tickedPixels(parts: readonly OutlinePart[], ticked: ReadonlySet<number>): Int32Array {
  let pairs = 0;
  for (const part of parts) {
    for (const painter of part.pixels.painters) if (ticked.has(painter.userId)) pairs += painter.xy.length >> 1;
  }
  const out = new Int32Array(pairs * 2);
  let at = 0;
  for (const part of parts) {
    for (const painter of part.pixels.painters) {
      if (!ticked.has(painter.userId)) continue;
      for (let i = 0; i + 1 < painter.xy.length; i += 2) {
        out[at++] = part.x0 + painter.xy[i]!;
        out[at++] = part.y0 + painter.xy[i + 1]!;
      }
    }
  }
  return out;
}

const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * How a mark `size` CSS pixels wide is drawn: `line` is the width of the dark
 * edge and of the ring (CSS pixels), `ring` and `dark` their strength (0..1),
 * `tint` the opacity of the fill.
 */
export function outlineLook(size: number): { line: number; ring: number; dark: number; tint: number } {
  return {
    line: Math.max(1, Math.min(2.5, size / 14)),
    ring: smooth(3.5, 5, size),
    dark: smooth(5.5, 7.5, size),
    tint: 0.7 - 0.5 * smooth(4, 12, size),
  };
}

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_index;
// Device pixels a mark.
uniform float u_scale;
// Width of the edge and of the ring in device pixels; their strength; the fill opacity.
uniform float u_line;
uniform float u_ring;
uniform float u_dark;
uniform float u_tint;
varying vec2 v_px;
void main() {
  vec2 cell = min(floor(v_px), ${CHUNK - 1}.0);
  vec2 inside = v_px - cell;
  vec4 texel = texture2D(u_index, (cell + 0.5) / ${CHUNK}.0);
  if (texel.a < 0.5) discard;
  // Distance to the nearest edge of the mark, in device pixels.
  float edge = min(min(inside.x, inside.y), min(1.0 - inside.x, 1.0 - inside.y)) * u_scale;
  float outer = clamp(u_line - edge + 0.5, 0.0, 1.0) * u_dark;
  float ring = clamp(u_line * (1.0 + u_dark) - edge + 0.5, 0.0, 1.0) * u_ring;
  vec3 accent = vec3(1.0, 0.25, 0.9);
  vec3 rgb = mix(accent, vec3(0.06, 0.0, 0.05), outer);
  float alpha = mix(mix(u_tint, 1.0, ring), 0.95, outer);
  gl_FragColor = vec4(rgb * alpha, alpha);
}`;

interface Program {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  position: number;
  matrix: WebGLUniformLocation | null;
  index: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  line: WebGLUniformLocation | null;
  ring: WebGLUniformLocation | null;
  dark: WebGLUniformLocation | null;
  tint: WebGLUniformLocation | null;
}

export class AreaOutlineLayer implements maplibregl.CustomLayerInterface {
  readonly id: string;
  readonly type = "custom" as const;
  readonly renderingMode = "2d" as const;
  /** One grid a cell size of OUTLINE_CELLS. */
  readonly levels = OUTLINE_CELLS.map((cell) => new PixelChunks(cell));

  private map: maplibregl.Map | null = null;
  private gpu: Program | null = null;
  /** A shader that does not build is reported once, not every frame. */
  private broken = false;

  constructor(id: string) {
    this.id = id;
  }

  /** Replace the marked pixels: world x, y pairs. Ask the map for a frame afterwards. */
  setPixels(xy: ArrayLike<number>): void {
    for (const level of this.levels) level.clear();
    for (let i = 0; i + 1 < xy.length; i += 2) {
      const x = xy[i]!;
      const y = xy[i + 1]!;
      if (x < 0 || x >= WORLD_PIXELS || y < 0 || y >= WORLD_PIXELS) continue;
      for (const level of this.levels) level.mark(x, y, 1);
    }
  }

  onAdd(map: maplibregl.Map): void {
    this.map = map;
  }

  /** Also runs on a style swap: the same layer object is added again after it. */
  onRemove(_map: maplibregl.Map, gl: GL): void {
    if (this.gpu) {
      gl.deleteProgram(this.gpu.program);
      gl.deleteBuffer(this.gpu.buffer);
      this.gpu = null;
    }
    for (const level of this.levels) {
      for (const chunk of level.chunks.values()) {
        if (chunk.texture) gl.deleteTexture(chunk.texture);
      }
      for (const texture of level.takeDropped()) gl.deleteTexture(texture);
      level.forgetTextures();
    }
    this.map = null;
  }

  render(gl: GL, args: maplibregl.CustomRenderMethodInput): void {
    const map = this.map;
    if (!map || this.broken) return;
    for (const level of this.levels) {
      for (const texture of level.takeDropped()) gl.deleteTexture(texture);
    }
    const size = pixelSize(map.getZoom());
    const grid = this.levels[outlineLevel(size)]!;
    if (grid.chunks.size === 0) return;
    const visible = grid.visible(viewBounds(map));
    if (visible.length === 0) return;

    const gpu = this.program(gl);
    if (!gpu) return;
    beginChunks(gl, gpu.program, gpu.buffer, gpu.position);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(gpu.index, 0);

    const { ratio, shiftX, shiftY } = viewGeometry(map, gl);
    const mark = size * grid.cell;
    const look = outlineLook(mark);
    gl.uniform1f(gpu.scale, mark * ratio);
    gl.uniform1f(gpu.line, look.line * ratio);
    gl.uniform1f(gpu.ring, look.ring);
    gl.uniform1f(gpu.dark, look.dark);
    gl.uniform1f(gpu.tint, look.tint);

    const main = args.defaultProjectionData.mainMatrix;
    for (const { chunk, x, y } of visible) {
      bindChunk(gl, chunk);
      gl.uniformMatrix4fv(gpu.matrix, false, chunkMatrix(main, x, y, shiftX, shiftY, grid.cell));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  private program(gl: GL): Program | null {
    if (this.gpu) return this.gpu;
    try {
      const program = buildProgram(gl, FRAGMENT);
      this.gpu = {
        program,
        buffer: quadBuffer(gl),
        position: gl.getAttribLocation(program, "a_pos"),
        matrix: gl.getUniformLocation(program, "u_matrix"),
        index: gl.getUniformLocation(program, "u_index"),
        scale: gl.getUniformLocation(program, "u_scale"),
        line: gl.getUniformLocation(program, "u_line"),
        ring: gl.getUniformLocation(program, "u_ring"),
        dark: gl.getUniformLocation(program, "u_dark"),
        tint: gl.getUniformLocation(program, "u_tint"),
      };
      return this.gpu;
    } catch (error) {
      this.broken = true;
      console.error(error);
      return null;
    }
  }
}
