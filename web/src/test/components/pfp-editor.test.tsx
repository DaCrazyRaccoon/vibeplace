import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, createEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PFP_SIZE, PfpEditor } from "@/components/profile/PfpEditor";
import {
  installCanvasStub,
  installCreateImageBitmap,
  installImageData,
  installPointerPolyfills,
  type FakeBitmap,
} from "./helpers/dom";

installPointerPolyfills();
installImageData();

const DISPLAY_PX = 256;
const FILE = new File(["img"], "photo.png", { type: "image/png" });

let canvasState: ReturnType<typeof installCanvasStub>;
let bitmapState: ReturnType<typeof installCreateImageBitmap>;


/** Last drawImage call that drew the imported bitmap onto the 32×32 compose canvas. */
function lastBitmapDraw(): unknown[] | undefined {
  for (let i = canvasState.contexts.length - 1; i >= 0; i--) {
    const ctx = canvasState.contexts[i];
    if (ctx.canvas.width !== PFP_SIZE) continue;
    const calls = ctx.drawImage.mock.calls.filter((c) => (c[0] as FakeBitmap | undefined)?.close !== undefined);
    if (calls.length) return calls.at(-1);
  }
  return undefined;
}

/** Last ImageData pushed into the paint overlay. */
function lastPaintLayer(): ImageData | undefined {
  for (let i = canvasState.contexts.length - 1; i >= 0; i--) {
    const ctx = canvasState.contexts[i];
    if (ctx.putImageData.mock.calls.length) return ctx.putImageData.mock.calls.at(-1)![0] as ImageData;
  }
  return undefined;
}

function pixel(layer: ImageData, x: number, y: number) {
  const i = (y * PFP_SIZE + x) * 4;
  return [layer.data[i], layer.data[i + 1], layer.data[i + 2], layer.data[i + 3]];
}

const editorCanvas = () => document.querySelector<HTMLCanvasElement>(`canvas[width="${DISPLAY_PX}"]`)!;

function renderEditor(props: Partial<React.ComponentProps<typeof PfpEditor>> = {}) {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const view = render(
    <PfpEditor open file={null} price="20,000" busy={false} onCancel={onCancel} onConfirm={onConfirm} {...props} />,
  );
  return { ...view, onCancel, onConfirm };
}

async function renderWithImage(size = { width: 64, height: 32 }) {
  bitmapState = installCreateImageBitmap(size);
  const result = renderEditor({ file: FILE });
  await waitFor(() => expect(screen.getByRole("button", { name: "Move image (drag; scroll to zoom)" })).toBeEnabled());
  // The redraw runs in a passive effect after that commit; under load it can
  // land after the button check, so wait for the first draw of the image too.
  await waitFor(() => expect(lastBitmapDraw()).toBeDefined());
  return result;
}

const tool = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  canvasState = installCanvasStub();
  bitmapState = installCreateImageBitmap();
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(
    () =>
      ({ left: 0, top: 0, width: DISPLAY_PX, height: DISPLAY_PX, right: DISPLAY_PX, bottom: DISPLAY_PX, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
  );
});

describe("PfpEditor blank canvas", () => {
  it("renders nothing while closed", () => {
    renderEditor({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts on the paint tool with image controls disabled and the price in the confirm label", () => {
    renderEditor();
    expect(screen.getByRole("dialog", { name: "Profile picture editor" })).toBeInTheDocument();
    expect(tool("Paint pixels")).toHaveAttribute("aria-pressed", "true");
    expect(tool("Move image (drag; scroll to zoom)")).toBeDisabled();
    expect(tool("Erase painted pixels")).toBeEnabled();
    expect(tool("Zoom image in")).toBeDisabled();
    expect(tool("Zoom image out")).toBeDisabled();
    expect(tool("Reset image position")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm & pay 20,000 droplets" })).toBeEnabled();
    expect(bitmapState.fn).not.toHaveBeenCalled();
    expect(lastBitmapDraw()).toBeUndefined();
  });

  it("disables both footer buttons and shows the uploading label while busy", () => {
    renderEditor({ busy: true });
    expect(screen.getByRole("button", { name: "Uploading…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("paints the cell under the pointer with the default red and erases it again", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(pixel(lastPaintLayer()!, 1, 2)).toEqual([237, 28, 36, 255]);
    fireEvent.click(tool("Erase painted pixels"));
    expect(tool("Erase painted pixels")).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    // The eraser only clears the alpha byte — the RGB bytes stay behind.
    expect(pixel(lastPaintLayer()!, 1, 2)).toEqual([237, 28, 36, 0]);
  });

  it("paints continuously while dragging and stops after pointer up", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 8, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 16, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 24, clientY: 0, pointerId: 1 });
    const layer = lastPaintLayer()!;
    expect(pixel(layer, 0, 0)[3]).toBe(255);
    expect(pixel(layer, 1, 0)[3]).toBe(255);
    expect(pixel(layer, 2, 0)[3]).toBe(255);
    expect(pixel(layer, 3, 0)[3]).toBe(0);
  });

  it("ignores cells outside the 32×32 grid", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    const layer = lastPaintLayer()!;
    expect(Array.from(layer.data).every((v) => v === 0)).toBe(true);
  });

  it("selects a swatch, marks it and switches back to painting from the eraser", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: "Red" })).toHaveClass("ring-primary");
    expect(screen.queryByRole("button", { name: "Transparent" })).toBeNull();
    fireEvent.click(tool("Erase painted pixels"));
    expect(screen.getByRole("button", { name: "Red" })).not.toHaveClass("ring-primary");
    fireEvent.click(screen.getByRole("button", { name: "White" }));
    expect(tool("Paint pixels")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "White" })).toHaveClass("ring-primary");
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 0, clientY: 0, pointerId: 1 });
    expect(pixel(lastPaintLayer()!, 0, 0)).toEqual([255, 255, 255, 255]);
  });

  it("wheel does nothing without an image", () => {
    renderEditor();
    fireEvent.wheel(editorCanvas(), { deltaY: -100 });
    expect(lastBitmapDraw()).toBeUndefined();
  });
});

