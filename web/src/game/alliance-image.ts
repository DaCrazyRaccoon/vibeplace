/**
 * Reads the file a leader picked as the alliance avatar or banner into the
 * data URL the server stores (PUT /alliance/avatar, /alliance/banner).
 *
 * Server limits: PNG, JPEG or WebP, 300 KB decoded, avatar up to 256 x 256,
 * banner up to 960 x 320. A file inside the limits is sent as it is; a
 * larger one is cropped around its centre to the full size and re-encoded.
 */
import type { AllianceImageKind } from "@/api";

export const ALLIANCE_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";
export const ALLIANCE_IMAGE_MAX_BYTES = 300 * 1024;
export const ALLIANCE_IMAGE_SIZE: Record<AllianceImageKind, { w: number; h: number }> = {
  avatar: { w: 256, h: 256 },
  banner: { w: 960, h: 320 },
};

export type AllianceImageError = "type" | "read" | "size";

export class AllianceImageReadError extends Error {
  reason: AllianceImageError;
  constructor(reason: AllianceImageError) {
    super(reason);
    this.name = "AllianceImageReadError";
    this.reason = reason;
  }
}

const TYPES = ALLIANCE_IMAGE_ACCEPT.split(",");

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new AllianceImageReadError("read"));
    reader.readAsDataURL(file);
  });
}

/** Decoded bytes of a base64 data URL. */
export function dataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1).replace(/=+$/, "");
  return Math.floor((base64.length * 3) / 4);
}

export async function readAllianceImage(file: File, kind: AllianceImageKind): Promise<string> {
  if (!TYPES.includes(file.type)) throw new AllianceImageReadError("type");
  const max = ALLIANCE_IMAGE_SIZE[kind];
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AllianceImageReadError("read");
  }
  try {
    if (bitmap.width <= max.w && bitmap.height <= max.h && file.size <= ALLIANCE_IMAGE_MAX_BYTES) {
      return await fileToDataUrl(file);
    }
    // Cover the target shape: scale until both sides fill it, cut the overflow.
    const w = Math.min(max.w, bitmap.width);
    const h = Math.min(max.h, bitmap.height);
    const scale = Math.max(w / bitmap.width, h / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new AllianceImageReadError("read");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      bitmap,
      (w - bitmap.width * scale) / 2,
      (h - bitmap.height * scale) / 2,
      bitmap.width * scale,
      bitmap.height * scale,
    );
    // PNG keeps transparency and sharp pixel art; JPEG is the way down in size.
    for (const [type, quality] of [["image/png", undefined], ["image/jpeg", 0.9], ["image/jpeg", 0.7]] as const) {
      const dataUrl = canvas.toDataURL(type, quality);
      if (dataUrl.startsWith(`data:${type}`) && dataUrlBytes(dataUrl) <= ALLIANCE_IMAGE_MAX_BYTES) return dataUrl;
    }
    throw new AllianceImageReadError("size");
  } finally {
    bitmap.close?.();
  }
}
