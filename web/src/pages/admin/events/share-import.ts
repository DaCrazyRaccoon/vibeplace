/**
 * An event template from a share code: the shared image as a file at its
 * placed size, and its place as the text the position field reads.
 */
import { TILE_SIZE } from "@/game/coords";
import { readShare, type SharedTemplate } from "@/templates/share";

/** The image at the size it was placed with (hard pixel edges), as a PNG file. */
async function placedImage(shared: SharedTemplate): Promise<Blob> {
  const source = await (await fetch(shared.image)).blob();
  if (shared.w == null || shared.h == null) return source;
  const bitmap = await createImageBitmap(source);
  try {
    if (bitmap.width === shared.w && bitmap.height === shared.h) return source;
    const canvas = document.createElement("canvas");
    canvas.width = shared.w;
    canvas.height = shared.h;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no-canvas");
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, 0, 0, shared.w, shared.h);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no-blob"))), "image/png"),
    );
  } finally {
    bitmap.close();
  }
}

/** "[tileX, tileY] · x, y" of a world pixel: the form the position field shows. */
export function positionText(gx: number, gy: number): string {
  return `[${Math.floor(gx / TILE_SIZE)}, ${Math.floor(gy / TILE_SIZE)}] · ${gx % TILE_SIZE}, ${gy % TILE_SIZE}`;
}

export interface SharedEventTemplate {
  file: File;
  /** Null: the share has no place, the admin enters one. */
  position: string | null;
}

/** Reads a 10-character code (or a full share text). Throws ShareCodeError like readShare. */
export async function readSharedEventTemplate(code: string): Promise<SharedEventTemplate> {
  const shared = await readShare(code);
  const blob = await placedImage(shared);
  return {
    file: new File([blob], `${shared.name || "shared-template"}.png`, { type: blob.type || "image/png" }),
    position: shared.position ? positionText(shared.position.gx, shared.position.gy) : null,
  };
}
