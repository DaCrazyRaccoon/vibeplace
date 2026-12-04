/**
 * src/components/paint/ColorPickerLayer.tsx — the eyedropper: "I" hotkey,
 * crosshair/body-class side effects, Escape cancel, and the pick itself
 * (template hook first, then the native tile PNG, read through the shared
 * decoded-tile cache of src/map/native-tiles.ts). The MapLibre instance is
 * a tiny fake exposing getCanvas/on/off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});

vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const constants = await vi.importActual<typeof import("@/map/constants")>("@/map/constants");
  return { ...queue, ...constants, useMap: vi.fn() };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { toast } from "sonner";
import { useMap, PIXEL_TILES } from "@/map";
import type { MapContextValue } from "@/map";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { ColorPickerLayer } from "@/components/paint/ColorPickerLayer";
import { PALETTE } from "@/game/palette";
import { invalidateNativeTiles } from "@/map/native-tiles";
import { makeUser, resetPaintStores } from "./helpers";

type ClickHandler = (event: { lngLat: { lng: number; lat: number } }) => void;
type TemplateHook = (gx: number, gy: number) => Promise<[number, number, number] | null>;

const useMapMock = vi.mocked(useMap);
const toastMock = vi.mocked(toast);

/** Longitude of global pixel column 1024500 (tile 1024, x = 500); lat 0 → row 1024000. */
const LNG_1024500 = 0.087890625;

function makeFakeMap() {
  const canvas = document.createElement("canvas");
  const clicks: ClickHandler[] = [];
  const map = {
    getCanvas: () => canvas,
    on: vi.fn((event: string, handler: ClickHandler) => {
      if (event === "click") clicks.push(handler);
    }),
    off: vi.fn((_event: string, handler: ClickHandler) => {
      const index = clicks.indexOf(handler);
      if (index >= 0) clicks.splice(index, 1);
    }),
  };
  return {
    map,
    canvas,
    clicks,
    click(lng: number, lat: number) {
      for (const handler of [...clicks]) handler({ lngLat: { lng, lat } });
    },
  };
}

function provideMap(map: unknown) {
  useMapMock.mockReturnValue({ map } as unknown as MapContextValue);
}

function setTemplateHook(hook: TemplateHook | undefined) {
  const w = window as unknown as { __openplaceTemplateColorAt?: TemplateHook };
  if (hook) w.__openplaceTemplateColorAt = hook;
  else delete w.__openplaceTemplateColorAt;
}

/** The decoded tile the stubbed createImageBitmap hands out. */
const TILE_BITMAP = { width: 1000, height: 1000, close: vi.fn() };

/** Tile download: answers `response` (ok by default) and decodes to TILE_BITMAP. */
function stubTileDownload(response: Partial<Response> = { ok: true }, decodeError?: Error) {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve({ blob: () => Promise.resolve(new Blob()), ...response } as Response),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(() => (decodeError ? Promise.reject(decodeError) : Promise.resolve(TILE_BITMAP))),
  );
  return fetchMock;
}

/** Make the tile read return one RGBA sample; records the fetch and drawImage args. */
function stubTileRead(rgba: [number, number, number, number], decodeError?: Error) {
  const drawImage = vi.fn();
  const fetchMock = stubTileDownload({ ok: true }, decodeError);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        drawImage,
        getImageData: () => ({ data: new Uint8ClampedArray(rgba) }),
      }) as unknown as CanvasRenderingContext2D,
  );
  return { drawImage, fetchMock };
}

function signIn(extraColorsBitmap = 0) {
  useAuthStore.setState({ user: makeUser({ extraColorsBitmap }), status: "authenticated" });
}

beforeEach(() => {
  // Each test starts without decoded tiles (the cache is module state).
  invalidateNativeTiles();
  resetPaintStores();
  useMapMock.mockReturnValue({ map: null } as unknown as MapContextValue);
  toastMock.success.mockClear();
  toastMock.info.mockClear();
});

afterEach(() => {
  setTemplateHook(undefined);
  vi.unstubAllGlobals();
  document.body.classList.remove("op-color-picking");
});

