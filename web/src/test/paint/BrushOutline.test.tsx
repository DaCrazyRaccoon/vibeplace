/**
 * src/components/paint/BrushOutline.tsx — the frame around the pixels the
 * brush selects under the cursor. The fake map shows one world pixel as
 * CELL screen pixels, with ORIGIN at the screen's top-left corner.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});
vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const { mapModule } = await import("../components/helpers/map-mock");
  return { ...queue, ...mapModule() };
});

import { BrushOutline, brushBox } from "@/components/paint/BrushOutline";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { useBrush } from "@/map/brush";
import { WORLD_PIXELS, globalPixelToLngLat, lngLatToGlobalPixel } from "@/game/coords";
import { pixelsForLevel } from "@/game/levels";
import { trackMapRemoval } from "@/map/map-utils";
import type * as maplibregl from "maplibre-gl";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { makeUser, resetPaintStores } from "./helpers";

const ORIGIN = { gx: 1_024_500, gy: 1_024_400 };
let cell = 10;
let map: FakeMap;

const frame = () => document.querySelector<HTMLElement>("[data-openplace-brush-outline]");
/** The frame as "left,top widthxheight" in screen pixels, or null when hidden. */
function shown(): string | null {
  const el = frame();
  if (!el || el.style.display === "none") return null;
  const [, left, top] = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(el.style.transform)!;
  const round = (value: string) => Math.round(parseFloat(value)) + 0;
  return `${round(left)},${round(top)} ${round(el.style.width)}x${round(el.style.height)}`;
}
/** The mouse over the middle of the pixel (dx, dy) from ORIGIN. */
function hover(dx: number, dy: number) {
  act(() => map.emit("mousemove", { point: { x: (dx + 0.5) * cell, y: (dy + 0.5) * cell } }));
}
/** The camera's world copy: 1 after a pan across the date line to the east. */
let worldCopy = 0;

beforeEach(() => {
  resetPaintStores();
  useBrush.setState({ size: 1 });
  cell = 10;
  map = createFakeMap({ zoom: 14 });
  worldCopy = 0;
  // Like MapLibre: a longitude one world away is one world away on screen.
  map.project.mockImplementation(([lng, lat]) => {
    const globalX = ((lng - 360 * worldCopy + 180) / 360) * WORLD_PIXELS;
    const { globalY } = lngLatToGlobalPixel(0, lat);
    return { x: (globalX - ORIGIN.gx) * cell, y: (globalY - ORIGIN.gy) * cell };
  });
  map.unproject.mockImplementation(([x, y]) => {
    const { lng, lat } = globalPixelToLngLat(ORIGIN.gx + x / cell, ORIGIN.gy + y / cell);
    return { lng: lng + 360 * worldCopy, lat };
  });
  trackMapRemoval(map as unknown as maplibregl.Map);
  resetMapContext(map);
  useAuthStore.setState({ user: makeUser({ pixelsPainted: pixelsForLevel(300) }) });
  document.body.replaceChildren();
});

describe("brushBox", () => {
  it("puts the pixel in the centre of the brush", () => {
    expect(brushBox(10, 20, 1)).toEqual({ x0: 10, y0: 20, x1: 11, y1: 21 });
    expect(brushBox(10, 20, 3)).toEqual({ x0: 9, y0: 19, x1: 12, y1: 22 });
    expect(brushBox(10, 20, 5)).toEqual({ x0: 8, y0: 18, x1: 13, y1: 23 });
  });

  it("stops at the top and the bottom of the world", () => {
    expect(brushBox(10, 0, 5)).toMatchObject({ y0: 0, y1: 3 });
    expect(brushBox(10, WORLD_PIXELS - 1, 3)).toMatchObject({ y0: WORLD_PIXELS - 2, y1: WORLD_PIXELS });
  });
});

