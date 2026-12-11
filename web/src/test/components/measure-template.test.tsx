/** MeasureTool "Make template": the painted pixels of the rectangle become a template. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const raster = vi.hoisted(() => ({
  readCanvasRegion: vi.fn<(gx: number, gy: number, w: number, h: number) => Promise<Uint8ClampedArray>>(),
  paintRgba: vi.fn(),
  templatePng: vi.fn<() => string | null>(),
}));

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  ...raster,
}));

import { MeasureTool } from "@/components/map/MeasureTool";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTemplates } from "@/templates/store";
import { resetApiMock } from "./helpers/api-mock";
import { createFakeMap, resetMapContext } from "./helpers/map-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import { PNG, seedTemplates } from "../templates/helpers";

/** RGBA of w × h pixels, all unpainted but the ones listed. */
function canvas(w: number, h: number, painted: number[] = []): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (const p of painted) rgba.set([255, 0, 0, 255], p * 4);
  return rgba;
}

function measure(a: { globalX: number; globalY: number }, b: { globalX: number; globalY: number }) {
  useMapUi.setState({ measureActive: true, measureA: a, measureB: b });
  render(<MeasureTool />);
}

beforeEach(async () => {
  resetStores();
  resetApiMock();
  resetToastMock();
  resetMapContext(createFakeMap());
  // Signed out: templates stay on this device, so no account sync starts.
  signIn(null);
  await seedTemplates([]);
  raster.readCanvasRegion.mockReset();
  raster.paintRgba.mockReset();
  raster.templatePng.mockReset().mockReturnValue(PNG);
});

describe("MeasureTool Download PNG", () => {
  /** What the browser was handed: jsdom has neither canvas.toBlob nor object URLs. */
  let saved: { name: string; href: string }[];
  let blobs: Blob[];
  let toBlob: ReturnType<typeof vi.fn<(done: (blob: Blob | null) => void, type?: string) => void>>;

  beforeEach(() => {
    saved = [];
    blobs = [];
    toBlob = vi.fn((done: (blob: Blob | null) => void) => done(new Blob(["png"], { type: "image/png" })));
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(toBlob as never);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => `blob:test/${blobs.push(blob)}`, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.href });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is an icon button with a name and a tooltip, beside the other actions", () => {
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    const button = screen.getByRole("button", { name: "Download PNG" });
    expect(button).toHaveAttribute("title", "Download PNG");
    expect(button).toBeEnabled();
    expect(button.parentElement).toContainElement(screen.getByRole("button", { name: "Make template" }));
  });

  it("saves the rectangle as a PNG at its own size, named by its corner and size", async () => {
    const user = userEvent.setup();
    const rgba = canvas(120, 80, [7]);
    raster.readCanvasRegion.mockResolvedValue(rgba);
    measure({ globalX: 1353, globalY: 5757 }, { globalX: 1234, globalY: 5678 });
    await user.click(screen.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(raster.readCanvasRegion).toHaveBeenCalledWith(1234, 5678, 120, 80);
    // One image pixel per canvas pixel, the pixels as read: unpainted ones stay transparent.
    expect(raster.paintRgba).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), rgba, 120, 80);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/png");
    expect(saved[0]).toEqual({ name: "area-1234-5678-120x80.png", href: "blob:test/1" });
    expect(blobs[0]!.type).toBe("image/png");
    expect(toastMock.success).toHaveBeenCalledWith("Saved area-1234-5678-120x80.png.");
    // The selection stays, and no template is made.
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(useTemplates.getState().templates).toHaveLength(0);
  });

  it("is busy while the canvas is read, then free again", async () => {
    const user = userEvent.setup();
    let release!: (rgba: Uint8ClampedArray) => void;
    raster.readCanvasRegion.mockReturnValue(new Promise((resolve) => (release = resolve)));
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    const button = screen.getByRole("button", { name: "Download PNG" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    release(canvas(3, 3, [0]));
    await waitFor(() => expect(button).toBeEnabled());
    expect(saved).toHaveLength(1);
  });

  it("says an area over the size limit is too large, without reading the canvas", async () => {
    const user = userEvent.setup();
    measure({ globalX: 0, globalY: 0 }, { globalX: 4000, globalY: 10 });
    await user.click(screen.getByRole("button", { name: "Download PNG" }));
    expect(toastMock.error).toHaveBeenCalledWith("That area is too large to download. The limit is 4,000 pixels a side and 4 million in all.");
    expect(raster.readCanvasRegion).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("says so when nothing is painted there, and saves nothing", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(3, 3));
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    await user.click(screen.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nothing is painted in that area."));
    expect(saved).toHaveLength(0);
  });

  it("says the canvas could not be read when the read or the picture fails", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockRejectedValueOnce(new Error("offline"));
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    const button = screen.getByRole("button", { name: "Download PNG" });
    await user.click(button);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't read the canvas. Try again in a moment."));
    await waitFor(() => expect(button).toBeEnabled());
    toastMock.error.mockClear();
    raster.readCanvasRegion.mockResolvedValue(canvas(3, 3, [0]));
    toBlob.mockImplementation((done) => done(null));
    await user.click(button);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't read the canvas. Try again in a moment."));
    expect(saved).toHaveLength(0);
  });

  it("across the antimeridian it reads east of the edge, and the name has the west corner", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(6, 2, [0]));
    measure({ globalX: 2_047_997, globalY: 5 }, { globalX: 2, globalY: 6 });
    await user.click(screen.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(raster.readCanvasRegion).toHaveBeenCalledWith(2_047_997, 5, 6, 2);
    expect(saved[0]!.name).toBe("area-2047997-5-6x2.png");
  });
});

