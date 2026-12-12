import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MeasureTool } from "@/components/map/MeasureTool";
import { useMapUi } from "@/components/map/map-ui-store";
import { WORLD_PIXELS, edgeLat, edgeLng, globalPixelToLngLat } from "@/game/coords";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { makeAreaPainter, makeUser, makeUserWithRole } from "./helpers/fixtures";
import { createFakeMap, mapContext, resetMapContext, type FakeMap } from "./helpers/map-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import type { AreaPainter } from "@/api/types";
import type { AreaOutlineLayer } from "@/map/area-outline-layer";
import { CHUNK } from "@/map/paint-preview-chunks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const SOURCE_ID = "openplace-measure";
const A = { globalX: 1000, globalY: 2000 };
const B = { globalX: 1900, globalY: 2900 };
const EQUATOR_METRES_PER_PIXEL = 40075016.68557849 / 2048000;

/** Expected readout numbers, computed with the same formula the tool uses. */
function expectedStats(a: typeof A, b: typeof B) {
  const width = Math.abs(b.globalX - a.globalX) + 1;
  const height = Math.abs(b.globalY - a.globalY) + 1;
  const center = globalPixelToLngLat((a.globalX + b.globalX) / 2, (a.globalY + b.globalY) / 2);
  const mpp = EQUATOR_METRES_PER_PIXEL * Math.cos((center.lat * Math.PI) / 180);
  const areaKm2 = (width * mpp * height * mpp) / 1e6;
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return { width, height, km2: fmt(areaKm2), mi2: fmt(areaKm2 * 0.386102) };
}

/** Map click whose floored global pixel is exactly (globalX, globalY). */
function clickAt(map: FakeMap, point: { globalX: number; globalY: number }) {
  const lngLat = globalPixelToLngLat(point.globalX + 0.5, point.globalY + 0.5);
  act(() => map.emit("click", { lngLat }));
}

let map: FakeMap;

function activate() {
  useMapUi.setState({ measureActive: true, measureA: null, measureB: null });
}

const panel = () => screen.getByRole("status");

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  map = createFakeMap();
  resetMapContext(map);
  signIn(makeUser());
});

