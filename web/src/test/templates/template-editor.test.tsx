/**
 * templates/TemplateEditor.tsx: a picture becomes game colours and then a
 * template. The store and the conversion are the real ones; the canvas work
 * (raster.ts) is faked, since jsdom draws nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("../components/helpers/ui-mocks")).sonnerModule());
vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const { mapModule } = await import("../components/helpers/map-mock");
  return { ...queue, ...mapModule() };
});
const raster = vi.hoisted(() => ({
  editorSourceFromFile: vi.fn<(file: Blob) => Promise<HTMLCanvasElement>>(),
  editorSourceFromImage: vi.fn<(url: string) => Promise<HTMLCanvasElement>>(),
  turnedCanvas: vi.fn<(source: HTMLCanvasElement, turn: string) => HTMLCanvasElement>(),
  sampledRgba: vi.fn<(source: HTMLCanvasElement, w: number, h: number, smooth: boolean) => Uint8ClampedArray>(),
  paintRgba: vi.fn<(canvas: HTMLCanvasElement, rgba: Uint8ClampedArray, w: number, h: number) => void>(),
  templatePng: vi.fn<(canvas: HTMLCanvasElement) => string | null>(),
}));
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  ...raster,
}));

import { lngLatToGlobalPixel } from "@/game/coords";
import { indicesFromRgba } from "@/templates/progress";
import { ImageFileError } from "@/templates/raster";
import { useTemplates } from "@/templates/store";
import { TemplateEditor } from "@/templates/TemplateEditor";
import { resetApiMock } from "../components/helpers/api-mock";
import { installPointerPolyfills } from "../components/helpers/dom";
import { createFakeMap, resetMapContext } from "../components/helpers/map-mock";
import { resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { PNG, makeTemplate, seedTemplates, templateById } from "./helpers";

installPointerPolyfills();

const RESULT = "data:image/png;base64,RESULT";
const state = () => useTemplates.getState();
const canvasOf = (width: number, height: number) => Object.assign(document.createElement("canvas"), { width, height });
const picture = () => new File(["x"], "Sunset.jpg", { type: "image/jpeg" });
const dialog = () => screen.getByRole("dialog", { name: "Image editor" });
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
const field = (name: string) => within(dialog()).getByRole<HTMLInputElement>("textbox", { name });
const fileInput = () => dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
/** The last picture drawn as the result. */
const lastResult = () => raster.paintRgba.mock.calls.filter(([canvas]) => canvas.dataset.testid === "template-editor-after").at(-1)!;

async function openEditor(id?: string, templates: Parameters<typeof seedTemplates>[0] = []) {
  await seedTemplates(templates);
  render(<TemplateEditor />);
  // The picture a template brings is read inside the act.
  await act(async () => state().openEditor(id));
  return dialog();
}
async function choose(file = picture()) {
  fireEvent.change(fileInput(), { target: { files: [file] } });
  await waitFor(() => expect(field("Width").value).not.toBe(""));
}
const converted = (name: string) => waitFor(() => expect(button(name)).toBeEnabled());

beforeEach(() => {
  resetApiMock();
  resetToastMock();
  resetMapContext(createFakeMap({ center: { lng: 10, lat: 20 } }));
  raster.editorSourceFromFile.mockReset().mockResolvedValue(canvasOf(400, 200));
  raster.editorSourceFromImage.mockReset().mockResolvedValue(canvasOf(40, 20));
  raster.turnedCanvas.mockReset().mockImplementation((source, turn) => (turn === "left" || turn === "right" ? canvasOf(source.height, source.width) : canvasOf(source.width, source.height)));
  // A mid grey everywhere: between black and white.
  raster.sampledRgba.mockReset().mockImplementation((_source, w, h) => new Uint8ClampedArray(w * h * 4).fill(128).map((value, i) => (i % 4 === 3 ? 255 : value)));
  raster.paintRgba.mockReset();
  raster.templatePng.mockReset().mockReturnValue(RESULT);
});