describe("PfpEditor redraw cost (audit P-54)", () => {
  const editorContext = () => canvasState.contexts.find((ctx) => ctx.canvas === editorCanvas())!;

  it("a move inside an already painted cell changes nothing: no redraw", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    const draws = editorContext().drawImage.mock.calls.length;
    // Still cell (1, 2), same colour.
    fireEvent.pointerMove(canvas, { clientX: 13, clientY: 21, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 15, clientY: 23, pointerId: 1 });
    expect(editorContext().drawImage.mock.calls.length).toBe(draws);
    // The next cell paints and redraws.
    fireEvent.pointerMove(canvas, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(editorContext().drawImage.mock.calls.length).toBeGreaterThan(draws);
    expect(pixel(lastPaintLayer()!, 2, 2)).toEqual([237, 28, 36, 255]);
  });

  it("erasing an empty cell is a no-op too", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.click(tool("Erase painted pixels"));
    const draws = editorContext().drawImage.mock.calls.length;
    // Cell (5, 5) holds no paint.
    fireEvent.pointerDown(canvas, { clientX: 44, clientY: 44, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(editorContext().drawImage.mock.calls.length).toBe(draws);
    // Cell (1, 2) does: erasing it redraws.
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(editorContext().drawImage.mock.calls.length).toBeGreaterThan(draws);
  });

  it("draws the checkerboard as one pre-rendered blit, not 1,024 cells per redraw", () => {
    renderEditor();
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 12, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    const ctx = editorContext();
    expect(ctx.fillRect).not.toHaveBeenCalled();
    const blits = ctx.drawImage.mock.calls.filter(
      ([source, x, y, w]) => (source as HTMLCanvasElement).width === DISPLAY_PX && x === 0 && y === 0 && w === undefined,
    );
    // One checkerboard blit per redraw (two painted cells).
    expect(blits.length).toBeGreaterThanOrEqual(2);
  });
});

describe("PfpEditor with an imported image", () => {
  it("decodes the file and opens on the move tool with a covering fit", async () => {
    await renderWithImage({ width: 64, height: 32 });
    expect(bitmapState.fn).toHaveBeenCalledWith(FILE);
    expect(tool("Move image (drag; scroll to zoom)")).toHaveAttribute("aria-pressed", "true");
    expect(tool("Zoom image in")).toBeEnabled();
    // fit = max(32/64, 32/32) = 1 → drawn at (16 - 32, 16 - 16, 64, 32)
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], -16, 0, 64, 32]);
    const ctx = canvasState.contexts.find((c) => c.drawImage.mock.calls.some((call) => call[0] === bitmapState.bitmaps[0]))!;
    expect(ctx.imageSmoothingEnabled).toBe(true);
    expect(ctx.imageSmoothingQuality).toBe("high");
  });

  it("uses the larger ratio for portrait images", async () => {
    await renderWithImage({ width: 16, height: 64 });
    // fit = max(2, 0.5) = 2 → 32×128 drawn at (0, 16 - 64)
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], 0, -48, 32, 128]);
  });

  it("zooms in and out by 15 % around the centre", async () => {
    await renderWithImage({ width: 64, height: 32 });
    fireEvent.click(tool("Zoom image in"));
    let [, x, y, w, h] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(64 * 1.15, 6);
    expect(h).toBeCloseTo(32 * 1.15, 6);
    expect(x).toBeCloseTo(16 - (64 * 1.15) / 2, 6);
    expect(y).toBeCloseTo(16 - (32 * 1.15) / 2, 6);
    fireEvent.click(tool("Zoom image out"));
    [, x, y, w, h] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(64, 6);
    expect(h).toBeCloseTo(32, 6);
    expect(x).toBeCloseTo(-16, 6);
    expect(y).toBeCloseTo(0, 6);
  });

  // Every click re-composes the canvas (jsdom is slow here) — keep the step
  // counts minimal and give these two a generous budget.
  it("caps the zoom at 40×", async () => {
    // fit = max(32/8, 32/8) = 4 → 4 × 1.15^16 ≈ 37.4, the 17th step passes 40.
    await renderWithImage({ width: 8, height: 8 });
    for (let i = 0; i < 17; i++) fireEvent.click(tool("Zoom image in"));
    const [, , , w] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(8 * 40, 6);
  }, 20_000);

  it("floors the zoom at 0.05 for images whose fit scale is above it", async () => {
    // fit = 1 → floor = min(0.05, 1 / 2) = 0.05; 1 / 1.15^22 ≈ 0.046 is below it.
    await renderWithImage({ width: 64, height: 32 });
    for (let i = 0; i < 22; i++) fireEvent.click(tool("Zoom image out"));
    const [, , , w] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(64 * 0.05, 6);
  }, 20_000);

  it("lets a huge image zoom below 0.05 (floor is half the fit scale)", async () => {
    await renderWithImage({ width: 3200, height: 3200 });
    // fit = 0.01 → floor = min(0.05, 0.005) = 0.005; 0.01 / 1.15^5 is already below it.
    for (let i = 0; i < 8; i++) fireEvent.click(tool("Zoom image out"));
    const [, , , w] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(3200 * 0.005, 6);
  }, 20_000);

  it("wheel zooms by 10 % per notch", async () => {
    await renderWithImage({ width: 64, height: 32 });
    fireEvent.wheel(editorCanvas(), { deltaY: -100 });
    let [, , , w] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(64 * 1.1, 6);
    fireEvent.wheel(editorCanvas(), { deltaY: 100 });
    [, , , w] = lastBitmapDraw() as number[];
    expect(w).toBeCloseTo(64, 6);
  });

  it("wheel zoom prevents the dialog from scrolling (non-passive listener, Batch 4, F3-13)", async () => {
    await renderWithImage({ width: 64, height: 32 });
    const event = createEvent.wheel(editorCanvas(), { deltaY: -100 });
    fireEvent(editorCanvas(), event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("drags the image with the move tool in canvas cells and stops after pointer up", async () => {
    await renderWithImage({ width: 64, height: 32 });
    const canvas = editorCanvas();
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 116, clientY: 108, pointerId: 1 });
    // 8 display px per cell → +2 cells right, +1 cell down
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], -14, 1, 64, 32]);
    fireEvent.pointerMove(canvas, { clientX: 124, clientY: 108, pointerId: 1 });
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], -13, 1, 64, 32]);
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 200, pointerId: 1 });
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], -13, 1, 64, 32]);
    expect(lastPaintLayer() && Array.from(lastPaintLayer()!.data).every((v) => v === 0)).toBe(true);
  });

  it("reset restores the covering fit and zero offset", async () => {
    await renderWithImage({ width: 64, height: 32 });
    const canvas = editorCanvas();
    fireEvent.click(tool("Zoom image in"));
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 140, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.click(tool("Reset image position"));
    expect(lastBitmapDraw()).toEqual([bitmapState.bitmaps[0], -16, 0, 64, 32]);
  });

  it("paints on top of the image after switching tools", async () => {
    await renderWithImage();
    fireEvent.click(tool("Paint pixels"));
    fireEvent.pointerDown(editorCanvas(), { clientX: 0, clientY: 0, pointerId: 1 });
    expect(pixel(lastPaintLayer()!, 0, 0)).toEqual([237, 28, 36, 255]);
    expect(lastBitmapDraw()).toBeDefined();
  });

  it("keeps the move tool selected but disabled when decoding fails", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(() => Promise.reject(new Error("bad"))));
    renderEditor({ file: FILE });
    await act(async () => {});
    const move = tool("Move image (drag; scroll to zoom)");
    expect(move).toBeDisabled();
    expect(move).toHaveAttribute("aria-pressed", "true");
    expect(tool("Paint pixels")).toHaveAttribute("aria-pressed", "false");
  });

  it("closes the decoded ImageBitmap when it is replaced and on unmount (Batch 4)", async () => {
    const view = await renderWithImage();
    expect(bitmapState.bitmaps[0].close).not.toHaveBeenCalled();
    const replacement = new File(["y"], "b.png", { type: "image/png" });
    view.rerender(<PfpEditor open file={replacement} price="20,000" busy={false} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    await waitFor(() => expect(bitmapState.bitmaps).toHaveLength(2));
    await waitFor(() => expect(bitmapState.bitmaps[0].close).toHaveBeenCalledTimes(1));
    expect(bitmapState.bitmaps[1].close).not.toHaveBeenCalled();
    view.unmount();
    expect(bitmapState.bitmaps[1].close).toHaveBeenCalledTimes(1);
  });

});

describe("PfpEditor confirm and cancel", () => {
  it("exports the composed 32×32 canvas as a PNG blob", async () => {
    const { onConfirm } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Confirm & pay 20,000 droplets" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const blob = onConfirm.mock.calls[0][0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");
  });

  it("does not confirm when the canvas yields no blob", () => {
    canvasState.blob = null;
    const { onConfirm } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Confirm & pay 20,000 droplets" }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("cancels from the button and from Escape", async () => {
    const user = userEvent.setup();
    const { onCancel } = renderEditor();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