describe("MeasureTool Make template", () => {
  it("reads the rectangle and adds it as a template on the same place, named by its position", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(30, 20, [7]));
    measure({ globalX: 1_037_029, globalY: 704_010 }, { globalX: 1_037_000, globalY: 704_029 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(raster.readCanvasRegion).toHaveBeenCalledWith(1_037_000, 704_010, 30, 20);
    const [template] = useTemplates.getState().templates;
    expect(template).toMatchObject({ name: "Area [1037, 704] · 0, 10", image: PNG, gx: 1_037_000, gy: 704_010, w: 30, h: 20, naturalW: 30, naturalH: 20 });
    expect(toastMock.success).toHaveBeenCalledWith("Area [1037, 704] · 0, 10 added to your templates.");
    // The templates panel shows it, and the measure tool is gone.
    expect(useTemplates.getState()).toMatchObject({ panelOpen: true, expandedId: template!.id });
    expect(useMapUi.getState().measureActive).toBe(false);
  });

  it("says so when nothing is painted there, and adds nothing", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(3, 3));
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nothing is painted in that area."));
    expect(useTemplates.getState().templates).toHaveLength(0);
    expect(useMapUi.getState().measureActive).toBe(true);
  });

  it("refuses an area over the template size without reading the canvas", async () => {
    const user = userEvent.setup();
    measure({ globalX: 0, globalY: 0 }, { globalX: 4000, globalY: 10 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    expect(toastMock.error).toHaveBeenCalledWith("That area is too large for a template. The limit is 4,000 pixels a side and 4 million in all.");
    expect(raster.readCanvasRegion).not.toHaveBeenCalled();
  });

  it("refuses a picture whose file is over the limit", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(3, 3, [0]));
    raster.templatePng.mockReturnValue(null);
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("too large for a template")));
    expect(useTemplates.getState().templates).toHaveLength(0);
  });

  it("says the canvas could not be read when the read fails", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockRejectedValue(new Error("offline"));
    measure({ globalX: 10, globalY: 10 }, { globalX: 12, globalY: 12 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't read the canvas. Try again in a moment."));
  });

  it("across the antimeridian it reads east of the edge, where the canvas wraps", async () => {
    const user = userEvent.setup();
    raster.readCanvasRegion.mockResolvedValue(canvas(6, 2, [0]));
    measure({ globalX: 2_047_997, globalY: 5 }, { globalX: 2, globalY: 6 });
    await user.click(screen.getByRole("button", { name: "Make template" }));
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(raster.readCanvasRegion).toHaveBeenCalledWith(2_047_997, 5, 6, 2);
    expect(useTemplates.getState().templates[0]).toMatchObject({ gx: 2_047_997, w: 6, h: 2 });
  });
});
