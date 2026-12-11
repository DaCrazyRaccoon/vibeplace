/**
 * A template made from what is painted on the canvas: the pixels of a world
 * rectangle become the image, unpainted pixels stay transparent, and the
 * template sits on the rectangle it was read from.
 */
import { TEMPLATE_LIMITS, positionText, type Template } from "./model";
import { paintRgba, readCanvasRegion, templatePng } from "./raster";
import { useTemplates } from "./store";

/** tooLarge: over the template size limits. empty: nothing is painted there. */
export type AreaTemplateFailure = "tooLarge" | "empty";

export class AreaTemplateError extends Error {
  readonly reason: AreaTemplateFailure;
  constructor(reason: AreaTemplateFailure) {
    super(reason);
    this.reason = reason;
  }
}

export interface AreaRect {
  /** World pixel of the top-left corner. */
  x0: number;
  y0: number;
  width: number;
  height: number;
}

/** Whether a rectangle is within the size a template may have. */
export function areaFitsTemplate({ width, height }: Pick<AreaRect, "width" | "height">): boolean {
  return width <= TEMPLATE_LIMITS.maxSide && height <= TEMPLATE_LIMITS.maxSide && width * height <= TEMPLATE_LIMITS.maxPixels;
}

/** The rectangle's canvas pixels as RGBA. Refuses one over the size limits or with nothing painted. */
async function readArea(rect: AreaRect): Promise<Uint8ClampedArray> {
  if (!areaFitsTemplate(rect)) throw new AreaTemplateError("tooLarge");
  const rgba = await readCanvasRegion(rect.x0, rect.y0, rect.width, rect.height);
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) return rgba;
  }
  throw new AreaTemplateError("empty");
}

/** File name of an area's picture: where it is and its size, as in `area-1234-5678-120x80.png`. */
export function areaFileName({ x0, y0, width, height }: AreaRect): string {
  return `area-${x0}-${y0}-${width}x${height}.png`;
}

/** The rectangle as a PNG, one image pixel per canvas pixel, transparent where nothing is painted. */
export async function areaPng(rect: AreaRect): Promise<Blob> {
  const rgba = await readArea(rect);
  const canvas = document.createElement("canvas");
  paintRgba(canvas, rgba, rect.width, rect.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  canvas.width = 0;
  if (!blob) throw new Error("no image");
  return blob;
}

/** Hands the rectangle's PNG to the browser as a download; resolves to the file name. */
export async function downloadAreaPng(rect: AreaRect): Promise<string> {
  const blob = await areaPng(rect);
  const name = areaFileName(rect);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/** Reads the rectangle off the canvas and adds it as a template named by `name(position)`. */
export async function makeAreaTemplate(rect: AreaRect, name: (position: string) => string): Promise<Template> {
  const { x0, y0, width, height } = rect;
  const rgba = await readArea(rect);
  const canvas = document.createElement("canvas");
  paintRgba(canvas, rgba, width, height);
  const image = templatePng(canvas);
  canvas.width = 0;
  if (!image) throw new AreaTemplateError("tooLarge");
  return useTemplates.getState().add({
    name: name(positionText(x0, y0)),
    image,
    naturalW: width,
    naturalH: height,
    w: width,
    h: height,
    gx: x0,
    gy: y0,
  });
}
