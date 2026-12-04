/**
 * Behaviour tests for the template overlay's pure helpers (audit T-34).
 *
 * public/template-overlay.js is loaded as text with its test flag set
 * (window.__OPENPLACE_TEMPLATE_TEST__): the script then exposes its helpers
 * on window.__OPENPLACE_TEMPLATE_TEST_API__ and installs nothing. The file is
 * a byte copy of the sibling repo (see scripts/sync-template-overlay.mjs).
 *
 * Covered: coordinates, palette matching, share codes (X-27), backup and
 * saved-template normalisation (X-16), the Aseprite decoder limits (OV-1 …
 * OV-5), Easy Paint filtering, missing-pixel stepping, and XSS regressions
 * for names from backups, share codes and Aseprite layers (X-16, OV-6),
 * rendered through the overlay's own card and the app's icon adoption.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { PALETTE as APP_PALETTE } from "@/game/palette";

const SOURCE = readFileSync(resolve(__dirname, "../../../public/template-overlay.js"), "utf8");
const RED_2X2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwyBEIAAAP//AAABJ8gAAAAASUVORK5CYII=";

type Rgb = [number, number, number];
interface PaletteEntry { name: string; index: number; rgb: Rgb }
interface TilePixel { tx: number; ty: number; px: number; py: number }
interface SharePayload {
  v: number; n: string; d: string; r: string | null; w: number | null; h: number | null;
  o: number; a: boolean; x: number[]; p: [number, number] | null;
}
interface TemplateRecord {
  id: number; name: string; dataUrl: string | null; naturalW: number; naturalH: number;
  gx: number; gy: number; w: number; h: number; opacity: number; visible: boolean; locked: boolean;
  aspectLock: boolean; collapsed: boolean; archived: boolean; disabled: number[];
  [key: string]: unknown;
}
interface AseLayer { name: string; cels: AseCel[] }
interface AseCel { w: number; h: number }
interface AseDecoded {
  width: number; height: number; frames: number; depth: number; palette: Uint8Array; layers: AseLayer[];
  celPixels(cel: AseCel, isBackground?: boolean): Promise<Uint8ClampedArray>;
}
interface Analysis { target: Int16Array; correct: Uint8Array; gx: number; gy: number; w: number; h: number }
interface OverlayTestApi {
  version: string; embedded: boolean; TILE_SIZE: number; TILE_COUNT: number; WORLD_PIXELS: number;
  MAX_WORK_DIM: number; MAX_WORK_PIXELS: number; PALETTE: PaletteEntry[];
  gpToTilePixel(gx: number, gy: number): TilePixel;
  parseCoords(text: string): { gx: number; gy: number } | null;
  coordString(tx: number, ty: number, px: number, py: number): string;
  lngToGpx(lng: number): number; latToGpy(lat: number): number; gpxToLng(gx: number): number; gpyToLat(gy: number): number;
  wrapHorizontal(x: number): number; unwrapHorizontalNear(x: number, reference: number): number;
  safeWorkingSize(w: number, h: number): { w: number; h: number; scaled: boolean };
  closestInSet(r: number, g: number, b: number, set: PaletteEntry[]): PaletteEntry | null;
  cleanText(value: unknown, fallback?: string, max?: number): string;
  normalizeTemplateList(list: unknown, requireImage?: boolean): TemplateRecord[];
  sanitizeSettings(value: unknown): Record<string, unknown>;
  sanitizePresets(value: unknown): { name: string; colors: number[] }[];
  encodeSharePayload(payload: Record<string, unknown>): Promise<string>;
  readShareCode(code: string): Promise<SharePayload>;
  shareCodeFromText(value: unknown): string;
  decodeAseprite(buffer: ArrayBuffer): Promise<AseDecoded>;
  stepMissingForColor(t: { _analysis: Analysis }, color: number, dir: number): { gx: number; gy: number; at: number; count: number } | null;
  filterPaintBody(tx: number, ty: number, body: { colors: number[]; coords: number[] }): { colors: number[]; coords: number[] } | null;
  setTemplates(list: unknown[]): void;
  renderCards(list: unknown[]): HTMLElement;
}

type TestWindow = Window & {
  __OPENPLACE_TEMPLATE_TEST__?: boolean;
  __OPENPLACE_TEMPLATE_TEST_API__?: OverlayTestApi;
  __openplaceEmbeddedTemplates?: boolean;
  __rtplRunning?: boolean;
  __rtplPaintHook?: boolean;
  __xss?: number;
};
const win = window as TestWindow;

/** Evaluate the overlay with the test flag; returns its helper API. */
function loadOverlay(embedded: boolean): OverlayTestApi {
  win.__OPENPLACE_TEMPLATE_TEST__ = true;
  if (embedded) win.__openplaceEmbeddedTemplates = true;
  else delete win.__openplaceEmbeddedTemplates;
  delete win.__OPENPLACE_TEMPLATE_TEST_API__;
  new Function(SOURCE)();
  const api = win.__OPENPLACE_TEMPLATE_TEST_API__;
  delete win.__OPENPLACE_TEMPLATE_TEST__;
  delete win.__openplaceEmbeddedTemplates;
  if (!api) throw new Error("the overlay did not expose its test API");
  return api;
}

