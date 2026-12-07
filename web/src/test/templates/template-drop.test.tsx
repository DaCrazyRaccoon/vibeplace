/**
 * templates/TemplateDrop.tsx: an image file dropped on the page becomes a
 * template where it landed. The store is the real one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("../components/helpers/ui-mocks")).sonnerModule());
vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const { mapModule } = await import("../components/helpers/map-mock");
  return { ...queue, ...mapModule() };
});
const imageFromFile = vi.hoisted(() => vi.fn<(file: Blob) => Promise<{ image: string; w: number; h: number }>>());
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  imageFromFile,
}));

import { lngLatToGlobalPixel } from "@/game/coords";
import { useTemplates } from "@/templates/store";
import { TemplateDrop } from "@/templates/TemplateDrop";
import { resetApiMock } from "../components/helpers/api-mock";
import { createFakeMap, resetMapContext } from "../components/helpers/map-mock";
import { resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { PNG, seedTemplates } from "./helpers";

const state = () => useTemplates.getState();
const drag = (files: File[], types = ["Files"]) => ({ dataTransfer: { types, files, dropEffect: "none" } });
const sprite = () => new File(["x"], "Knight.aseprite", { type: "" });

beforeEach(async () => {
  resetApiMock();
  resetToastMock();
  imageFromFile.mockReset();
  imageFromFile.mockResolvedValue({ image: PNG, w: 40, h: 20 });
  const map = createFakeMap();
  const container = document.createElement("div");
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
  (map as unknown as { getContainer: () => HTMLElement }).getContainer = () => container;
  resetMapContext(map);
  await seedTemplates([]);
});

describe("TemplateDrop", () => {
  it("shows the hint while a file is dragged over the page, and not for dragged text", () => {
    render(<TemplateDrop />);
    fireEvent.dragEnter(window, drag([], ["text/plain"]));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.dragEnter(window, drag([]));
    expect(screen.getByRole("status")).toHaveTextContent("Drop to add a template");
    fireEvent.dragLeave(window, drag([]));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a dropped Aseprite file becomes a template centred where it landed, in placement", async () => {
    render(<TemplateDrop />);
    const file = sprite();
    fireEvent.dragEnter(window, drag([file]));
    // jsdom's drag events carry no pointer position.
    const drop = createEvent.drop(window, drag([file]));
    Object.defineProperties(drop, { clientX: { value: 10 }, clientY: { value: 20 } });
    fireEvent(window, drop);
    expect(imageFromFile).toHaveBeenCalledWith(file);
    await waitFor(() => expect(state().templates).toHaveLength(1));
    // The fake map unprojects (x, y) to (lng x, lat y).
    const at = lngLatToGlobalPixel(10, 20);
    expect(state().templates[0]).toMatchObject({ name: "Knight", gx: Math.round(at.globalX - 20), gy: Math.round(at.globalY - 10), w: 40, h: 20 });
    expect(state().placing).toMatchObject({ id: state().templates[0]!.id, isNew: true });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("takes the first image among the dropped files", async () => {
    render(<TemplateDrop />);
    const gif = new File(["g"], "Loop.gif", { type: "image/gif" });
    fireEvent.drop(window, drag([new File(["t"], "notes.txt", { type: "text/plain" }), gif]));
    expect(imageFromFile).toHaveBeenCalledWith(gif);
    await waitFor(() => expect(state().templates).toHaveLength(1));
  });

  it("says so when nothing dropped is an image", () => {
    render(<TemplateDrop />);
    fireEvent.drop(window, drag([new File(["t"], "notes.txt", { type: "text/plain" })]));
    expect(imageFromFile).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("That file is not an image the game can read.");
  });

  it("with the image editor open, the picture goes to the editor", () => {
    act(() => state().openEditor());
    render(<TemplateDrop />);
    const file = sprite();
    fireEvent.dragEnter(window, drag([file]));
    expect(screen.getByRole("status")).toHaveTextContent("Drop to load into the editor");
    fireEvent.drop(window, drag([file]));
    expect(imageFromFile).not.toHaveBeenCalled();
    expect(state().editing).toMatchObject({ id: null, file });
    expect(state().templates).toHaveLength(0);
  });

  it("waits for the template being placed", async () => {
    act(() => state().startPlacing(state().add({ name: "Castle", image: PNG, naturalW: 4, naturalH: 4 }).id));
    expect(state().placing).not.toBeNull();
    render(<TemplateDrop />);
    fireEvent.drop(window, drag([sprite()]));
    expect(imageFromFile).not.toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledWith("Finish placing the current template first.");
  });
});