describe("TemplateEditor", () => {
  it("opens empty, with nothing to add yet", async () => {
    await openEditor();
    expect(within(dialog()).getByText("No image yet")).toBeInTheDocument();
    expect(button("Choose image")).toBeEnabled();
    expect(within(dialog()).getByRole("combobox", { name: "Dither" })).toBeDisabled();
    expect(button("Add as template")).toBeDisabled();
    expect(button("Download")).toBeDisabled();
    expect(field("Width")).toBeDisabled();
    expect(within(dialog()).queryByRole("button", { name: "Replace image" })).toBeNull();
  });

  it("a chosen picture is converted and added as a template, centred on the map, in placement", async () => {
    const user = userEvent.setup();
    await openEditor();
    const file = picture();
    await choose(file);
    expect(raster.editorSourceFromFile).toHaveBeenCalledWith(file);
    expect(field("Width").value).toBe("400");
    expect(field("Height").value).toBe("200");
    await converted("Add as template");
    await user.click(button("Add as template"));

    expect(state().editing).toBeNull();
    const added = state().templates[0]!;
    const at = lngLatToGlobalPixel(10, 20);
    expect(added).toMatchObject({ name: "Sunset", image: RESULT, naturalW: 400, naturalH: 200, w: 400, h: 200, gx: Math.round(at.globalX - 200), gy: Math.round(at.globalY - 100) });
    expect(state().placing).toMatchObject({ id: added.id, isNew: true });
  });

  it("the result is made of the chosen colours only", async () => {
    const user = userEvent.setup();
    await openEditor();
    await choose();
    await user.selectOptions(within(dialog()).getByRole("combobox", { name: "Colour set" }), "Black and white");
    expect(within(dialog()).getByText("2 of 63")).toBeInTheDocument();
    await user.selectOptions(within(dialog()).getByRole("combobox", { name: "Dither" }), "Floyd-Steinberg");
    await converted("Add as template");
    const [, rgba] = lastResult();
    const used = new Set(indicesFromRgba(rgba));
    expect([...used].sort()).toEqual([1, 5]);
  });

  it("a hand-picked colour makes the set custom, and no colour at all stops the result", async () => {
    const user = userEvent.setup();
    await openEditor();
    await choose();
    await user.selectOptions(within(dialog()).getByRole("combobox", { name: "Colour set" }), "Black and white");
    await user.click(within(dialog()).getByRole("checkbox", { name: "Use Black" }));
    expect(within(dialog()).getByRole("combobox", { name: "Colour set" })).toHaveDisplayValue("Custom");
    await user.click(within(dialog()).getByRole("checkbox", { name: "Use White" }));
    expect(within(dialog()).getByText("Pick at least one colour.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Converting…")).toBeNull());
    expect(button("Add as template")).toBeDisabled();
  });

  it("a typed width keeps the picture's shape, unless told not to", async () => {
    const user = userEvent.setup();
    await openEditor();
    await choose();
    await user.clear(field("Width"));
    await user.type(field("Width"), "100{Enter}");
    expect(field("Height").value).toBe("50");
    await user.click(within(dialog()).getByRole("switch", { name: "Keep shape" }));
    await user.clear(field("Height"));
    await user.type(field("Height"), "80{Enter}");
    expect(field("Width").value).toBe("100");
    await user.click(button("Back to the picture's own size"));
    expect(field("Width").value).toBe("400");
    expect(field("Height").value).toBe("200");
  });

  it("a quarter turn swaps the sides; a flip keeps them", async () => {
    const user = userEvent.setup();
    await openEditor();
    await choose();
    await user.click(button("Rotate left"));
    expect(raster.turnedCanvas).toHaveBeenLastCalledWith(expect.anything(), "left");
    expect(field("Width").value).toBe("200");
    expect(field("Height").value).toBe("400");
    await user.click(button("Flip sideways"));
    expect(field("Width").value).toBe("200");
  });

  it("takes a pasted picture", async () => {
    await openEditor();
    const file = picture();
    fireEvent.paste(window, { clipboardData: { items: [{ type: "image/jpeg", getAsFile: () => file }], files: [] } });
    await waitFor(() => expect(raster.editorSourceFromFile).toHaveBeenCalledWith(file));
    await waitFor(() => expect(field("Width").value).toBe("400"));
  });

  it("takes a picture handed over while it is open", async () => {
    await openEditor();
    const file = picture();
    act(() => state().editFile(file));
    await waitFor(() => expect(raster.editorSourceFromFile).toHaveBeenCalledWith(file));
    await waitFor(() => expect(field("Width").value).toBe("400"));
  });

  it("says so when the file cannot be read, and stays ready for another", async () => {
    raster.editorSourceFromFile.mockRejectedValue(new ImageFileError("unreadable"));
    await openEditor();
    fireEvent.change(fileInput(), { target: { files: [picture()] } });
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("That file is not an image the game can read."));
    expect(button("Choose image")).toBeEnabled();
  });

  it("refuses a result too large for a template", async () => {
    const user = userEvent.setup();
    raster.templatePng.mockReturnValue(null);
    await openEditor();
    await choose();
    await converted("Add as template");
    await user.click(button("Add as template"));
    expect(toastMock.error).toHaveBeenCalledWith("The result is too large for a template. Make it smaller.");
    expect(state().templates).toHaveLength(0);
    expect(state().editing).not.toBeNull();
  });

  it("opened on a template, replaces its image after a confirmation and keeps its place", async () => {
    const user = userEvent.setup();
    await openEditor("t1", [makeTemplate({ id: "t1", name: "Castle", gx: 5000, gy: 6000 })]);
    await waitFor(() => expect(raster.editorSourceFromImage).toHaveBeenCalledWith(PNG));
    await waitFor(() => expect(field("Width").value).toBe("40"));
    await user.clear(field("Width"));
    await user.type(field("Width"), "20{Enter}");
    await converted("Replace image");
    await user.click(button("Replace image"));
    const confirm = screen.getByRole("alertdialog", { name: "Replace this template's image?" });
    expect(confirm).toHaveTextContent("Castle keeps its place and becomes 20 × 10.");
    await user.click(within(confirm).getByRole("button", { name: "Replace image" }));

    expect(templateById("t1")).toMatchObject({ image: RESULT, naturalW: 20, naturalH: 10, w: 20, h: 10, gx: 5000, gy: 6000, imageDirty: true });
    expect(state().templates).toHaveLength(1);
    expect(toastMock.success).toHaveBeenCalledWith("Image replaced.");
    expect(state().editing).toBeNull();
  });

  it("opened on a template, can add the result as a new one instead", async () => {
    const user = userEvent.setup();
    await openEditor("t1", [makeTemplate({ id: "t1", name: "Castle" })]);
    await converted("Add as new");
    await user.click(button("Add as new"));
    expect(state().templates).toHaveLength(2);
    expect(templateById("t1")!.image).toBe(PNG);
  });
});
