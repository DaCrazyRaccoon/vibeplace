/**
 * src/map/PaintLayer.tsx pixel-tile refresh after a commit (audit B-55): a
 * full commit and a PARTIAL one (some tiles landed, then a failure) both
 * refresh the tiles; a commit where nothing landed does not. Only the tiles
 * that landed are passed on (audit P-6). The map is absent (null), so only
 * the paint-event wiring runs.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { api, ApiError } from "@/api";
import { PaintLayer } from "@/map/PaintLayer";
import { usePaintQueue } from "@/map/paint-queue";
import { useAuthStore } from "@/stores/auth";
import { TILE_SIZE } from "@/game/coords";
import { mapContext, resetMapContext } from "../components/helpers/map-mock";
import { resetPaintStores } from "./helpers";

const paint = vi.mocked(api.paint);

beforeEach(() => {
  resetPaintStores();
  resetMapContext(null);
  paint.mockReset();
  useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
});

async function commit() {
  await act(async () => {
    await usePaintQueue.getState().commit().catch(() => undefined);
  });
}

describe("PaintLayer tile refresh", () => {
  it("refreshes the pixel tiles after a commit", async () => {
    paint.mockResolvedValue({ painted: 1 });
    render(<PaintLayer />);
    usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    await commit();
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledTimes(1);
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledWith([{ tileX: 0, tileY: 0 }]);
  });

  it("B-55: refreshes the pixel tiles after a partial commit (first tile landed, second failed)", async () => {
    paint.mockResolvedValueOnce({ painted: 1 }).mockRejectedValueOnce(new ApiError(500, "boom"));
    render(<PaintLayer />);
    usePaintQueue.getState().enqueueMany([
      { globalX: 1, globalY: 1, colorIndex: 7 },
      { globalX: TILE_SIZE + 1, globalY: 1, colorIndex: 7 },
    ]);
    await commit();
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledTimes(1);
    // The failed tile (1, 0) did not change: only (0, 0) is refreshed.
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledWith([{ tileX: 0, tileY: 0 }]);
  });

  it("does not refresh when nothing landed", async () => {
    paint.mockRejectedValueOnce(new ApiError(403, "no charges"));
    render(<PaintLayer />);
    usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    await commit();
    expect(mapContext.refreshPixelTiles).not.toHaveBeenCalled();
  });

  it("stops listening on unmount", async () => {
    paint.mockResolvedValue({ painted: 1 });
    const view = render(<PaintLayer />);
    view.unmount();
    usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    await commit();
    expect(mapContext.refreshPixelTiles).not.toHaveBeenCalled();
  });
});