describe("MeasureTool map layers", () => {
  it("adds the source and both layers even while inactive, and re-adds them after a style change", () => {
    render(<MeasureTool />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(map.addSource).toHaveBeenCalledWith(SOURCE_ID, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    expect(map.addLayer).toHaveBeenCalledTimes(2);
    expect(map.layers.has("openplace-measure-fill")).toBe(true);
    expect(map.layers.has("openplace-measure-line")).toBe(true);
    act(() => map.resetStyle());
    expect(map.addSource).toHaveBeenCalledTimes(2);
    expect(map.addLayer).toHaveBeenCalledTimes(4);
  });

  it("does not duplicate layers when styledata fires without a style reset", () => {
    render(<MeasureTool />);
    act(() => map.emit("styledata"));
    expect(map.addSource).toHaveBeenCalledTimes(1);
    expect(map.addLayer).toHaveBeenCalledTimes(2);
  });

  it("removes the layers and source on unmount, skipping a destroyed map", () => {
    const view = render(<MeasureTool />);
    view.unmount();
    expect(map.removeLayer).toHaveBeenCalledWith("openplace-measure-fill");
    expect(map.removeLayer).toHaveBeenCalledWith("openplace-measure-line");
    expect(map.removeSource).toHaveBeenCalledWith(SOURCE_ID);
    expect(map.off).toHaveBeenCalledWith("styledata", expect.any(Function));

    const dead = createFakeMap();
    resetMapContext(dead);
    const second = render(<MeasureTool />);
    dead.remove();
    second.unmount();
    expect(dead.removeLayer).not.toHaveBeenCalled();
    expect(dead.removeSource).not.toHaveBeenCalled();
  });

  it("does nothing without a map", () => {
    resetMapContext(null);
    activate();
    render(<MeasureTool />);
    expect(panel()).toHaveTextContent("Click the map to place the first corner.");
  });
});

describe("MeasureTool corner placement", () => {
  it("shows the prompts, sets a crosshair cursor and places corners from map clicks", () => {
    activate();
    render(<MeasureTool />);
    expect(panel()).toHaveAttribute("aria-live", "polite");
    expect(within(panel()).getByRole("heading", { name: "Measure area" })).toBeInTheDocument();
    expect(panel()).toHaveTextContent("Click the map to place the first corner.");
    expect(map.canvas.style.cursor).toBe("crosshair");
    clickAt(map, A);
    expect(useMapUi.getState().measureA).toEqual(A);
    expect(panel()).toHaveTextContent("Now click to place the opposite corner.");
    clickAt(map, B);
    expect(useMapUi.getState().measureB).toEqual(B);
  });

  it("renders dimensions, tile span and approximate area after both corners", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    const stats = expectedStats(A, B);
    expect(panel()).toHaveTextContent(`${stats.width} × ${stats.height} px`);
    expect(panel()).toHaveTextContent("Spans 1 × 1 tiles");
    expect(panel()).toHaveTextContent(`≈ ${stats.km2} km²`);
    expect(panel()).toHaveTextContent(`≈ ${stats.mi2} mi²`);
    // Both areas share one line, and nothing repeats how to start over.
    expect(screen.getByText(`≈ ${stats.km2} km²`, { exact: false })).toContainElement(screen.getByText(`≈ ${stats.mi2} mi²`, { exact: false }));
    expect(panel()).not.toHaveTextContent("Click the map");
  });

  it("minimizes to the title line with the size, and opens again with the area kept", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    const stats = expectedStats(A, B);
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(screen.getByText("Spans 1 × 1 tiles")).not.toBeVisible();
    expect(screen.getByRole("heading", { name: /Measure area/ })).toHaveTextContent(`${stats.width} × ${stats.height} px`);
    const expand = screen.getByRole("button", { name: "Expand" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expand);
    expect(screen.getByText("Spans 1 × 1 tiles")).toBeVisible();
    expect(screen.getByRole("heading", { name: /Measure area/ })).not.toHaveTextContent("px");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("handles corners given in reverse order and inside one tile", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, { globalX: 1499, globalY: 1999 });
    clickAt(map, { globalX: 1000, globalY: 1000 });
    expect(panel()).toHaveTextContent("500 × 1000 px");
    expect(panel()).toHaveTextContent("Spans 1 × 1 tiles");
  });

  it("pushes the rectangle polygon into the source and clears it when corners reset", () => {
    activate();
    render(<MeasureTool />);
    const source = map.sources.get(SOURCE_ID)!;
    expect(source.setData).toHaveBeenLastCalledWith({ type: "FeatureCollection", features: [] });
    clickAt(map, A);
    clickAt(map, B);
    const tl = globalPixelToLngLat(A.globalX, A.globalY);
    const br = globalPixelToLngLat(B.globalX + 1, B.globalY + 1);
    expect(source.setData).toHaveBeenLastCalledWith({
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [tl.lng, tl.lat],
            [br.lng, tl.lat],
            [br.lng, br.lat],
            [tl.lng, br.lat],
            [tl.lng, tl.lat],
          ],
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear (Esc)" }));
    expect(useMapUi.getState().measureA).toBeNull();
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(source.setData).toHaveBeenLastCalledWith({ type: "FeatureCollection", features: [] });
    expect(panel()).toHaveTextContent("Click the map to place the first corner.");
  });

  it("B-61: a rectangle touching the east edge ends at +180°, not around the world", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, { globalX: WORLD_PIXELS - 5, globalY: 100 });
    clickAt(map, { globalX: WORLD_PIXELS - 1, globalY: 104 });
    const feature = map.sources.get(SOURCE_ID)!.setData.mock.calls.at(-1)![0] as GeoJSON.Feature<GeoJSON.Polygon>;
    const [nw, ne] = feature.geometry.coordinates[0];
    expect(nw[0]).toBeCloseTo(edgeLng(WORLD_PIXELS - 5), 9);
    expect(ne[0]).toBe(180);
    expect(panel()).toHaveTextContent("5 × 5 px");
  });

  it("B-61: corners on both sides of the antimeridian measure the short way across it", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, { globalX: 10, globalY: 100 });
    clickAt(map, { globalX: WORLD_PIXELS - 10, globalY: 109 });
    const feature = map.sources.get(SOURCE_ID)!.setData.mock.calls.at(-1)![0] as GeoJSON.Feature<GeoJSON.Polygon>;
    const [nw, ne, se] = feature.geometry.coordinates[0];
    expect(nw[0]).toBeCloseTo(edgeLng(WORLD_PIXELS - 10), 9);
    // The east edge continues past +180° (11 pixels into the next world copy).
    expect(ne[0]).toBeCloseTo(edgeLng(WORLD_PIXELS + 11), 9);
    expect(se[1]).toBeCloseTo(edgeLat(110), 9);
    expect(panel()).toHaveTextContent("21 × 10 px");
    expect(panel()).toHaveTextContent("Spans 2 × 1 tiles");
  });

  it("does not draw the rectangle while the tool is inactive", () => {
    useMapUi.setState({ measureActive: false, measureA: A, measureB: B });
    render(<MeasureTool />);
    const source = map.sources.get(SOURCE_ID)!;
    expect(source.setData).toHaveBeenLastCalledWith({ type: "FeatureCollection", features: [] });
  });

  it("keeps the rectangle after a style switch mid-measure (Batch 4, BUG-46)", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    act(() => map.resetStyle());
    const source = map.sources.get(SOURCE_ID)!;
    // The rectangle is pushed into the re-added source (Batch 4, F3-9/BUG-46).
    expect(source.setData).toHaveBeenLastCalledWith(expect.objectContaining({ type: "Feature" }));
    expect(useMapUi.getState().measureB).toEqual(B);
  });


  it("leaves Escape to MapChrome's capture-phase listener and exits from the close button (Batch 4, F3-10)", () => {
    activate();
    render(<MeasureTool />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useMapUi.getState().measureActive).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(useMapUi.getState().measureActive).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
    expect(map.canvas.style.cursor).toBe("");
  });


  it("stops listening to map clicks once deactivated", () => {
    activate();
    render(<MeasureTool />);
    act(() => useMapUi.getState().setMeasureActive(false));
    expect(map.listeners("click")).toHaveLength(0);
    clickAt(map, A);
    expect(useMapUi.getState().measureA).toBeNull();
  });
});