describe("rendering and the I hotkey", () => {
  it("renders nothing", () => {
    const { container } = render(<ColorPickerLayer />);
    expect(container).toBeEmptyDOMElement();
  });

  it("'i' toggles the picker on and off (case-insensitive)", () => {
    render(<ColorPickerLayer />);
    fireEvent.keyDown(document.body, { key: "i" });
    expect(useMapUi.getState().colorPickerActive).toBe(true);
    fireEvent.keyDown(document.body, { key: "I" });
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });

  it("arming via the hotkey pauses paint and measure modes (store rule)", () => {
    useMapUi.setState({ paintMode: true, measureActive: true, measureA: { globalX: 1, globalY: 1 } });
    render(<ColorPickerLayer />);
    fireEvent.keyDown(document.body, { key: "i" });
    expect(useMapUi.getState()).toMatchObject({
      colorPickerActive: true,
      paintMode: false,
      measureActive: false,
      measureA: null,
    });
  });

  it("ignores the hotkey with a modifier held", () => {
    render(<ColorPickerLayer />);
    fireEvent.keyDown(document.body, { key: "i", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "i", metaKey: true });
    fireEvent.keyDown(document.body, { key: "i", altKey: true });
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });

  it("ignores the hotkey while typing in an input, textarea or contenteditable", () => {
    render(<ColorPickerLayer />);
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    Object.defineProperty(editable, "isContentEditable", { value: true });
    document.body.append(input, textarea, editable);
    fireEvent.keyDown(input, { key: "i" });
    fireEvent.keyDown(textarea, { key: "i" });
    fireEvent.keyDown(editable, { key: "i" });
    expect(useMapUi.getState().colorPickerActive).toBe(false);
    input.remove();
    textarea.remove();
    editable.remove();
  });

  it("B-60: ignores auto-repeat — holding I does not flicker the picker", () => {
    render(<ColorPickerLayer />);
    fireEvent.keyDown(document.body, { key: "i" });
    fireEvent.keyDown(document.body, { key: "i", repeat: true });
    fireEvent.keyDown(document.body, { key: "i", repeat: true });
    expect(useMapUi.getState().colorPickerActive).toBe(true);
  });

  it("B-60: ignores the hotkey while focus is inside a dialog or a menu", () => {
    render(<ColorPickerLayer />);
    for (const role of ["dialog", "menu"]) {
      const container = document.createElement("div");
      container.setAttribute("role", role);
      const button = document.createElement("button");
      container.appendChild(button);
      document.body.appendChild(container);
      fireEvent.keyDown(button, { key: "i" });
      container.remove();
    }
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });

  it("other keys do nothing", () => {
    render(<ColorPickerLayer />);
    fireEvent.keyDown(document.body, { key: "j" });
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });

  it("removes the hotkey listener on unmount", () => {
    const { unmount } = render(<ColorPickerLayer />);
    unmount();
    fireEvent.keyDown(document.body, { key: "i" });
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });
});

