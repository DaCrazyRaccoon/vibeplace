/**
 * PaintPreviewLayer: the queued pixels on the map, as one MapLibre custom
 * layer.
 *
 * Every frame the layer reads the queue, updates the chunk textures
 * (paint-preview-chunks.ts) and draws them. The fragment shader paints the
 * colour of a queued pixel and, close up, a border just inside its edge, both
 * from the same texel. The border is therefore always on the pixel it belongs
 * to: during a line or shape drag, after release, while panning and zooming,
 * for eraser marks and at the date line.
 *
 * It replaces a canvas raster for the fill plus a GeoJSON line layer for the
 * outline. The GeoJSON went through MapLibre's worker, so the outline came a
 * few frames after the fill (it trailed a dragged shape), and above 4,000
 * pixels in view it changed from a grid to one contour.
 *
 * The look: 90% colour; from about 4 CSS pixels a game pixel the border fades
 * in, dark on light colours and white on dark ones, so it reads on any map
 * style and on any queued colour. Eraser marks are a red tint with a red
 * border, so the pixel being erased stays visible.
 */
import type * as maplibregl from "maplibre-gl";
import { WORLD_PIXELS, lngLatToGlobalPixel } from "@/game/coords";
import { PALETTE } from "@/game/palette";
import { CHUNK, PaintPreviewChunks, alignShift, chunkMatrix, type PixelBounds, type PreviewChunk } from "./paint-preview-chunks";
import type { QueuedPixel } from "./paint-queue";

/** The id of the preview layer on the map. TemplateLayer keeps templates under it; the staff outline too. */
export const PAINT_PREVIEW_LAYER_ID = "openplace-paint-queue-canvas-fill";

/** CSS pixels a game pixel at which the border starts to show, and is at full strength. */
export const BORDER_FROM_PX = 4;
export const BORDER_FULL_PX = 7;
/** Border strength 0..1 for a game pixel `size` CSS pixels wide (the shader's smoothstep). */
export function borderStrength(size: number): number {
  const t = Math.max(0, Math.min(1, (size - BORDER_FROM_PX) / (BORDER_FULL_PX - BORDER_FROM_PX)));
  return t * t * (3 - 2 * t);
}

/** Border width in CSS pixels: 1, growing to 2 when a game pixel is large on screen. */
export function borderWidth(size: number): number {
  return Math.max(1, Math.min(2, size / 24));
}

const PALETTE_SIZE = 256;

let placedDimmed = false;
/** Draw the queued pixels dark (the template highlight is on). True when that changed: the caller asks for the frame. */
export function setPlacedDimmed(on: boolean): boolean {
  const changed = placedDimmed !== on;
  placedDimmed = on;
  return changed;
}