let overlay: OverlayTestApi;
let embeddedOverlay: OverlayTestApi;
beforeAll(() => {
  overlay = loadOverlay(false);
  embeddedOverlay = loadOverlay(true);
});

afterEach(() => {
  delete win.__xss;
});

/* ----------------------------- Aseprite builder ----------------------------- */

const le16 = (v: number) => [v & 255, (v >> 8) & 255];
const le32 = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
const aseString = (text: string) => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...le16(bytes.length), ...bytes];
};
const chunk = (type: number, body: number[]) => [...le32(body.length + 6), ...le16(type), ...body];

function aseFile(
  sprite: { width: number; height: number; depth?: number; transparent?: number },
  chunks: number[][],
): ArrayBuffer {
  const body: number[] = [];
  for (const c of chunks) for (const b of c) body.push(b);
  const frame = [...le32(16 + body.length), ...le16(0xf1fa), ...le16(Math.min(chunks.length, 0xffff)), ...le16(100), 0, 0, ...le32(chunks.length)];
  const out = new Uint8Array(128 + frame.length + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  dv.setUint16(4, 0xa5e0, true);
  dv.setUint16(6, 1, true);
  dv.setUint16(8, sprite.width, true);
  dv.setUint16(10, sprite.height, true);
  dv.setUint16(12, sprite.depth ?? 32, true);
  dv.setUint32(14, 1, true); // layer opacity valid
  out[28] = sprite.transparent ?? 0;
  out.set(frame, 128);
  out.set(body, 128 + frame.length);
  return out.buffer;
}
const layerChunk = (name: string) => chunk(0x2004, [...le16(1), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le16(0), 255, 0, 0, 0, ...aseString(name)]);
function celChunk(layer: number, w: number, h: number, data: ArrayLike<number>, compressed = false) {
  const payload = compressed ? [...deflateSync(Uint8Array.from(data))] : Array.from(data);
  return chunk(0x2005, [...le16(layer), ...le16(0), ...le16(0), 255, ...le16(compressed ? 2 : 0), ...le16(0), 0, 0, 0, 0, 0, ...le16(w), ...le16(h), ...payload]);
}
/** Cel chunk with already-compressed data (for the bounded-inflate test). */
const rawCelChunk = (w: number, h: number, zlib: Uint8Array) =>
  chunk(0x2005, [...le16(0), ...le16(0), ...le16(0), 255, ...le16(2), ...le16(0), 0, 0, 0, 0, 0, ...le16(w), ...le16(h), ...zlib]);
function paletteChunk(declaredSize: number, from: number, to: number, colors: Rgb[]) {
  const entries = colors.flatMap(([r, g, b]) => [...le16(0), r, g, b, 255]);
  return chunk(0x2019, [...le32(declaredSize), ...le32(from), ...le32(to), 0, 0, 0, 0, 0, 0, 0, 0, ...entries]);
}

/* ---------------------------------- tests ---------------------------------- */

describe("test hook", () => {
  it("exposes the helpers without installing anything", () => {
    expect(overlay.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(win.__rtplRunning).toBeUndefined();
    expect(win.__rtplPaintHook).toBeUndefined();
    expect(document.querySelector(".rtpl-panel, .rtpl-fab, style")).toBeNull();
    expect(overlay.embedded).toBe(false);
    expect(embeddedOverlay.embedded).toBe(true);
  });
});

describe("coordinates", () => {
  it("converts between map coordinates and world pixels both ways", () => {
    for (const [lng, lat] of [[2.3516, 48.8494], [-179.9, -80], [0, 0], [139.7, 35.6]]) {
      expect(overlay.gpxToLng(overlay.lngToGpx(lng))).toBeCloseTo(lng, 9);
      expect(overlay.gpyToLat(overlay.latToGpy(lat))).toBeCloseTo(lat, 9);
    }
    expect(overlay.lngToGpx(-180)).toBe(0);
    expect(overlay.lngToGpx(180)).toBe(overlay.WORLD_PIXELS);
  });

  it("wraps x across the antimeridian", () => {
    expect(overlay.wrapHorizontal(-1)).toBe(overlay.WORLD_PIXELS - 1);
    expect(overlay.wrapHorizontal(overlay.WORLD_PIXELS + 5)).toBe(5);
    expect(overlay.unwrapHorizontalNear(3, overlay.WORLD_PIXELS - 10)).toBe(overlay.WORLD_PIXELS + 3);
  });

  it("numbers in-tile pixels from 1 in the userscript and from 0 in the app (B-75)", () => {
    expect(overlay.gpToTilePixel(1_234_567, 890)).toEqual({ tx: 1234, ty: 0, px: 568, py: 891 });
    expect(embeddedOverlay.gpToTilePixel(1_234_567, 890)).toEqual({ tx: 1234, ty: 0, px: 567, py: 890 });
    expect(embeddedOverlay.gpToTilePixel(999, 1000)).toEqual({ tx: 0, ty: 1, px: 999, py: 0 });
  });

  it("reads the app's 0-based '[tX, tY] · X, Y' copy format in both modes and the tile form in the mode's base", () => {
    for (const api of [overlay, embeddedOverlay]) {
      expect(api.parseCoords("[1, 2] · 3, 4")).toEqual({ gx: 1003, gy: 2004 });
      expect(api.parseCoords("9999 9999")).toEqual({ gx: 2_047_000, gy: 2_047_000 });
      expect(api.parseCoords("no digits")).toBeNull();
    }
    expect(overlay.parseCoords("tX: 1 tY: 2 X: 3 Y: 4")).toEqual({ gx: 1002, gy: 2003 });
    expect(embeddedOverlay.parseCoords("tX: 1 tY: 2 X: 3 Y: 4")).toEqual({ gx: 1003, gy: 2004 });
    expect(embeddedOverlay.parseCoords("tX: 1 tY: 2 X: 0 Y: 999")).toEqual({ gx: 1000, gy: 2999 });
    expect(embeddedOverlay.parseCoords("tX: 1 tY: 2 X: 1000 Y: 5")).toEqual({ gx: 1999, gy: 2005 });
  });

  it("copies coordinates in a form that reads back to the same pixel", () => {
    for (const api of [overlay, embeddedOverlay]) {
      const { tx, ty, px, py } = api.gpToTilePixel(415_050, 811_434);
      expect(api.parseCoords(api.coordString(tx, ty, px, py))).toEqual({ gx: 415_050, gy: 811_434 });
    }
  });

  it("caps the working size at the script's image limits and treats bad sizes as 1", () => {
    expect(overlay.safeWorkingSize(100, 50)).toEqual({ w: 100, h: 50, scaled: false });
    expect(overlay.safeWorkingSize(20_000, 100)).toMatchObject({ w: overlay.MAX_WORK_DIM, scaled: true });
    const big = overlay.safeWorkingSize(5000, 5000);
    expect(big.scaled).toBe(true);
    expect(big.w * big.h).toBeLessThanOrEqual(overlay.MAX_WORK_PIXELS);
    expect(overlay.safeWorkingSize(0, 10)).toEqual({ w: 1, h: 10, scaled: false });
    expect(overlay.safeWorkingSize(-5, 10)).toEqual({ w: 1, h: 10, scaled: false });
    expect(overlay.safeWorkingSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ w: 1, h: 1, scaled: false });
  });
});

describe("palette matching", () => {
  it("uses the app's 63 paint colours with the same ids and RGB values", () => {
    const app = APP_PALETTE.filter((c) => c.index !== 0).map((c) => [c.index, c.rgba[0], c.rgba[1], c.rgba[2]]);
    const mine = overlay.PALETTE.map((c) => [c.index, ...c.rgb]);
    expect(mine.sort((a, b) => a[0] - b[0])).toEqual(app.sort((a, b) => a[0] - b[0]));
  });

  it("maps every palette colour to itself and near colours to the nearest entry", () => {
    for (const c of overlay.PALETTE) expect(overlay.closestInSet(...c.rgb, overlay.PALETTE)?.index).toBe(c.index);
    expect(overlay.closestInSet(250, 250, 252, overlay.PALETTE)?.name).toBe("White");
    expect(overlay.closestInSet(3, 2, 1, overlay.PALETTE)?.name).toBe("Black");
  });
});

describe("share codes (X-27)", () => {
  const payload = { v: 3, n: "Heart", d: RED_2X2, r: null, w: 2, h: 2, o: 0.5, a: true, x: [5], p: [1000, 2000] };

  it("round-trips a payload through encode and decode", async () => {
    const code = await overlay.encodeSharePayload(payload);
    expect(code).toMatch(/^OPTT1[GJ]\./);
    const back = await overlay.readShareCode(code);
    expect(back).toMatchObject({ v: 3, n: "Heart", d: RED_2X2, w: 2, h: 2, o: 0.5, a: true, x: [5], p: [1000, 2000] });
  });

  it("repairs sizes, position, opacity, colours and the name", async () => {
    const code = await overlay.encodeSharePayload({
      ...payload,
      n: `line1\nline2\u0000${"x".repeat(500)}`,
      w: -5, h: "NaN", o: 7, x: [5, "7", 999, 5], p: [Number.NaN, 3],
    });
    const back = await overlay.readShareCode(code);
    expect(back.w).toBeNull();
    expect(back.h).toBeNull();
    expect(back.p).toBeNull();
    expect(back.o).toBe(1);
    expect(back.x).toEqual([5]);
    expect([...back.n].some((ch) => ch.charCodeAt(0) < 32)).toBe(false);
    expect([...back.n].length).toBeLessThanOrEqual(120);
    expect(back.n.startsWith("line1 line2")).toBe(true);
  });

  it("refuses codes without a template image or with an unknown version", async () => {
    await expect(overlay.readShareCode(await overlay.encodeSharePayload({ ...payload, d: "javascript:alert(1)" }))).rejects.toThrow(/valid template image/);
    await expect(overlay.readShareCode(await overlay.encodeSharePayload({ ...payload, v: 9 }))).rejects.toThrow(/valid template image/);
    await expect(overlay.readShareCode("OPTT1J.bm90IGpzb24")).rejects.toThrow(/valid template image/);
    await expect(overlay.readShareCode("hello")).rejects.toThrow(/not a valid/);
  });

  it("reads the code out of a pasted template link, and cleans a typed code", () => {
    expect(overlay.shareCodeFromText("https://vibeplace.art/?lat=48.85660&lng=2.35220&zoom=13.00&template=UR0gEtSRVO")).toBe("UR0gEtSRVO");
    expect(overlay.shareCodeFromText(" https://vibeplace.art/?template=UR0gEtSRVO&lat=1 ")).toBe("UR0gEtSRVO");
    expect(overlay.shareCodeFromText("UR0g-EtSR VO")).toBe("UR0gEtSRVO");
    expect(overlay.shareCodeFromText(undefined)).toBe("");
  });

  it("stops decompressing above 64 MB", async () => {
    const bomb = gzipSync(Buffer.alloc(65 * 1024 * 1024, 0x20), { level: 1 });
    const code = `OPTT1G.${bomb.toString("base64url")}`;
    await expect(overlay.readShareCode(code)).rejects.toThrow(/too large/);
  }, 30_000); // 64 MB pass through the decompressor: slow on a loaded CI runner
});

describe("backups and saved templates (X-16)", () => {
  const good = {
    id: 3, name: "Castle", dataUrl: RED_2X2, naturalW: 2, naturalH: 2, gx: 10, gy: 20, w: 4, h: 4,
    opacity: 0.4, visible: false, locked: true, aspectLock: false, collapsed: true, archived: false, disabled: [5, 7],
  };

  it("keeps valid records unchanged", () => {
    const [t] = overlay.normalizeTemplateList([good]);
    expect(t).toMatchObject(good);
  });

  it("repairs every field and drops unknown ones", () => {
    const [t] = overlay.normalizeTemplateList([{
      ...good,
      name: "  a\u0007b  ",
      opacity: '1"><img src=x onerror="window.__xss=1">',
      visible: "yes", locked: 1, disabled: [5, "7", 999, 5],
      gx: -1, gy: 99_999_999, w: 20_000, h: 10,
      _analysis: { errorCanvas: "x" }, extra: { evil: true },
    }]);
    expect(t.name).toBe("a b");
    expect(t.opacity).toBe(0.7);
    expect(t.visible).toBe(true);
    expect(t.locked).toBe(false);
    expect(t.disabled).toEqual([5]);
    expect(t.gx).toBe(overlay.WORLD_PIXELS - 1);
    expect(t.w).toBe(overlay.MAX_WORK_DIM);
    expect(t.gy).toBe(overlay.WORLD_PIXELS - t.h);
    expect(t).not.toHaveProperty("_analysis");
    expect(t).not.toHaveProperty("extra");
  });

  it("drops records without an image or a size and gives duplicate ids new ones", () => {
    const list = overlay.normalizeTemplateList([
      good,
      { ...good, name: "" },
      { ...good, dataUrl: "https://example.com/a.png" },
      { ...good, id: undefined, w: -2, naturalW: undefined },
      null,
      "text",
    ]);
    expect(list).toHaveLength(2);
    expect(list.map((t) => t.id)).toEqual([3, 4]);
    expect(list[1].name).toBe("template 4");
  });

  it("keeps only known settings with the right types", () => {
    expect(overlay.sanitizeSettings({
      errorMode: true, gOutlineMode: "all", gPanStep: Number.POSITIVE_INFINITY, gTeleportCap: 5000,
      gColorSort: "evil", selectedPaintColor: "5", uiTheme: "light", panelPosition: { left: 1, top: "2" },
      lastSeenVersion: "1.12.0", injected: "<img>",
    })).toEqual({ errorMode: true, gOutlineMode: "all", gTeleportCap: 1000, uiTheme: "light", lastSeenVersion: "1.12.0" });
    expect(overlay.sanitizeSettings("x")).toEqual({});
    expect(overlay.sanitizePresets([{ name: " Mine ", colors: [1, 1, "2", 64, 5] }, { name: 3, colors: [] }, { name: "", colors: [1] }]))
      .toEqual([{ name: "Mine", colors: [1, 5] }]);
  });
});

describe("Aseprite decoder (OV-1 … OV-5)", () => {
  it("decodes an indexed sprite with a palette and a transparent index", async () => {
    const buffer = aseFile({ width: 2, height: 2, depth: 8, transparent: 0 }, [
      paletteChunk(4, 0, 3, [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255]]),
      layerChunk("Base"),
      celChunk(0, 2, 2, [0, 1, 2, 3]),
    ]);
    const ase = await overlay.decodeAseprite(buffer);
    expect(ase).toMatchObject({ width: 2, height: 2, depth: 8, frames: 1 });
    expect(ase.layers.map((l) => l.name)).toEqual(["Base"]);
    expect([...(await ase.celPixels(ase.layers[0].cels[0]))]).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  });

  it("decodes compressed RGBA and grayscale cels", async () => {
    const rgba = [1, 2, 3, 255, 4, 5, 6, 128];
    const rgbaAse = await overlay.decodeAseprite(aseFile({ width: 2, height: 1 }, [layerChunk("A"), celChunk(0, 2, 1, rgba, true)]));
    expect([...(await rgbaAse.celPixels(rgbaAse.layers[0].cels[0]))]).toEqual(rgba);
    const grayAse = await overlay.decodeAseprite(aseFile({ width: 2, height: 1, depth: 16 }, [layerChunk("G"), celChunk(0, 2, 1, [10, 255, 20, 0])]));
    expect([...(await grayAse.celPixels(grayAse.layers[0].cels[0]))]).toEqual([10, 10, 10, 255, 20, 20, 20, 0]);
  });

  it("keeps the palette at 256 entries whatever the file declares (OV-1)", async () => {
    const started = performance.now();
    const declared = await overlay.decodeAseprite(aseFile({ width: 1, height: 1, depth: 8 }, [
      paletteChunk(0x0400_0000, 0, 0x03ff_ffff, [[1, 2, 3], [4, 5, 6]]),
      layerChunk("L"),
    ]));
    expect(declared.palette.length).toBe(256 * 4);
    // 8,000 old-style packets that each skip 255 entries: this took 8 s before.
    const packets: number[] = [];
    for (let i = 0; i < 8000; i++) packets.push(255, 1, 9, 9, 9);
    const old = await overlay.decodeAseprite(aseFile({ width: 1, height: 1, depth: 8 }, [chunk(0x0004, [...le16(8000), ...packets]), layerChunk("L")]));
    expect(old.palette.length).toBe(256 * 4);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("inflates no more than the cel needs (OV-2)", async () => {
    const bomb = deflateSync(Buffer.alloc(16 * 1024 * 1024));
    const ase = await overlay.decodeAseprite(aseFile({ width: 2, height: 2 }, [layerChunk("L"), rawCelChunk(2, 2, bomb)]));
    const pixels = await ase.celPixels(ase.layers[0].cels[0]);
    expect(pixels.length).toBe(16);
  });

  it("checks cel sizes before allocating (OV-3)", async () => {
    await expect(overlay.decodeAseprite(aseFile({ width: 16, height: 16 }, [layerChunk("L"), celChunk(0, 65_535, 65_535, [1, 2, 3, 4])])))
      .rejects.toThrow(/too large/);
    const short = await overlay.decodeAseprite(aseFile({ width: 2, height: 2 }, [layerChunk("L"), celChunk(0, 2, 2, [1, 2, 3])]));
    await expect(short.celPixels(short.layers[0].cels[0])).rejects.toThrow(/truncated/);
  });

  it("refuses sprites above the script's image limit (OV-4)", async () => {
    await expect(overlay.decodeAseprite(aseFile({ width: 9000, height: 10 }, [layerChunk("L")]))).rejects.toMatchObject({ code: "too-large" });
    await expect(overlay.decodeAseprite(aseFile({ width: 5000, height: 5000 }, [layerChunk("L")]))).rejects.toMatchObject({ code: "too-large" });
  });

  it("caps layer names and the number of layers (OV-5)", async () => {
    const ase = await overlay.decodeAseprite(aseFile({ width: 1, height: 1 }, [layerChunk(`a\u0000b\n${"y".repeat(60_000)}`), celChunk(0, 1, 1, [1, 2, 3, 4])]));
    expect([...ase.layers[0].name].length).toBeLessThanOrEqual(120);
    expect(ase.layers[0].name.startsWith("a b y")).toBe(true);
    const many = Array.from({ length: 4097 }, (_, i) => layerChunk(`L${i}`));
    await expect(overlay.decodeAseprite(aseFile({ width: 1, height: 1 }, many))).rejects.toThrow(/more than 4096 layers/);
  });

  it("rejects files that are not Aseprite sprites", async () => {
    await expect(overlay.decodeAseprite(new ArrayBuffer(200))).rejects.toThrow(/bad magic/);
    await expect(overlay.decodeAseprite(aseFile({ width: 1, height: 1, depth: 24 }, [layerChunk("L")]))).rejects.toThrow(/color depth/);
  });
});

describe("Easy Paint filter and missing-pixel stepping", () => {
  // A 3×2 template at world pixel (1000, 2000): colour 5 everywhere except
  // the last pixel (transparent in the template); pixel 1 is already correct.
  const analysis = (): Analysis => ({
    target: Int16Array.from([5, 5, 5, 5, 5, -1]),
    correct: Uint8Array.from([0, 1, 0, 0, 0, 0]),
    gx: 1000, gy: 2000, w: 3, h: 2,
  });

  it("keeps only strokes that paint a missing template pixel with its colour", () => {
    overlay.setTemplates([{ visible: true, archived: false, _analysis: analysis() }]);
    const body = { colors: [5, 5, 7, 5, 9], coords: [0, 0, 1, 0, 2, 0, 2, 1, 50, 50] };
    // (0,0) kept; (1,0) already correct; (2,0) wrong colour; (2,1) transparent in the template; (50,50) outside.
    expect(overlay.filterPaintBody(1, 2, body)).toEqual({ colors: [5, 9], coords: [0, 0, 50, 50] });
    expect(overlay.filterPaintBody(1, 2, { colors: [5], coords: [0, 0] })).toBeNull();
    overlay.setTemplates([]);
  });

  it("steps through missing pixels in reading order with wrap-around", () => {
    const t = { _analysis: analysis() };
    const seen = [1, 1, 1, 1].map(() => overlay.stepMissingForColor(t, 5, 1));
    expect(seen.map((s) => s && [s.gx, s.gy, s.at, s.count])).toEqual([
      [1000, 2000, 1, 4], [1002, 2000, 2, 4], [1000, 2001, 3, 4], [1001, 2001, 4, 4],
    ]);
    expect(overlay.stepMissingForColor(t, 5, 1)).toMatchObject({ at: 1 });
    expect(overlay.stepMissingForColor(t, 5, -1)).toMatchObject({ at: 4 });
    expect(overlay.stepMissingForColor(t, 5, 0)).toMatchObject({ at: 1 });
    expect(overlay.stepMissingForColor(t, 7, 1)).toBeNull();
  });
});

describe("names stay text in the overlay card and the app's icon adoption (X-16, OV-6)", () => {
  const evil = '✓<img src=x onerror="window.__xss=1"> ⭐ "quoted" & <b>bold</b>';

  async function renderAndAdopt(templates: unknown[]): Promise<HTMLElement> {
    const host = overlay.renderCards(templates);
    document.body.appendChild(host);
    const tool = await import("@/components/map/template-tool");
    tool.startIconAdoption();
    await new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)));
    tool.stopIconAdoption();
    return host;
  }

  function expectNoMarkup(host: HTMLElement) {
    expect(host.querySelectorAll("img:not(.rtpl-thumb), b, [onerror]")).toHaveLength(0);
    expect(win.__xss).toBeUndefined();
  }

  it("renders a restored backup's name and opacity as values, not markup", async () => {
    const records = overlay.normalizeTemplateList([
      { id: 1, name: evil, dataUrl: RED_2X2, w: 2, h: 2, opacity: '1"><img src=x onerror="window.__xss=2">' },
      { id: 2, name: evil, dataUrl: RED_2X2, w: 2, h: 2, archived: true },
    ]);
    const host = await renderAndAdopt(records);
    expectNoMarkup(host);
    const nameInput = host.querySelector<HTMLInputElement>('[data-card="1"] input.rtpl-name')!;
    expect(nameInput.value).toBe(evil);
    expect(nameInput.getAttribute("value")).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[data-card="1"] .rtpl-opacity')!.value).toBe("0.7");
    expect(host.querySelector('[data-card="2"] .rtpl-name')!.textContent).toBe(evil.replace(/[✓⭐]/g, ""));
    host.remove();
  });

  it("keeps a share-code name as text", async () => {
    const code = await overlay.encodeSharePayload({ v: 3, n: evil, d: RED_2X2, w: 2, h: 2, p: [5, 5] });
    const shared = await overlay.readShareCode(code);
    const host = await renderAndAdopt(overlay.normalizeTemplateList([{ id: 1, name: shared.n, dataUrl: shared.d, w: 2, h: 2, archived: true }]));
    expectNoMarkup(host);
    expect(host.querySelector(".rtpl-name")!.textContent).toContain("<img src=x");
    host.remove();
  });

  it("keeps an Aseprite layer name as text", async () => {
    const ase = await overlay.decodeAseprite(aseFile({ width: 1, height: 1 }, [layerChunk(evil), celChunk(0, 1, 1, [1, 2, 3, 4])]));
    const name = `sprite – ${ase.layers[0].name}`;
    const host = await renderAndAdopt(overlay.normalizeTemplateList([
      { id: 1, name, dataUrl: RED_2X2, w: 1, h: 1 },
      { id: 2, name, dataUrl: RED_2X2, w: 1, h: 1, archived: true },
    ]));
    expectNoMarkup(host);
    expect(host.querySelector<HTMLInputElement>('[data-card="1"] input.rtpl-name')!.value).toBe(name);
    host.remove();
  });
});
