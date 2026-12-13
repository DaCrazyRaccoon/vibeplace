/**
 * Small tile pictures for the Events tab: the live canvas of a game tile
 * with whatever the event adds on top (a template, a hidden spot).
 */
import { useEffect, useRef, type ReactNode } from "react";
import { API_MODE } from "@/api";
import { TILE_COUNT, TILE_SIZE } from "@/game/coords";
import { gridThumbnail, type TemplateTile } from "@/game/event-template";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/** One level-3 overview tile covers 8x8 game tiles at 125 px each. */
export const OVERVIEW_LEVEL = 3;
export const OVERVIEW_SPAN = 2 ** OVERVIEW_LEVEL;
/** Edge of a tile picture, in CSS pixels. */
export const THUMB_SIZE = 72;

const CHECKER =
  "repeating-conic-gradient(hsl(var(--surface)) 0 25%, hsl(var(--surface-sunken)) 0 50%) 0 0/12px 12px";

/** The live canvas of a tile, filling its (relative, clipped) parent. */
export function TileBackdrop({ tileX, tileY, className }: { tileX: number; tileY: number; className?: string }) {
  if (API_MODE !== "real") return null;
  // The image is 8x the box, offset to the game tile: neighbours share one
  // download (audit F5-6).
  return (
    <img
      src={`/files/s0/overview/${OVERVIEW_LEVEL}/${Math.floor(tileX / OVERVIEW_SPAN)}/${Math.floor(tileY / OVERVIEW_SPAN)}.png`}
      alt=""
      loading="lazy"
      className={cn("absolute max-w-none [image-rendering:pixelated]", className)}
      style={{
        width: `${OVERVIEW_SPAN * 100}%`,
        height: `${OVERVIEW_SPAN * 100}%`,
        left: `-${(tileX % OVERVIEW_SPAN) * 100}%`,
        top: `-${(tileY % OVERVIEW_SPAN) * 100}%`,
      }}
      onError={(e) => {
        (e.target as HTMLImageElement).style.display = "none";
      }}
    />
  );
}

function TileThumb({
  tileX,
  tileY,
  dimCanvas = false,
  children,
}: {
  tileX: number;
  tileY: number;
  /** Fade the live canvas so what is drawn on top stands out. */
  dimCanvas?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="relative overflow-hidden rounded-md border border-border"
      style={{ width: THUMB_SIZE, height: THUMB_SIZE, background: CHECKER }}
      title={`[${tileX}, ${tileY}]`}
    >
      <TileBackdrop tileX={tileX} tileY={tileY} className={dimCanvas ? "opacity-40" : undefined} />
      {children}
      <span className="absolute bottom-0 left-0 right-0 bg-black/55 px-0.5 text-center text-[9px] leading-3 text-white">
        {tileX},{tileY}
      </span>
    </div>
  );
}

/** Twice the box, so the picture stays sharp on dense screens. */
const CANVAS_SIZE = THUMB_SIZE * 2;

function GridCanvas({ grid }: { grid: Uint8Array }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(CANVAS_SIZE, CANVAS_SIZE);
    image.data.set(gridThumbnail(grid, CANVAS_SIZE));
    context.putImageData(image, 0, 0);
  }, [grid]);
  return (
    <canvas
      ref={ref}
      width={CANVAS_SIZE}
      height={CANVAS_SIZE}
      aria-hidden
      className="absolute inset-0 size-full [image-rendering:pixelated]"
    />
  );
}

/**
 * The tiles a template covers, laid out as on the map, each with the
 * template drawn over the live canvas. `ordered` numbers them in the given
 * order (tile build: the order players build them in).
 */
export function TemplatePreview({ tiles, ordered = false }: { tiles: TemplateTile[]; ordered?: boolean }) {
  const t = useT();
  if (tiles.length === 0) return null;
  // Tiles on both sides of the world's edge (2047 and 0): the low side is
  // laid out after the high one, as on the map.
  const raw = tiles.map((tile) => tile.tileX);
  const across = Math.max(...raw) - Math.min(...raw) > TILE_COUNT / 2;
  const columnOf = (tileX: number) => (across && tileX < TILE_COUNT / 2 ? tileX + TILE_COUNT : tileX);
  const minX = Math.min(...raw.map(columnOf));
  const minY = Math.min(...tiles.map((tile) => tile.tileY));
  const columns = Math.max(...raw.map(columnOf)) - minX + 1;
  return (
    <div className="max-w-full overflow-x-auto overscroll-x-contain">
      <div
        role="img"
        aria-label={t("admin.events.preview.label", { count: tiles.length })}
        className="grid w-fit gap-1 rounded-lg border border-border bg-surface-sunken p-2"
        style={{ gridTemplateColumns: `repeat(${columns}, ${THUMB_SIZE}px)` }}
      >
        {tiles.map((tile, index) => (
          <div
            key={`${tile.tileX},${tile.tileY}`}
            style={{ gridColumn: columnOf(tile.tileX) - minX + 1, gridRow: tile.tileY - minY + 1 }}
          >
            <TileThumb tileX={tile.tileX} tileY={tile.tileY} dimCanvas>
              <GridCanvas grid={tile.grid} />
              {ordered ? (
                <span className="absolute left-0.5 top-0.5 min-w-4 rounded bg-primary px-1 text-center text-[10px] font-semibold leading-4 text-primary-foreground">
                  {index + 1}
                </span>
              ) : null}
            </TileThumb>
          </div>
        ))}
      </div>
    </div>
  );
}

/** One tile with a marker on a pixel of it (treasure: the hidden spot). */
export function SpotPreview({ tileX, tileY, x, y }: { tileX: number; tileY: number; x: number; y: number }) {
  const t = useT();
  return (
    <div role="img" aria-label={t("admin.events.preview.spot", { tileX, tileY })} className="w-fit">
      <TileThumb tileX={tileX} tileY={tileY}>
        <span
          className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-danger shadow-[0_0_0_1px_rgb(0_0_0/0.6)]"
          style={{ left: `${((x + 0.5) / TILE_SIZE) * 100}%`, top: `${((y + 0.5) / TILE_SIZE) * 100}%` }}
        />
      </TileThumb>
    </div>
  );
}