describe("armed state side effects", () => {
  it("does nothing while inactive", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    render(<ColorPickerLayer />);
    expect(fake.map.on).not.toHaveBeenCalled();
    expect(fake.canvas.style.cursor).toBe("");
    expect(document.body.classList.contains("op-color-picking")).toBe(false);
  });

  it("does nothing without a map instance even when active", () => {
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    expect(document.body.classList.contains("op-color-picking")).toBe(false);
  });

  it("sets a crosshair cursor, tags the body and listens for map clicks while active", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    expect(fake.canvas.style.cursor).toBe("crosshair");
    expect(document.body.classList.contains("op-color-picking")).toBe(true);
    expect(fake.map.on).toHaveBeenCalledWith("click", expect.any(Function));
  });

  it("undoes every side effect when disarmed", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    const handler = fake.map.on.mock.calls[0][1];
    act(() => {
      useMapUi.getState().setColorPickerActive(false);
    });
    expect(fake.map.off).toHaveBeenCalledWith("click", handler);
    expect(fake.canvas.style.cursor).toBe("");
    expect(document.body.classList.contains("op-color-picking")).toBe(false);
    expect(fake.clicks).toHaveLength(0);
  });

  it("Escape disarms the picker and stops other keydown listeners", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    const other = vi.fn();
    window.addEventListener("keydown", other);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(other).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", other);
    expect(other).toHaveBeenCalledTimes(1);
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });

  it("B-60: Escape typed into a text field stays there (the picker stays armed)", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    const input = document.createElement("input");
    document.body.appendChild(input);
    const other = vi.fn();
    window.addEventListener("keydown", other);
    fireEvent.keyDown(input, { key: "Escape" });
    window.removeEventListener("keydown", other);
    input.remove();
    expect(other).toHaveBeenCalledTimes(1);
    expect(useMapUi.getState().colorPickerActive).toBe(true);
  });

  it("Escape is not intercepted while the picker is off", () => {
    const fake = makeFakeMap();
    provideMap(fake.map);
    render(<ColorPickerLayer />);
    const other = vi.fn();
    window.addEventListener("keydown", other);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", other);
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe("picking", () => {
  function armedLayer() {
    const fake = makeFakeMap();
    provideMap(fake.map);
    useMapUi.setState({ colorPickerActive: true });
    render(<ColorPickerLayer />);
    return fake;
  }

  it("prefers the template overlay's colour and selects its nearest palette entry", async () => {
    signIn();
    const hook = vi.fn<TemplateHook>().mockResolvedValue([237, 28, 36]); // Red
    setTemplateHook(hook);
    const fake = armedLayer();
    fake.click(LNG_1024500, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(hook).toHaveBeenCalledWith(1024500, 1024000);
    expect(usePaintQueue.getState().selectedColor).toBe(7);
    expect(toastMock.success).toHaveBeenCalledWith("Picked Red.");
  });

  it("snaps a slightly-off template colour to the nearest palette entry", async () => {
    signIn();
    usePaintQueue.getState().setSelectedColor(1);
    setTemplateHook(vi.fn<TemplateHook>().mockResolvedValue([66, 150, 230])); // ≈ Blue
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(usePaintQueue.getState().selectedColor).toBe(19));
    expect(toastMock.success).toHaveBeenCalledWith("Picked Blue.");
  });

  it("refuses a locked paid colour with a store hint and keeps the selection", async () => {
    signIn(0);
    const [r, g, b] = PALETTE[32].rgba; // Medium Gray (paid)
    setTemplateHook(vi.fn<TemplateHook>().mockResolvedValue([r, g, b]));
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(toastMock.info).toHaveBeenCalledWith(
      "Medium Gray is a paid colour you don't own yet. Find it in the store.",
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(usePaintQueue.getState().selectedColor).toBe(7);
  });

  it("selects an unlocked paid colour", async () => {
    signIn(1); // bit 0 → colour 32
    const [r, g, b] = PALETTE[32].rgba;
    setTemplateHook(vi.fn<TemplateHook>().mockResolvedValue([r, g, b]));
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(usePaintQueue.getState().selectedColor).toBe(32));
    expect(toastMock.success).toHaveBeenCalledWith("Picked Medium Gray.");
  });

  it("falls back to the native tile PNG when the template hook returns null", async () => {
    signIn();
    setTemplateHook(vi.fn<TemplateHook>().mockResolvedValue(null));
    const { drawImage, fetchMock } = stubTileRead([64, 147, 228, 255]); // Blue
    const fake = armedLayer();
    fake.click(LNG_1024500, 0);
    await waitFor(() => expect(usePaintQueue.getState().selectedColor).toBe(19));
    // B-63: a plain fetch is a CORS request (no "no-cors" mode), so a
    // cross-origin API base cannot taint the canvas. P-53: no HTTP cache.
    expect(fetchMock).toHaveBeenCalledWith(`${PIXEL_TILES.httpUrl}/1024/1024.png`, { cache: "no-store" });
    expect(drawImage).toHaveBeenCalledWith(TILE_BITMAP, 500, 0, 1, 1, 0, 0, 1, 1);
    expect(toastMock.success).toHaveBeenCalledWith("Picked Blue.");
  });

  it("reads the tile directly when no template hook is installed", async () => {
    signIn();
    stubTileRead([255, 255, 255, 255]); // White
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(usePaintQueue.getState().selectedColor).toBe(5));
  });

  it("falls back to the tile when the template hook throws", async () => {
    signIn();
    setTemplateHook(vi.fn<TemplateHook>().mockRejectedValue(new Error("overlay broke")));
    stubTileRead([0, 0, 0, 255]); // Black
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(usePaintQueue.getState().selectedColor).toBe(1));
  });

  it("a transparent tile pixel (alpha < 128) selects the eraser", async () => {
    signIn();
    stubTileRead([237, 28, 36, 127]);
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 0, eraser: true });
    expect(toastMock.success).toHaveBeenCalledWith("Picked Transparent.");
  });

  it("a missing tile (404) selects the eraser", async () => {
    signIn();
    stubTileDownload({ ok: false, status: 404 });
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(usePaintQueue.getState().selectedColor).toBe(0);
  });

  it("an undecodable tile selects the eraser", async () => {
    signIn();
    stubTileRead([237, 28, 36, 255], new Error("bad png"));
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(usePaintQueue.getState().selectedColor).toBe(0);
  });

  it("P-53: a second pick in the same tile reuses the decoded tile (one download)", async () => {
    signIn();
    const { fetchMock } = stubTileRead([64, 147, 228, 255]); // Blue
    const fake = armedLayer();
    fake.click(LNG_1024500, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    act(() => useMapUi.setState({ colorPickerActive: true }));
    fake.click(LNG_1024500 + 0.0001, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(toastMock.success).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("selects the eraser when no 2D context is available", async () => {
    signIn();
    stubTileDownload();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(usePaintQueue.getState().selectedColor).toBe(0);
  });

  it("ignores a second click while a pick is still resolving", async () => {
    signIn();
    let resolveHook!: (rgb: [number, number, number]) => void;
    const hook = vi.fn<TemplateHook>(() => new Promise((resolve) => (resolveHook = resolve)));
    setTemplateHook(hook);
    const fake = armedLayer();
    fake.click(0, 0);
    fake.click(LNG_1024500, 0);
    expect(hook).toHaveBeenCalledTimes(1);
    resolveHook([237, 28, 36]);
    await waitFor(() => expect(useMapUi.getState().colorPickerActive).toBe(false));
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it("disarms after the pick, which detaches the click handler", async () => {
    signIn();
    setTemplateHook(vi.fn<TemplateHook>().mockResolvedValue([237, 28, 36]));
    const fake = armedLayer();
    fake.click(0, 0);
    await waitFor(() => expect(fake.map.off).toHaveBeenCalled());
    expect(fake.clicks).toHaveLength(0);
    expect(document.body.classList.contains("op-color-picking")).toBe(false);
  });
});