/** Shared with the staff outline (area-outline-layer.ts): a unit quad to chunk texels. */
export const VERTEX = `
attribute vec2 a_pos;
uniform mat4 u_matrix;
varying vec2 v_px;
void main() {
  v_px = a_pos * ${CHUNK}.0;
  gl_Position = u_matrix * vec4(v_px, 0.0, 1.0);
}`;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_index;
uniform sampler2D u_palette;
// Device pixels a game pixel.
uniform float u_scale;
// Border width in device pixels, and its strength at this zoom (0..1).
uniform float u_line;
uniform float u_border;
// 1: placed pixels go dark (a template highlights what is still missing).
uniform float u_dim;
varying vec2 v_px;
void main() {
  vec2 cell = min(floor(v_px), ${CHUNK - 1}.0);
  vec2 inside = v_px - cell;
  vec4 texel = texture2D(u_index, (cell + 0.5) / ${CHUNK}.0);
  if (texel.a < 0.5) discard;
  float index = floor(texel.r * 255.0 + 0.5);
  float eraser = 1.0 - step(0.5, index);
  // Distance to the nearest edge of the game pixel, in device pixels.
  float edge = min(min(inside.x, inside.y), min(1.0 - inside.x, 1.0 - inside.y)) * u_scale;
  float line = clamp(u_line * (1.0 + 0.5 * eraser) - edge + 0.5, 0.0, 1.0) * u_border;
  vec3 color = texture2D(u_palette, vec2((index + 0.5) / ${PALETTE_SIZE}.0, 0.5)).rgb;
  float light = step(0.6, dot(color, vec3(0.299, 0.587, 0.114)));
  vec3 ink = mix(vec3(1.0), vec3(0.07), light);
  vec3 rgb = mix(color, ink, line * mix(0.9, 0.65, light));
  rgb = mix(rgb, rgb * 0.45, u_dim);
  float alpha = mix(0.9, 1.0, line);
  // Eraser marks: the app's danger red (#C22730), light inside so the pixel shows.
  vec3 red = vec3(0.761, 0.153, 0.188);
  rgb = mix(rgb, red, eraser);
  alpha = mix(alpha, mix(mix(0.55, 0.3, u_border), 0.95, line), eraser);
  gl_FragColor = vec4(rgb * alpha, alpha);
}`;

interface Program {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  palette: WebGLTexture;
  position: number;
  matrix: WebGLUniformLocation | null;
  index: WebGLUniformLocation | null;
  paletteUnit: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  line: WebGLUniformLocation | null;
  border: WebGLUniformLocation | null;
  dim: WebGLUniformLocation | null;
}

export type GL = WebGLRenderingContext | WebGL2RenderingContext;

function compile(gl: GL, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("paint preview: no shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`paint preview shader: ${gl.getShaderInfoLog(shader) ?? ""}`);
  }
  return shader;
}

/** A linked program of VERTEX and `fragment`. Throws when a shader does not build. */
export function buildProgram(gl: GL, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("paint preview: no GL objects");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`paint preview program: ${gl.getProgramInfoLog(program) ?? ""}`);
  }
  return program;
}

/** The unit quad VERTEX draws. */
export function quadBuffer(gl: GL): WebGLBuffer {
  const buffer = gl.createBuffer();
  if (!buffer) throw new Error("paint preview: no GL objects");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  return buffer;
}

/** GL state for drawing chunk quads over the map with `program`. */
export function beginChunks(gl: GL, program: WebGLProgram, buffer: WebGLBuffer, position: number): void {
  gl.useProgram(program);
  // MapLibre draws with vertex array objects: leave the last one alone.
  if ("bindVertexArray" in gl) gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  // Premultiplied colours, like every MapLibre layer.
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
}

/** Bind a chunk's texture on the active unit; make it, and upload its bytes, when needed. */
export function bindChunk(gl: GL, chunk: PreviewChunk): void {
  if (!chunk.texture) {
    chunk.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, chunk.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    chunk.dirty = true;
  } else {
    gl.bindTexture(gl.TEXTURE_2D, chunk.texture);
  }
  if (chunk.dirty) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE_ALPHA, CHUNK, CHUNK, 0, gl.LUMINANCE_ALPHA, gl.UNSIGNED_BYTE, chunk.data);
    chunk.dirty = false;
  }
}

/** The view in world pixels, one pixel wider on every side. Not wrapped: a view across the date line runs past the world's edge. */
export function viewBounds(map: maplibregl.Map): PixelBounds {
  const bounds = map.getBounds();
  const west = ((bounds.getWest() + 180) / 360) * WORLD_PIXELS;
  const east = ((bounds.getEast() + 180) / 360) * WORLD_PIXELS;
  return {
    minX: Math.floor(west) - 1,
    maxX: Math.ceil(east) + 1,
    minY: Math.floor(lngLatToGlobalPixel(0, bounds.getNorth()).globalY) - 1,
    maxY: Math.ceil(lngLatToGlobalPixel(0, bounds.getSouth()).globalY) + 1,
  };
}

/**
 * The canvas in CSS pixels, device pixels a CSS pixel, and the shift that
 * puts chunk pixels on screen pixels while the map is still (alignShift).
 */
export function viewGeometry(map: maplibregl.Map, gl: GL): { ratio: number; shiftX: number; shiftY: number } {
  const canvas = map.getCanvas();
  const cssWidth = canvas.clientWidth || canvas.width;
  const cssHeight = canvas.clientHeight || canvas.height;
  const ratio = cssWidth > 0 ? gl.drawingBufferWidth / cssWidth : 1;
  // Like the pixel tiles: on screen pixels while the map is still.
  const still = !map.isMoving() && map.getBearing() === 0 && map.getPitch() === 0;
  const [shiftX, shiftY] = still ? alignShift(map.getCenter(), map.getZoom(), cssWidth, cssHeight) : [0, 0];
  return { ratio, shiftX, shiftY };
}

/** The palette as RGBA bytes, one texel a colour id. */
export function paletteBytes(): Uint8Array {
  const bytes = new Uint8Array(PALETTE_SIZE * 4);
  for (let i = 0; i < PALETTE.length && i < PALETTE_SIZE; i++) {
    const rgba = PALETTE[i]?.rgba;
    if (!rgba) continue;
    bytes[i * 4] = rgba[0];
    bytes[i * 4 + 1] = rgba[1];
    bytes[i * 4 + 2] = rgba[2];
    bytes[i * 4 + 3] = 255;
  }
  return bytes;
}

export class PaintPreviewLayer implements maplibregl.CustomLayerInterface {
  readonly id: string;
  readonly type = "custom" as const;
  readonly renderingMode = "2d" as const;
  readonly chunks = new PaintPreviewChunks();

  private readonly queue: () => QueuedPixel[];
  private map: maplibregl.Map | null = null;
  private gpu: Program | null = null;
  /** The palette the palette texture holds. */
  private paletteSig = "";
  /** A shader that does not build is reported once, not every frame. */
  private broken = false;

  constructor(id: string, queue: () => QueuedPixel[]) {
    this.id = id;
    this.queue = queue;
  }

  onAdd(map: maplibregl.Map): void {
    this.map = map;
  }

  /** Also runs on a style swap: the same layer object is added again after it. */
  onRemove(_map: maplibregl.Map, gl: GL): void {
    if (this.gpu) {
      gl.deleteProgram(this.gpu.program);
      gl.deleteBuffer(this.gpu.buffer);
      gl.deleteTexture(this.gpu.palette);
      this.gpu = null;
    }
    for (const chunk of this.chunks.chunks.values()) {
      if (chunk.texture) gl.deleteTexture(chunk.texture);
    }
    for (const texture of this.chunks.takeDropped()) gl.deleteTexture(texture);
    this.chunks.forgetTextures();
    this.paletteSig = "";
    this.map = null;
  }

  render(gl: GL, args: maplibregl.CustomRenderMethodInput): void {
    const map = this.map;
    if (!map || this.broken) return;
    // The queue is read here, in the frame that draws it.
    this.chunks.sync(this.queue());
    for (const texture of this.chunks.takeDropped()) gl.deleteTexture(texture);
    if (this.chunks.chunks.size === 0) return;

    const visible = this.chunks.visible(viewBounds(map));
    if (visible.length === 0) return;

    const gpu = this.program(gl);
    if (!gpu) return;

    beginChunks(gl, gpu.program, gpu.buffer, gpu.position);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.palette);
    let sig = "";
    for (const color of PALETTE) sig += color.hex;
    if (sig !== this.paletteSig) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, PALETTE_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, paletteBytes());
      this.paletteSig = sig;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(gpu.index, 0);
    gl.uniform1i(gpu.paletteUnit, 1);
    gl.uniform1f(gpu.dim, placedDimmed ? 1 : 0);

    const { ratio, shiftX, shiftY } = viewGeometry(map, gl);
    const main = args.defaultProjectionData.mainMatrix;

    let scaleSet = false;
    for (const { chunk, x, y } of visible) {
      const matrix = chunkMatrix(main, x, y, shiftX, shiftY);
      if (!scaleSet) {
        // Clip units a game pixel → device pixels (the map has no pitch: w is constant).
        const device = Math.abs(matrix[0]! / (matrix[15] || 1)) * (gl.drawingBufferWidth / 2);
        gl.uniform1f(gpu.scale, device);
        const size = device / ratio;
        gl.uniform1f(gpu.line, ratio * borderWidth(size));
        gl.uniform1f(gpu.border, borderStrength(size));
        scaleSet = true;
      }
      bindChunk(gl, chunk);
      gl.uniformMatrix4fv(gpu.matrix, false, matrix);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  private program(gl: GL): Program | null {
    if (this.gpu) return this.gpu;
    try {
      const program = buildProgram(gl, FRAGMENT);
      const buffer = quadBuffer(gl);
      const palette = gl.createTexture();
      if (!palette) throw new Error("paint preview: no GL objects");
      gl.bindTexture(gl.TEXTURE_2D, palette);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.gpu = {
        program,
        buffer,
        palette,
        position: gl.getAttribLocation(program, "a_pos"),
        matrix: gl.getUniformLocation(program, "u_matrix"),
        index: gl.getUniformLocation(program, "u_index"),
        paletteUnit: gl.getUniformLocation(program, "u_palette"),
        scale: gl.getUniformLocation(program, "u_scale"),
        line: gl.getUniformLocation(program, "u_line"),
        border: gl.getUniformLocation(program, "u_border"),
        dim: gl.getUniformLocation(program, "u_dim"),
      };
      this.paletteSig = "";
      return this.gpu;
    } catch (error) {
      this.broken = true;
      console.error(error);
      return null;
    }
  }
}
