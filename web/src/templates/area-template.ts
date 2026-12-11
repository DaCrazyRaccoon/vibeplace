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

/** Reads the rectangle off the canvas and adds it as a template named by `name(position)`. */
export async function makeAreaTemplate(rect: AreaRect, name: (position: string) => string): Promise<Template> {
  const { x0, y0, width, height } = rect;
  if (!areaFitsTemplate(rect)) throw new AreaTemplateError("tooLarge");
  const rgba = await readCanvasRegion(x0, y0, width, height);
  let painted = false;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) {
      painted = true;
      break;
    }
  }
  if (!painted) throw new AreaTemplateError("empty");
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
