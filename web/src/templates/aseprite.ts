/**
 * Aseprite files (.ase / .aseprite) as template images. Follows
 * docs/ase-file-specs.md from the Aseprite repository; same reader the
 * template tool always had. Only the first frame is read (it carries the
 * layer list, the palette, the tilesets and the cels drawn). Layers are
 * composited the way Aseprite renders them: visible layers only, cel × layer
 * opacity, blend modes, groups composited separately when the header says so,
 * cel z-index order.
 *
 * Files are shared between players, so every size in them is checked before
 * anything is allocated.
 */

/** Blend mode index (layer chunk) → canvas operation. Subtract and Divide have no canvas equivalent. */
const BLEND: GlobalCompositeOperation[] = [
  "source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light",
  "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "lighter", "source-over", "source-over",
];
export const ASE_MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_LAYERS = 4096;
const MAX_TILES = 1_048_576;
const MAX_INFLATE_BYTES = 256 * 1024 * 1024;

export const isAsepriteName = (name: string) => /\.(ase|aseprite)$/i.test(name);

export class AsepriteError extends Error {
  readonly tooLarge: boolean;
  constructor(message: string, tooLarge = false) {
    super(message);
    this.tooLarge = tooLarge;
  }
}

/** Inflate zlib data into at most `expected` bytes: reading stops once the output is full. */
async function inflate(bytes: Uint8Array, expected: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") throw new AsepriteError("no decompression in this browser");
  if (!(expected > 0) || expected > MAX_INFLATE_BYTES) throw new AsepriteError("compressed data too large", true);
  const out = new Uint8Array(expected);
  let filled = 0;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("deflate") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  try {
    while (filled < expected) {
      const { done, value } = await reader.read();
      if (done) break;
      const count = Math.min(value.length, expected - filled);
      out.set(value.subarray(0, count), filled);
      filled += count;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return filled === expected ? out : out.subarray(0, filled);
}

interface Cel {
  layerIndex: number;
  x: number;
  y: number;
  opacity: number;
  type: number;
  zIndex: number;
  w: number;
  h: number;
  data: Uint8Array;
  bitsPerTile: number;
  idMask: number;
  xMask: number;
  yMask: number;
  dMask: number;
}

interface Layer {
  index: number;
  type: number;
  childLevel: number;
  blend: number;
  opacity: number;
  tilesetIndex: number;
  visible: boolean;
  background: boolean;
  reference: boolean;
  shown: boolean;
  children: Layer[];
  cels: Cel[];
}

interface Tileset {
  id: number;
  flags: number;
  count: number;
  tw: number;
  th: number;
  data: Uint8Array | null;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function newCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new AsepriteError("no canvas");
  return { canvas, ctx };
}

/**
 * The first frame of an Aseprite file, flattened, as a canvas the size of the
 * sprite. `maxSide` and `maxPixels` bound the sprite. The caller releases the
 * canvas (width = 0).
 */
export async function asepriteToCanvas(buffer: ArrayBuffer, maxSide: number, maxPixels: number): Promise<HTMLCanvasElement> {
  const dv = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const u8 = (p: number) => dv.getUint8(p);
  const u16 = (p: number) => dv.getUint16(p, true);
  const i16 = (p: number) => dv.getInt16(p, true);
  const u32 = (p: number) => dv.getUint32(p, true);
  if (buffer.byteLength < 128 || u16(4) !== 0xa5e0) throw new AsepriteError("not an Aseprite file");
  const frames = u16(6);
  const width = u16(8);
  const height = u16(10);
  const depth = u16(12);
  const flags = u32(14);
  const transparentIndex = u8(28);
  if (depth !== 32 && depth !== 16 && depth !== 8) throw new AsepriteError("unsupported colour depth");
  if (!width || !height || !frames) throw new AsepriteError("empty sprite");
  if (width > maxSide || height > maxSide || width * height > maxPixels) throw new AsepriteError("sprite too large", true);

  const layerOpacityValid = !!(flags & 1);
  const groupBlendValid = !!(flags & 2);
  // Indexed pixels are one byte: 256 entries are all a sprite can use.
  const palette = new Uint8Array(256 * 4).fill(255);
  const setColor = (i: number, r: number, g: number, b: number, a: number) => {
    if (i < 256) palette.set([r, g, b, a], i * 4);
  };
  let hasNewPalette = false;
  const layers: Layer[] = [];
  const cels: Cel[] = [];
  const tilesets = new Map<number, Tileset>();
  const maxCelPixels = Math.min(64_000_000, Math.max(4 * width * height, 4_194_304));

  let off = 128;
  if (off + 16 > buffer.byteLength) throw new AsepriteError("truncated file");
  const frameBytes = u32(off);
  if (u16(off + 4) !== 0xf1fa) throw new AsepriteError("corrupt frame header");
  const chunkCount = u32(off + 12) || u16(off + 6);
  const frameEnd = Math.min(buffer.byteLength, off + frameBytes);
  off += 16;
  for (let c = 0; c < chunkCount && off + 6 <= frameEnd; c++) {
    const size = u32(off);
    const type = u16(off + 4);
    if (size < 6 || off + size > frameEnd) throw new AsepriteError("corrupt chunk");
    const p = off + 6;
    const end = off + size;
    if ((type === 0x0004 || type === 0x0011) && !hasNewPalette) {
      const scale = type === 0x0011 ? 4 : 1; // 0x0011 stores 0–63
      let q = p + 2;
      let index = 0;
      for (let packets = u16(p); packets > 0 && q + 2 <= end; packets--) {
        index += u8(q);
        const count = u8(q + 1) || 256;
        q += 2;
        for (let i = 0; i < count && q + 3 <= end; i++, index++, q += 3) setColor(index, u8(q) * scale, u8(q + 1) * scale, u8(q + 2) * scale, 255);
      }
    } else if (type === 0x2019) {
      hasNewPalette = true;
      const from = u32(p + 4);
      const to = u32(p + 8);
      let q = p + 20;
      for (let i = from; i <= to && q + 6 <= end; i++) {
        const entryFlags = u16(q);
        setColor(i, u8(q + 2), u8(q + 3), u8(q + 4), u8(q + 5));
        q += 6;
        if (entryFlags & 1) q += 2 + u16(q); // colour name: not needed
      }
    } else if (type === 0x2004) {
      if (layers.length >= MAX_LAYERS) throw new AsepriteError("too many layers", true);
      const lflags = u16(p);
      const ltype = u16(p + 2);
      const afterName = p + 18 + u16(p + 16);
      layers.push({
        index: layers.length,
        type: ltype,
        childLevel: u16(p + 4),
        blend: u16(p + 10),
        opacity: u8(p + 12),
        tilesetIndex: ltype === 2 && afterName + 4 <= end ? u32(afterName) : -1,
        visible: !!(lflags & 1),
        background: !!(lflags & 8),
        reference: !!(lflags & 64),
        shown: false,
        children: [],
        cels: [],
      });
    } else if (type === 0x2005) {
      const cel: Cel = {
        layerIndex: u16(p), x: i16(p + 2), y: i16(p + 4), opacity: u8(p + 6), type: u16(p + 7), zIndex: i16(p + 9),
        w: 0, h: 0, data: bytes.subarray(0, 0), bitsPerTile: 32, idMask: 0, xMask: 0, yMask: 0, dMask: 0,
      };
      const q = p + 16;
      if (cel.type === 0 || cel.type === 2) {
        cel.w = u16(q);
        cel.h = u16(q + 2);
        cel.data = bytes.subarray(q + 4, end);
      } else if (cel.type === 3) {
        cel.w = u16(q);
        cel.h = u16(q + 2);
        cel.bitsPerTile = u16(q + 4) || 32;
        cel.idMask = u32(q + 6);
        cel.xMask = u32(q + 10);
        cel.yMask = u32(q + 14);
        cel.dMask = u32(q + 18);
        cel.data = bytes.subarray(q + 32, end);
        if (![8, 16, 32].includes(cel.bitsPerTile)) throw new AsepriteError("unsupported tilemap");
      }
      // Linked cels (type 1) cannot point anywhere from the first frame.
      if (cel.type !== 1 && cel.w && cel.h) {
        if (cel.type !== 3 && cel.w * cel.h > maxCelPixels) throw new AsepriteError("cel too large", true);
        cels.push(cel);
      }
    } else if (type === 0x2023) {
      const ts: Tileset = { id: u32(p), flags: u32(p + 4), count: u32(p + 8), tw: u16(p + 12), th: u16(p + 14), data: null };
      let q = p + 32;
      q += 2 + u16(q); // tileset name: not needed
      if (ts.flags & 1) q += 8; // external file: nothing to load
      if (ts.flags & 2) {
        const length = u32(q);
        ts.data = bytes.subarray(q + 4, Math.min(end, q + 4 + length));
      }
      tilesets.set(ts.id, ts);
    }
    off = end;
  }
  if (!layers.length) throw new AsepriteError("no layers");

  // Layer tree from the child levels; cels by layer index.
  const roots: Layer[] = [];
  const stack: Layer[] = [];
  for (const layer of layers) {
    stack.length = Math.min(stack.length, layer.childLevel);
    const parent = stack[layer.childLevel - 1];
    (parent ? parent.children : roots).push(layer);
    stack[layer.childLevel] = layer;
  }
  for (const cel of cels) layers[cel.layerIndex]?.cels.push(cel);
  const markShown = (list: Layer[], shown: boolean) => {
    for (const layer of list) {
      layer.shown = shown && layer.visible && !layer.reference;
      markShown(layer.children, layer.shown);
    }
  };
  markShown(roots, true);

  const bytesPerPixel = depth / 8;
  // The length check comes before the allocation.
  const toRgba = (raw: Uint8Array, w: number, h: number, isBackground: boolean) => {
    if (raw.length < w * h * bytesPerPixel) throw new AsepriteError("truncated image data");
    const out = new Uint8ClampedArray(w * h * 4);
    if (depth === 32) out.set(raw.subarray(0, out.length));
    else if (depth === 16) {
      for (let i = 0, j = 0; j < out.length; i += 2, j += 4) {
        out[j] = out[j + 1] = out[j + 2] = raw[i]!;
        out[j + 3] = raw[i + 1]!;
      }
    } else {
      for (let i = 0, j = 0; j < out.length; i++, j += 4) {
        const index = raw[i]!;
        if (index === transparentIndex && !isBackground) continue;
        out[j] = palette[index * 4]!;
        out[j + 1] = palette[index * 4 + 1]!;
        out[j + 2] = palette[index * 4 + 2]!;
        out[j + 3] = palette[index * 4 + 3]!;
      }
    }
    return out;
  };
  const rgbaCanvas = (rgba: Uint8ClampedArray, w: number, h: number) => {
    const { canvas, ctx } = newCanvas(w, h);
    const image = ctx.createImageData(w, h);
    image.data.set(rgba);
    ctx.putImageData(image, 0, 0);
    return canvas;
  };
  const celPixels = async (cel: Cel, isBackground: boolean) =>
    toRgba(cel.type === 2 ? await inflate(cel.data, cel.w * cel.h * bytesPerPixel) : cel.data, cel.w, cel.h, isBackground);

  const tilesetCanvases = new Map<number, HTMLCanvasElement | null>();
  const tilesetImage = async (ts: Tileset) => {
    if (!tilesetCanvases.has(ts.id)) {
      const usable = ts.data && ts.count > 0 && ts.tw > 0 && ts.th > 0;
      if (usable && ts.tw * ts.th * ts.count > maxPixels) throw new AsepriteError("tileset too large", true);
      tilesetCanvases.set(
        ts.id,
        usable ? rgbaCanvas(toRgba(await inflate(ts.data!, ts.tw * ts.th * ts.count * bytesPerPixel), ts.tw, ts.th * ts.count, false), ts.tw, ts.th * ts.count) : null,
      );
    }
    return tilesetCanvases.get(ts.id) ?? null;
  };
  const tilemapCanvas = async (cel: Cel, layer: Layer) => {
    const ts = tilesets.get(layer.tilesetIndex);
    const tw = ts?.tw || 1;
    const th = ts?.th || 1;
    if (cel.w * tw * cel.h * th > maxCelPixels) throw new AsepriteError("tilemap too large", true);
    const sheet = ts ? await tilesetImage(ts) : null;
    const { canvas, ctx } = newCanvas(Math.max(1, cel.w * tw), Math.max(1, cel.h * th));
    if (!sheet || !ts) return canvas;
    const stride = cel.bitsPerTile / 8;
    const raw = await inflate(cel.data, cel.w * cel.h * stride);
    const tiles = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const empty = ts.flags & 4 ? 0 : 0xffffffff;
    // Only the tiles that touch the sprite are drawn.
    const tx0 = clamp(Math.floor(-cel.x / tw), 0, cel.w);
    const tx1 = clamp(Math.ceil((width - cel.x) / tw), 0, cel.w);
    const ty0 = clamp(Math.floor(-cel.y / th), 0, cel.h);
    const ty1 = clamp(Math.ceil((height - cel.y) / th), 0, cel.h);
    if ((tx1 - tx0) * (ty1 - ty0) > MAX_TILES) throw new AsepriteError("too many tiles", true);
    for (let ty = ty0; ty < ty1; ty++) {
      for (let tx = tx0; tx < tx1; tx++) {
        const at = (ty * cel.w + tx) * stride;
        if (at + stride > raw.length) return canvas;
        const value = stride === 1 ? tiles.getUint8(at) : stride === 2 ? tiles.getUint16(at, true) : tiles.getUint32(at, true);
        if (value === empty) continue;
        const id = (value & cel.idMask) >>> 0;
        if (id >= ts.count) continue;
        ctx.save();
        ctx.translate(tx * ts.tw + ts.tw / 2, ty * ts.th + ts.th / 2);
        if (value & cel.dMask) ctx.transform(0, 1, 1, 0, 0, 0);
        ctx.scale(value & cel.xMask ? -1 : 1, value & cel.yMask ? -1 : 1);
        ctx.drawImage(sheet, 0, id * ts.th, ts.tw, ts.th, -ts.tw / 2, -ts.th / 2, ts.tw, ts.th);
        ctx.restore();
      }
    }
    return canvas;
  };
  const drawCel = async (ctx: CanvasRenderingContext2D, layer: Layer, cel: Cel, alpha: number, blend: GlobalCompositeOperation) => {
    const bitmap = cel.type === 3 ? await tilemapCanvas(cel, layer) : rgbaCanvas(await celPixels(cel, layer.background), cel.w, cel.h);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = blend;
    ctx.drawImage(bitmap, cel.x, cel.y);
    ctx.restore();
    bitmap.width = 0;
  };
  const layerAlpha = (layer: Layer) => (layerOpacityValid ? layer.opacity / 255 : 1);
  const blendOf = (mode: number) => BLEND[mode] ?? "source-over";
  // Siblings in file order are back to front; cel z-index re-orders them.
  const renderList = async (list: Layer[], ctx: CanvasRenderingContext2D) => {
    const items: { layer: Layer; cel?: Cel; order: number; z: number }[] = [];
    for (const layer of list) {
      if (!layer.shown) continue;
      if (layer.type === 1) items.push({ layer, order: layer.index, z: 0 });
      else for (const cel of layer.cels) items.push({ layer, cel, order: layer.index + cel.zIndex, z: cel.zIndex });
    }
    items.sort((a, b) => a.order - b.order || a.z - b.z);
    for (const item of items) {
      if (item.cel) {
        await drawCel(ctx, item.layer, item.cel, (item.cel.opacity / 255) * layerAlpha(item.layer), blendOf(item.layer.blend));
        continue;
      }
      if (!groupBlendValid) {
        await renderList(item.layer.children, ctx);
        continue;
      }
      const group = newCanvas(width, height);
      await renderList(item.layer.children, group.ctx);
      ctx.save();
      ctx.globalAlpha = layerAlpha(item.layer);
      ctx.globalCompositeOperation = blendOf(item.layer.blend);
      ctx.drawImage(group.canvas, 0, 0);
      ctx.restore();
      group.canvas.width = 0;
    }
  };

  const flat = newCanvas(width, height);
  try {
    await renderList(roots, flat.ctx);
  } catch (error) {
    flat.canvas.width = 0;
    throw error;
  } finally {
    for (const canvas of tilesetCanvases.values()) if (canvas) canvas.width = 0;
  }
  return flat.canvas;
}