describe("BrushOutline", () => {
  it("shows nothing outside paint mode", () => {
    render(<BrushOutline />);
    expect(frame()).toBeNull();
    expect(map.listeners("mousemove")).toHaveLength(0);
  });

  it("frames the pixel under the cursor, and nothing before the first mouse move", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    expect(shown()).toBeNull();
    hover(3, 2);
    expect(shown()).toBe("30,20 10x10");
    // The frame is not a target for the mouse and not for a screen reader.
    expect(frame()!.style.pointerEvents).toBe("none");
    expect(frame()!.getAttribute("aria-hidden")).toBe("true");
  });

  it("frames all pixels of a 3x3 and a 5x5 brush, and follows a new brush size at once", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    act(() => useBrush.setState({ size: 3 }));
    hover(3, 2);
    expect(shown()).toBe("20,10 30x30");
    act(() => useBrush.setState({ size: 5 }));
    expect(shown()).toBe("10,0 50x50");
  });

  it("holds the brush to the size the player's level allows", () => {
    useAuthStore.setState({ user: makeUser({ pixelsPainted: 0 }) });
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    act(() => useBrush.setState({ size: 5 }));
    hover(3, 2);
    expect(shown()).toBe("30,20 10x10");
  });

  it("keeps the brush size while the line tool is on", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    act(() => useBrush.setState({ size: 5 }));
    hover(3, 2);
    act(() => usePaintQueue.setState({ lineTool: true }));
    expect(shown()).toBe("10,0 50x50");
  });

  it("after a camera move it frames the pixel that is under the still mouse now", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    hover(3, 2);
    // The mouse stays at screen (35, 25); a zoom makes one pixel 20 wide.
    cell = 20;
    act(() => map.emit("move"));
    expect(shown()).toBe("20,20 20x20");
  });

  it("stays under the mouse after a pan across the date line", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    worldCopy = 1;
    act(() => useBrush.setState({ size: 3 }));
    hover(3, 2);
    expect(shown()).toBe("20,10 30x30");
  });

  it("the mouse events a browser makes up after a touch do not show it", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    act(() => map.emit("touchstart", { originalEvent: { touches: [{}] } }));
    act(() => map.emit("touchend", { originalEvent: { touches: [] } }));
    now.mockReturnValue(10_300);
    hover(3, 2);
    expect(shown()).toBeNull();
    // A real mouse later (a laptop with a touch screen).
    now.mockReturnValue(11_000);
    hover(3, 2);
    expect(shown()).toBe("30,20 10x10");
    now.mockRestore();
  });

  it("grows at once when a new level unlocks the picked brush", () => {
    useAuthStore.setState({ user: makeUser({ pixelsPainted: 0 }) });
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    act(() => useBrush.setState({ size: 3 }));
    hover(3, 2);
    expect(shown()).toBe("30,20 10x10");
    act(() => useAuthStore.setState({ user: makeUser({ pixelsPainted: pixelsForLevel(300) }) }));
    expect(shown()).toBe("20,10 30x30");
  });

  it("hides when the cursor leaves the map and on a touch", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    hover(3, 2);
    act(() => map.emit("mouseout"));
    expect(shown()).toBeNull();
    hover(3, 2);
    expect(shown()).toBe("30,20 10x10");
    act(() => map.emit("touchstart", { originalEvent: { touches: [{}] } }));
    expect(shown()).toBeNull();
    // A camera move does not bring it back.
    act(() => map.emit("move"));
    expect(shown()).toBeNull();
  });

  it("hides while one pixel is smaller than 4 screen pixels", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    cell = 3;
    hover(3, 2);
    expect(shown()).toBeNull();
    cell = 4;
    act(() => map.emit("move"));
    expect(shown()).toBe("8,4 4x4");
  });

  it("leaves nothing behind when paint mode ends", () => {
    render(<BrushOutline />);
    act(() => useMapUi.getState().setPaintMode(true));
    hover(3, 2);
    act(() => useMapUi.getState().setPaintMode(false));
    expect(frame()).toBeNull();
    for (const event of ["mousemove", "mouseout", "touchstart", "touchend", "move"]) expect(map.listeners(event)).toHaveLength(0);
  });
});