describe("MeasureTool staff painters", () => {
  const PAINTERS: AreaPainter[] = [
    makeAreaPainter({ userId: 11, name: "Area Ann", count: 1234 }),
    makeAreaPainter({ userId: 12, name: "Banned Ben", count: 2000, banned: true }),
  ];

  function activateAsStaff(role: "moderator" | "admin" = "moderator") {
    signIn(makeUserWithRole(role));
    activate();
  }

  // The outline of the painters' pixels (AreaOutline) has its own tests below.
  beforeEach(() => {
    apiMock.getAreaPixels.mockResolvedValue({ painters: [], count: 0, truncated: false });
  });

  it("hides the painters section and never queries for plain users", () => {
    activate();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    expect(screen.queryByText("Painted here")).toBeNull();
    expect(apiMock.getAreaPainters).not.toHaveBeenCalled();
    expect(apiMock.getAreaPixels).not.toHaveBeenCalled();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(map.layers.has("openplace-area-outline")).toBe(false);
  });

  it("queries the painters for the normalised rectangle and lists them all selected", async () => {
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, B);
    clickAt(map, A);
    expect(apiMock.getAreaPainters).toHaveBeenCalledWith("s0", 1000, 2000, 1900, 2900);
    expect(panel()).toHaveTextContent("Loading painters…");
    // Quirk: with painters === null nothing counts as "all selected", so the
    // label reads "0 painters" until the list lands (title still says "in area").
    const pendingButton = screen.getByRole("button", { name: "Delete 0 painters' pixels" });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("title", "Delete pixels in area");
    await screen.findByText("Area Ann");
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes.every((b) => (b as HTMLInputElement).checked)).toBe(true);
    expect(panel()).toHaveTextContent("#11");
    expect(panel()).toHaveTextContent("1,234 px");
    expect(panel()).toHaveTextContent("Banned Ben");
    expect(panel()).toHaveTextContent("banned");
    expect(screen.getByRole("button", { name: "Delete pixels in area" })).toBeEnabled();
  });

  it("B-61: across the antimeridian it queries both sides and merges the painters", async () => {
    apiMock.getAreaPainters
      .mockResolvedValueOnce({ painters: [makeAreaPainter({ userId: 11, name: "Area Ann", count: 3 })] })
      .mockResolvedValueOnce({
        painters: [
          makeAreaPainter({ userId: 11, name: "Area Ann", count: 4 }),
          makeAreaPainter({ userId: 13, name: "West Wes", count: 2 }),
        ],
      });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, { globalX: 10, globalY: 100 });
    clickAt(map, { globalX: WORLD_PIXELS - 10, globalY: 109 });
    expect(apiMock.getAreaPainters.mock.calls).toEqual([
      ["s0", WORLD_PIXELS - 10, 100, WORLD_PIXELS - 1, 109],
      ["s0", 0, 100, 10, 109],
    ]);
    await screen.findByText("West Wes");
    expect(panel()).toHaveTextContent("7 px");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("B-61: across the antimeridian a clear runs once per side and adds up", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    apiMock.clearPixelArea
      .mockResolvedValueOnce({ cleared: 5, batchId: "b1", tiles: 1 })
      .mockResolvedValueOnce({ cleared: 6, batchId: "b2", tiles: 1 });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, { globalX: 10, globalY: 100 });
    clickAt(map, { globalX: WORLD_PIXELS - 10, globalY: 109 });
    await screen.findAllByText("Area Ann");
    await user.click(screen.getByRole("button", { name: "Delete pixels in area" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete pixels in area" }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Area cleared. 11 px moved to the recycle bin."),
    );
    expect(apiMock.clearPixelArea.mock.calls).toEqual([
      ["s0", WORLD_PIXELS - 10, 100, WORLD_PIXELS - 1, 109, undefined],
      ["s0", 0, 100, 10, 109, undefined],
    ]);
  });

  it("shows the empty message and keeps deletion disabled when nobody painted here", async () => {
    apiMock.getAreaPainters.mockResolvedValue({ painters: [] });
    activateAsStaff("admin");
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    expect(await screen.findByText("No painted pixels in this area.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete pixels in area" })).toBeDisabled();
  });

  it("says a failed painter lookup failed, not that the area is empty, and retries", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ painters: PAINTERS });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    expect(await screen.findByText("Painters did not load.")).toBeInTheDocument();
    expect(screen.queryByText("No painted pixels in this area.")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete pixels in area" })).toBeDisabled();
    expect(toastMock.error).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Area Ann")).toBeInTheDocument();
  });

  it("says an area over the server's limit is too large, without asking the server", () => {
    activateAsStaff("admin");
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, { globalX: 2500, globalY: 3500 });
    expect(screen.getByText("Too large to list painters. Select 1,000,000 pixels or fewer.")).toBeInTheDocument();
    expect(screen.queryByText("No painted pixels in this area.")).toBeNull();
    expect(apiMock.getAreaPainters).not.toHaveBeenCalled();
    expect(apiMock.getAreaPixels).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete pixels in area" })).toBeDisabled();
  });

  it("re-queries when the corners change and ignores a stale response", async () => {
    const slow = deferred<{ painters: AreaPainter[] }>();
    apiMock.getAreaPainters.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ painters: [PAINTERS[0]] });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    clickAt(map, { globalX: 10, globalY: 10 });
    clickAt(map, { globalX: 20, globalY: 20 });
    expect(apiMock.getAreaPainters).toHaveBeenCalledTimes(2);
    expect(apiMock.getAreaPainters).toHaveBeenLastCalledWith("s0", 10, 10, 20, 20);
    await screen.findByText("Area Ann");
    await act(async () => slow.resolve({ painters: PAINTERS }));
    expect(screen.queryByText("Banned Ben")).toBeNull();
  });

  it("updates the button label and confirm copy as painters are deselected", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    await screen.findByText("Area Ann");
    await user.click(screen.getByRole("checkbox", { name: /Banned Ben/ }));
    const button = screen.getByRole("button", { name: "Delete 1 painters' pixels" });
    expect(button).toHaveAttribute("title", "Delete pixels in area");
    await user.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete pixels in this area (1234 px)?");
    expect(dialog).toHaveTextContent(
      "Only the pixels painted by the 1 selected user(s) (1234 px) move to the moderation recycle bin. Other painters' pixels stay.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("checkbox", { name: /Area Ann/ }));
    expect(screen.getByRole("button", { name: "Delete 0 painters' pixels" })).toBeDisabled();
  });

  it("clears the whole area (no user filter) when every painter is selected", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    apiMock.clearPixelArea.mockResolvedValue({ cleared: 3234, batchId: "b1", tiles: 4 });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    await screen.findByText("Area Ann");
    await user.click(screen.getByRole("button", { name: "Delete pixels in area" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete pixels in this area (3234 px)?");
    expect(dialog).toHaveTextContent("Every painted pixel inside the measured rectangle (901 × 901 px)");
    await user.click(within(dialog).getByRole("button", { name: "Delete pixels in area" }));
    expect(apiMock.clearPixelArea).toHaveBeenCalledWith("s0", 1000, 2000, 1900, 2900, undefined);
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Area cleared. 3234 px moved to the recycle bin."),
    );
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledTimes(1);
    expect(useMapUi.getState().measureA).toBeNull();
    expect(useMapUi.getState().measureB).toBeNull();
    expect(useMapUi.getState().measureActive).toBe(true);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("passes the selected user ids when only some painters are selected", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    apiMock.clearPixelArea.mockResolvedValue({ cleared: 2000, batchId: "b2", tiles: 1 });
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    await screen.findByText("Area Ann");
    await user.click(screen.getByRole("checkbox", { name: /Area Ann/ }));
    await user.click(screen.getByRole("button", { name: "Delete 1 painters' pixels" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete pixels in area" }));
    expect(apiMock.clearPixelArea).toHaveBeenCalledWith("s0", 1000, 2000, 1900, 2900, [12]);
  });

  it("toasts and keeps the measurement when the clear fails", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    apiMock.clearPixelArea.mockRejectedValue(new Error("no"));
    activateAsStaff();
    render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    await screen.findByText("Area Ann");
    await user.click(screen.getByRole("button", { name: "Delete pixels in area" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete pixels in area" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Area clear failed. Retry."));
    expect(mapContext.refreshPixelTiles).not.toHaveBeenCalled();
    expect(useMapUi.getState().measureB).toEqual(B);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});

describe("MeasureTool staff outline", () => {
  const OUTLINE = "openplace-area-outline";
  const PAINTERS: AreaPainter[] = [
    makeAreaPainter({ userId: 11, name: "Area Ann", count: 2 }),
    makeAreaPainter({ userId: 12, name: "Banned Ben", count: 3, banned: true }),
  ];
  /** Offsets from corner A (1000, 2000). */
  const PIXELS = {
    painters: [
      { userId: 12, xy: [0, 0, 1, 0, 5, 5] },
      { userId: 11, xy: [2, 0, 300, 7] },
    ],
    count: 5,
    truncated: false,
  };

  /** The outline layer the tool put on the map. */
  function outline(): AreaOutlineLayer {
    const call = map.addLayer.mock.calls.filter(([spec]) => spec.id === OUTLINE).at(-1);
    return call![0] as unknown as AreaOutlineLayer;
  }
  /** World pixels the layer marks, as "x,y". */
  function marked(): string[] {
    const out: string[] = [];
    for (const chunk of outline().levels[0]!.chunks.values()) {
      for (let i = 0; i < CHUNK * CHUNK; i++) {
        if (chunk.data[i * 2 + 1]) out.push(`${chunk.originX + (i % CHUNK)},${chunk.originY + Math.floor(i / CHUNK)}`);
      }
    }
    return out.sort();
  }

  async function open(role: "moderator" | "admin" = "moderator") {
    signIn(makeUserWithRole(role));
    activate();
    const view = render(<MeasureTool />);
    clickAt(map, A);
    clickAt(map, B);
    await screen.findByText("Area Ann");
    return view;
  }

  beforeEach(() => {
    window.sessionStorage.clear();
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    apiMock.getAreaPixels.mockResolvedValue(PIXELS);
  });

  it("asks for the pixels of every painter and marks them, the switch on", async () => {
    await open();
    expect(screen.getByRole("switch", { name: "Outline their pixels" })).toBeChecked();
    await waitFor(() => expect(marked()).toHaveLength(5));
    // Most pixels first.
    expect(apiMock.getAreaPixels.mock.calls).toEqual([["s0", 1000, 2000, 1900, 2900, [12, 11]]]);
    expect(marked()).toEqual(["1000,2000", "1001,2000", "1002,2000", "1005,2005", "1300,2007"]);
    expect(map.triggerRepaint).toHaveBeenCalled();
  });

  it("unticking a painter leaves exactly the other one's pixels, without a new request", async () => {
    const user = userEvent.setup();
    await open();
    await waitFor(() => expect(marked()).toHaveLength(5));
    await user.click(screen.getByRole("checkbox", { name: /Banned Ben/ }));
    expect(marked()).toEqual(["1002,2000", "1300,2007"]);
    await user.click(screen.getByRole("checkbox", { name: /Area Ann/ }));
    expect(marked()).toEqual([]);
    await user.click(screen.getByRole("checkbox", { name: /Banned Ben/ }));
    expect(marked()).toEqual(["1000,2000", "1001,2000", "1005,2005"]);
    expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(1);
  });

  it("the switch takes the outline off the map and is remembered for the session", async () => {
    const user = userEvent.setup();
    const view = await open();
    await waitFor(() => expect(marked()).toHaveLength(5));
    await user.click(screen.getByRole("switch", { name: "Outline their pixels" }));
    expect(screen.getByRole("switch", { name: "Outline their pixels" })).not.toBeChecked();
    expect(map.layers.has(OUTLINE)).toBe(false);
    // Off: a new rectangle asks for painters only.
    clickAt(map, { globalX: 10, globalY: 10 });
    clickAt(map, { globalX: 20, globalY: 20 });
    await waitFor(() => expect(apiMock.getAreaPainters).toHaveBeenCalledTimes(2));
    expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(1);
    view.unmount();
    render(<MeasureTool />);
    await screen.findByText("Area Ann");
    expect(screen.getByRole("switch", { name: "Outline their pixels" })).not.toBeChecked();
    expect(map.layers.has(OUTLINE)).toBe(false);
    // On again: the pixels are fetched and marked.
    await user.click(screen.getByRole("switch", { name: "Outline their pixels" }));
    await waitFor(() => expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(2));
    expect(map.layers.has(OUTLINE)).toBe(true);
  });

  it("says when the server cut the outline short, and asks again for the painters left ticked", async () => {
    const user = userEvent.setup();
    apiMock.getAreaPixels
      .mockResolvedValueOnce({ painters: [{ userId: 12, xy: [0, 0, 1, 0] }], count: 250_000, truncated: true })
      .mockResolvedValueOnce({ painters: [{ userId: 11, xy: [2, 0, 300, 7] }], count: 2, truncated: false });
    await open();
    expect(await screen.findByText("Outline covers the first 250,000 pixels. Select a smaller area.")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /Banned Ben/ }));
    await waitFor(() => expect(marked()).toEqual(["1002,2000", "1300,2007"]));
    expect(apiMock.getAreaPixels).toHaveBeenLastCalledWith("s0", 1000, 2000, 1900, 2900, [11]);
    expect(screen.queryByText(/Outline covers/)).toBeNull();
  });

  it("shows the cut line with the painter list when the ticked painters hold more than one answer carries", async () => {
    apiMock.getAreaPainters.mockResolvedValue({ painters: [makeAreaPainter({ userId: 11, name: "Area Ann", count: 300_000 })] });
    const slow = deferred<typeof PIXELS>();
    apiMock.getAreaPixels.mockReturnValue(slow.promise);
    await open();
    expect(screen.getByText("Outline covers the first 250,000 pixels. Select a smaller area.")).toBeInTheDocument();
  });

  it("a failed request leaves the tool working, with one quiet line in place of the label", async () => {
    apiMock.getAreaPixels.mockRejectedValue(new Error("down"));
    await open();
    expect(await screen.findByText("Outline did not load")).toBeInTheDocument();
    expect(screen.queryByText("Outline their pixels")).toBeNull();
    expect(screen.getByRole("switch", { name: "Outline their pixels" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Delete pixels in area" })).toBeEnabled();
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(1);
  });

  it("asks both sides of the antimeridian and places each answer from its own corner", async () => {
    apiMock.getAreaPixels
      .mockResolvedValueOnce({ painters: [{ userId: 11, xy: [9, 0] }], count: 1, truncated: false })
      .mockResolvedValueOnce({ painters: [{ userId: 12, xy: [3, 4] }], count: 1, truncated: false });
    signIn(makeUserWithRole("moderator"));
    activate();
    render(<MeasureTool />);
    clickAt(map, { globalX: 10, globalY: 100 });
    clickAt(map, { globalX: WORLD_PIXELS - 10, globalY: 109 });
    await waitFor(() => expect(marked()).toHaveLength(2));
    expect(apiMock.getAreaPixels.mock.calls).toEqual([
      ["s0", WORLD_PIXELS - 10, 100, WORLD_PIXELS - 1, 109, [12, 11]],
      ["s0", 0, 100, 10, 109, [12, 11]],
    ]);
    expect(marked()).toEqual([`${WORLD_PIXELS - 1},100`, "3,104"].sort());
  });

  it("sits under the paint preview, comes back after a style swap and leaves with the tool", async () => {
    map.layers.set("openplace-paint-queue-canvas-fill", { id: "openplace-paint-queue-canvas-fill" });
    await open();
    expect(map.addLayer.mock.calls.filter(([spec]) => spec.id === OUTLINE).at(-1)![1]).toBe("openplace-paint-queue-canvas-fill");
    await waitFor(() => expect(marked()).toHaveLength(5));
    const first = outline();
    act(() => map.resetStyle());
    expect(map.layers.has(OUTLINE)).toBe(true);
    expect(outline()).toBe(first);
    expect(marked()).toHaveLength(5);
    act(() => useMapUi.getState().setMeasureActive(false));
    expect(map.layers.has(OUTLINE)).toBe(false);
    expect(map.removeLayer).toHaveBeenCalledWith(OUTLINE);
  });

  it("fetches the pixels again with every new painter list", async () => {
    await open();
    await waitFor(() => expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(1));
    clickAt(map, A);
    clickAt(map, B);
    await waitFor(() => expect(apiMock.getAreaPixels).toHaveBeenCalledTimes(2));
  });
});
