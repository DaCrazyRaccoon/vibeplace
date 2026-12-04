/**
 * Automatic report evidence: compose the live pixel tiles around the
 * reported pixel into an upscaled PNG with the pixel highlighted, so players
 * don't have to attach a screenshot themselves and moderators always get
 * consistent, grid-accurate evidence.
 */
import { fetchNativeTile } from "@/map/native-tiles";
import { TILE_COUNT, TILE_SIZE, WORLD_PIXELS, clampGlobalY } from "@/game/coords";

/** Game pixels per side of the snapshot. */
const AREA = 96;
/** Output pixels per game pixel (96 × 6 = 576 px image). */
const SCALE = 6;

/**
 * Tiles come from the shared decoded-tile cache (audit P-53): never older
 * than the map's last refresh, downloaded without the HTTP cache.
 */
const loadTile = fetchNativeTile;

/**
 * Capture the area around a global pixel. Returns null when the capture
 * fails (offline, canvas unavailable) — callers fall back to asking for a
 * manual attachment.
 */
export async function captureAreaSnapshot(globalX: number, globalY: number): Promise<File | null> {
  try {
    const half = AREA / 2;
    const startX = globalX - half; // may be negative — wrapped per tile below
    const startY = Math.max(0, Math.min(WORLD_PIXELS - AREA, globalY - half));

    const canvas = document.createElement("canvas");
    canvas.width = AREA * SCALE;
    canvas.height = AREA * SCALE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    // Light neutral background so unpainted (transparent) areas read clearly.
    ctx.fillStyle = "#f2ede7";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;

    const firstTileX = Math.floor(startX / TILE_SIZE);
    const lastTileX = Math.floor((startX + AREA - 1) / TILE_SIZE);
    const firstTileY = Math.floor(startY / TILE_SIZE);
    const lastTileY = Math.floor((startY + AREA - 1) / TILE_SIZE);

    const jobs: Promise<void>[] = [];
    for (let tx = firstTileX; tx <= lastTileX; tx++) {
      for (let ty = firstTileY; ty <= lastTileY; ty++) {
        if (ty < 0 || ty >= TILE_COUNT) continue;
        const wrappedTx = ((tx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
        jobs.push(
          loadTile(wrappedTx, ty).then((bitmap) => {
            if (!bitmap) return;
            // Intersection of this tile with the snapshot area, in game px.
            const tileStartX = tx * TILE_SIZE;
            const tileStartY = ty * TILE_SIZE;
            const fromX = Math.max(startX, tileStartX);
            const toX = Math.min(startX + AREA, tileStartX + TILE_SIZE);
            const fromY = Math.max(startY, tileStartY);
            const toY = Math.min(startY + AREA, tileStartY + TILE_SIZE);
            if (toX <= fromX || toY <= fromY) return;
            ctx.drawImage(
              bitmap,
              fromX - tileStartX,
              fromY - tileStartY,
              toX - fromX,
              toY - fromY,
              (fromX - startX) * SCALE,
              (fromY - startY) * SCALE,
              (toX - fromX) * SCALE,
              (toY - fromY) * SCALE,
            );
          }),
        );
      }
    }
    await Promise.all(jobs);

    // Highlight the reported pixel: white halo + danger outline.
    const px = (globalX - startX) * SCALE;
    const py = (clampGlobalY(globalY) - startY) * SCALE;
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.strokeRect(px - 2, py - 2, SCALE + 4, SCALE + 4);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#C22730";
    ctx.strokeRect(px - 1, py - 1, SCALE + 2, SCALE + 2);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return null;
    return new File([blob], "area-snapshot.png", { type: "image/png" });
  } catch {
    return null;
  }
}
