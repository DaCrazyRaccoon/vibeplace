/**
 * templates/TemplatePlacement.tsx: the box dragged on the map while a
 * template is placed, its corner handles and the bar with Done and Cancel.
 * The map is a fake whose project() is the identity, at a zoom where one
 * world pixel is two screen pixels.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("../components/helpers/map-mock")).mapModule());

import { WORLD_PIXELS, edgeLat, edgeLng } from "@/game/coords";
import { positionText } from "@/templates/model";
import { useTemplates } from "@/templates/store";
import { TemplatePlacement } from "@/templates/TemplatePlacement";
import { resetApiMock } from "../components/helpers/api-mock";
import { installPointerPolyfills } from "../components/helpers/dom";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { PNG, makeTemplate, seedTemplates, templateById } from "./helpers";

installPointerPolyfills();

/** Screen pixels per world pixel at the fake map's zoom. */
const SCALE = 2;
const ZOOM = Math.log2((SCALE * WORLD_PIXELS) / 512);
const GX = 1_024_000;
const GY = 1_024_000;

const state = () => useTemplates.getState();
const placing = () => state().placing!;
const box = () => screen.getByRole("group", { name: "Template, drag to move" });
const bar = () => screen.getByRole("group", { name: "Place template" });
const handle = (corner: string) => screen.getByRole("button", { name: `Resize from the ${corner} corner` });

let map: FakeMap;

/** A 40 × 20 template at (GX, GY) being placed. */
async function startPlacing(options: { isNew?: boolean; template?: Parameters<typeof makeTemplate>[0] } = {}) {
  await seedTemplates([makeTemplate({ gx: GX, gy: GY, w: 40, h: 20, ...options.template })]);
  act(() => state().startPlacing("t1", options.isNew ?? false));
}

/** Press on `target`, move by (dx, dy) screen pixels, release. */
function drag(target: Element, dx: number, dy: number, init: { shiftKey?: boolean; release?: boolean } = {}) {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: 300, clientY: 200 });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 300 + dx, clientY: 200 + dy, shiftKey: init.shiftKey ?? false });
  if (init.release !== false) fireEvent.pointerUp(target, { pointerId: 1, clientX: 300 + dx, clientY: 200 + dy });
}

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

beforeEach(() => {
  resetApiMock();
  map = createFakeMap({ zoom: ZOOM, center: { lng: 0, lat: 0 } });
  resetMapContext(map);
  setWidth(1024);
});

describe("TemplatePlacement visibility", () => {
  it("renders nothing while no template is placed", async () => {
    await seedTemplates([makeTemplate()]);
    const { container } = render(<TemplatePlacement />);
    expect(container).toBeEmptyDOMElement();
    expect(map.on).not.toHaveBeenCalled();
  });

  it("renders nothing without a map", async () => {
    resetMapContext(null);
    await startPlacing();
    const { container } = render(<TemplatePlacement />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the box with the image, four corner handles and the bar while placing", async () => {
    await startPlacing({ template: { opacity: 0.5 } });
    render(<TemplatePlacement />);
    const image = box().querySelector("img")!;
    expect(image).toHaveAttribute("src", PNG);
    expect(image).toHaveStyle({ opacity: "0.5" });
    for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) expect(handle(corner)).toBeInTheDocument();
    expect(within(box()).getAllByRole("button").map((b) => b.dataset.corner)).toEqual(["nw", "ne", "sw", "se"]);
    expect(bar()).toHaveTextContent("Place template");
    expect(bar()).toHaveTextContent("40 × 20");
    expect(bar()).toHaveTextContent("Drag the image. Drag a corner to resize.");
    // A map panel: the map's shortcuts keep working with the focus in it.
    expect(bar()).toHaveAttribute("data-map-panel");
    expect(within(bar()).getByRole("button", { name: "Done" })).toBeEnabled();
    expect(within(bar()).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(within(bar()).getByRole("button", { name: "Exact position" })).toBeEnabled();
  });

  it("appears when placing starts and leaves when it ends", async () => {
    await seedTemplates([makeTemplate()]);
    render(<TemplatePlacement />);
    expect(screen.queryByRole("group", { name: "Place template" })).toBeNull();
    act(() => state().startPlacing("t1"));
    expect(bar()).toBeInTheDocument();
    act(() => state().cancelPlacing());
    expect(screen.queryByRole("group", { name: "Place template" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Template, drag to move" })).toBeNull();
  });
});

describe("TemplatePlacement box on the map", () => {
  it("sits at the template's corner on screen, at the template's size in screen pixels", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    expect(map.project).toHaveBeenLastCalledWith([edgeLng(GX), edgeLat(GY)]);
    expect(box().style.transform).toBe(`translate3d(${edgeLng(GX)}px, ${edgeLat(GY)}px, 0)`);
    expect(parseFloat(box().style.width)).toBeCloseTo(40 * SCALE, 6);
    expect(parseFloat(box().style.height)).toBeCloseTo(20 * SCALE, 6);
  });

  it("uses the copy of the world nearest the view centre", async () => {
    // Looking at the far east while the template is at the far west: the
    // nearest copy of it is one world further east.
    map.getCenter.mockReturnValue({ lng: 179, lat: 0 });
    await startPlacing({ template: { gx: 0 } });
    render(<TemplatePlacement />);
    const [lng] = map.project.mock.lastCall![0];
    expect(lng).toBeCloseTo(edgeLng(0) + 360, 9);
  });

  it("follows the map as it moves, and stops listening once placing ends", async () => {
    await startPlacing();
    const view = render(<TemplatePlacement />);
    const onMove = map.listeners("move");
    expect(onMove).toHaveLength(1);
    map.project.mockReturnValue({ x: 12, y: 34 });
    act(() => map.emit("move"));
    await waitFor(() => expect(box().style.transform).toBe("translate3d(12px, 34px, 0)"));
    view.unmount();
    expect(map.listeners("move")).toHaveLength(0);
  });

  it("follows the placement when it changes in the store", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    act(() => state().movePlacing({ gx: GX + 100, gy: GY + 50, w: 10, h: 5 }));
    expect(box().style.transform).toBe(`translate3d(${edgeLng(GX + 100)}px, ${edgeLat(GY + 50)}px, 0)`);
    expect(parseFloat(box().style.width)).toBeCloseTo(10 * SCALE, 6);
    expect(parseFloat(box().style.height)).toBeCloseTo(5 * SCALE, 6);
    expect(bar()).toHaveTextContent("10 × 5");
  });

  it("passes the mouse wheel on to the map, so zooming still works over the image", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const onCanvas = vi.fn();
    map.canvas.addEventListener("wheel", onCanvas);
    const wheel = new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
    box().dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(onCanvas).toHaveBeenCalledTimes(1);
    expect((onCanvas.mock.calls[0]![0] as WheelEvent).deltaY).toBe(-120);
  });
});

describe("TemplatePlacement dragging", () => {
  it("dragging the image moves the template by the same distance in world pixels", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(box(), 60, -30);
    expect(placing()).toMatchObject({ gx: GX + 30, gy: GY - 15, w: 40, h: 20 });
    // Nothing is saved until Done.
    expect(templateById("t1")).toMatchObject({ gx: GX, gy: GY });
  });

  it("measures the whole drag from where it started", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    fireEvent.pointerDown(box(), { pointerId: 1, button: 0, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 310, clientY: 200 });
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 340, clientY: 220 });
    expect(placing()).toMatchObject({ gx: GX + 20, gy: GY + 10 });
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 300, clientY: 200 });
    expect(placing()).toMatchObject({ gx: GX, gy: GY });
  });

  it("stops following the pointer once it is released or cancelled", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(box(), 20, 0);
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 900, clientY: 900 });
    expect(placing()).toMatchObject({ gx: GX + 10, gy: GY });
    fireEvent.pointerDown(box(), { pointerId: 2, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerCancel(box(), { pointerId: 2 });
    fireEvent.pointerMove(box(), { pointerId: 2, clientX: 500, clientY: 500 });
    expect(placing()).toMatchObject({ gx: GX + 10, gy: GY });
  });

  it("ignores other buttons, a second finger and moves of another pointer", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    fireEvent.pointerDown(box(), { pointerId: 1, button: 2, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 400, clientY: 200 });
    expect(placing()).toMatchObject({ gx: GX, gy: GY });
    fireEvent.pointerDown(box(), { pointerId: 1, button: 0, clientX: 300, clientY: 200 });
    // A second pointer neither restarts the drag nor moves the template.
    fireEvent.pointerDown(box(), { pointerId: 2, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(box(), { pointerId: 2, clientX: 100, clientY: 100 });
    expect(placing()).toMatchObject({ gx: GX, gy: GY });
    fireEvent.pointerMove(box(), { pointerId: 1, clientX: 320, clientY: 200 });
    expect(placing()).toMatchObject({ gx: GX + 10, gy: GY });
  });

  it("keeps the press away from the map under the box", async () => {
    await startPlacing();
    const onParent = vi.fn();
    render(
      <div onPointerDown={onParent}>
        <TemplatePlacement />
      </div>,
    );
    const capture = vi.spyOn(box(), "setPointerCapture");
    const notPrevented = fireEvent.pointerDown(box(), { pointerId: 5, button: 0, clientX: 1, clientY: 1 });
    expect(notPrevented).toBe(false);
    expect(onParent).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(5);
  });

  it("the bottom-right handle resizes and keeps the shape; the top-left corner stays put", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(handle("bottom-right"), 20, 0);
    expect(placing()).toMatchObject({ gx: GX, gy: GY, w: 50, h: 25 });
    // The drag on a handle does not also move the box it sits in.
    expect(bar()).toHaveTextContent("50 × 25");
  });

  it("the top-left handle resizes towards the top-left; the bottom-right corner stays put", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(handle("top-left"), -40, 0);
    expect(placing()).toMatchObject({ w: 60, h: 30, gx: GX - 20, gy: GY - 10 });
  });

  it("holding Shift, or 'Keep shape' off, resizes each side freely", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(handle("bottom-right"), 20, 40, { shiftKey: true });
    expect(placing()).toMatchObject({ gx: GX, gy: GY, w: 50, h: 40 });
    act(() => state().movePlacing({ w: 40, h: 20, aspectLock: false }));
    drag(handle("top-right"), 20, -40);
    expect(placing()).toMatchObject({ gx: GX, gy: GY - 20, w: 50, h: 40 });
  });

  it("never shrinks below one pixel", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(handle("bottom-right"), -5000, -5000, { shiftKey: true });
    expect(placing()).toMatchObject({ gx: GX, gy: GY, w: 1, h: 1 });
  });
});

describe("TemplatePlacement bar", () => {
  it("the opacity slider changes the look of the placed image only", async () => {
    await startPlacing({ template: { opacity: 0.7 } });
    render(<TemplatePlacement />);
    const slider = within(bar()).getByRole("slider", { name: /Opacity/ });
    expect(slider).toHaveValue("70");
    fireEvent.change(slider, { target: { value: "25" } });
    expect(placing().opacity).toBeCloseTo(0.25);
    expect(box().querySelector("img")).toHaveStyle({ opacity: "0.25" });
    expect(bar()).toHaveTextContent("25%");
    expect(templateById("t1")!.opacity).toBeCloseTo(0.7);
  });

  it("'Done' saves the position, size and opacity and ends placing", async () => {
    const user = userEvent.setup();
    await startPlacing();
    act(() => state().setProgress("t1", { total: 1, correct: 1, missing: 0, wrong: 0, colors: [], at: 1 }));
    render(<TemplatePlacement />);
    drag(box(), 60, -30);
    drag(handle("bottom-right"), 20, 0);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(state().placing).toBeNull();
    expect(templateById("t1")).toMatchObject({ gx: GX + 30, gy: GY - 15, w: 50, h: 25, dirty: true });
    // Moved: what was measured at the old place no longer holds.
    expect(state().progress).toEqual({});
    expect(screen.queryByRole("group", { name: "Place template" })).toBeNull();
  });

  it("'Cancel' leaves the template where it was", async () => {
    const user = userEvent.setup();
    await startPlacing();
    render(<TemplatePlacement />);
    drag(box(), 60, -30);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(state().placing).toBeNull();
    expect(templateById("t1")).toMatchObject({ gx: GX, gy: GY, w: 40, h: 20, dirty: false });
  });

  it("'Cancel' on a template that was just added removes it", async () => {
    const user = userEvent.setup();
    await startPlacing({ isNew: true });
    render(<TemplatePlacement />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(state().placing).toBeNull();
    expect(state().templates).toHaveLength(0);
  });

  it("'Done' on a template that was just added keeps it", async () => {
    const user = userEvent.setup();
    await startPlacing({ isNew: true });
    render(<TemplatePlacement />);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(state().placing).toBeNull();
    expect(templateById("t1")).toBeDefined();
  });

  it("on a wide screen the list comes back afterwards, open on the placed template", async () => {
    const user = userEvent.setup();
    await startPlacing();
    render(<TemplatePlacement />);
    expect(state().panelOpen).toBe(false);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(state()).toMatchObject({ panelOpen: true, expandedId: "t1" });

    act(() => {
      state().setPanelOpen(false);
      state().setExpanded(null);
      state().startPlacing("t1");
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(state()).toMatchObject({ panelOpen: true, expandedId: "t1" });
  });

  it("on a wide screen, cancelling a new template brings the list back with no row open", async () => {
    const user = userEvent.setup();
    await startPlacing({ isNew: true });
    render(<TemplatePlacement />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(state()).toMatchObject({ panelOpen: true, expandedId: null });
  });

  it("on a phone the map stays clear afterwards", async () => {
    const user = userEvent.setup();
    setWidth(390);
    await startPlacing();
    render(<TemplatePlacement />);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(state()).toMatchObject({ placing: null, panelOpen: false, expandedId: null });
  });
});

describe("TemplatePlacement Escape", () => {
  /** Escape on `target`; reports whether a later window listener (the map chrome's) still ran. */
  function pressEscape(target: Element = document.body) {
    const others = vi.fn();
    window.addEventListener("keydown", others);
    act(() => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    window.removeEventListener("keydown", others);
    return { reachedOthers: others.mock.calls.length > 0 };
  }

  it("cancels the placement and keeps the key from the rest of the map", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    drag(box(), 60, 0);
    const { reachedOthers } = pressEscape();
    expect(state().placing).toBeNull();
    expect(templateById("t1")).toMatchObject({ gx: GX, gy: GY });
    expect(reachedOthers).toBe(false);
  });

  it("removes a template that was just added", async () => {
    await startPlacing({ isNew: true });
    render(<TemplatePlacement />);
    pressEscape();
    expect(state().templates).toHaveLength(0);
  });

  it("ignores other keys and an Escape something else already handled", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(state().placing).not.toBeNull();
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    act(() => {
      document.body.dispatchEvent(handled);
    });
    expect(state().placing).not.toBeNull();
  });

  it("leaves Escape to a modal dialog on top", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    const { reachedOthers } = pressEscape(button);
    dialog.remove();
    expect(state().placing).not.toBeNull();
    expect(reachedOthers).toBe(true);
  });

  it("cancels straight away from an 'Exact position' field: the fields are part of the bar, not a layer on top", async () => {
    const user = userEvent.setup();
    await startPlacing();
    render(<TemplatePlacement />);
    await user.click(screen.getByRole("button", { name: "Exact position" }));
    await user.click(screen.getByRole("textbox", { name: /Top-left pixel/ }));
    await user.keyboard("{Escape}");
    expect(state().placing).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Top-left pixel/ })).toBeNull();
  });

  it("stops listening once placing ends", async () => {
    await startPlacing();
    const view = render(<TemplatePlacement />);
    view.unmount();
    const { reachedOthers } = pressEscape();
    expect(state().placing).not.toBeNull();
    expect(reachedOthers).toBe(true);
  });
});

describe("TemplatePlacement exact position and size", () => {
  async function openExact() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Exact position" }));
    const position = screen.getByRole("textbox", { name: /Top-left pixel/ });
    return { user, position };
  }

  it("'Exact position' shows and hides its fields inside the bar", async () => {
    const user = userEvent.setup();
    await startPlacing();
    render(<TemplatePlacement />);
    const toggle = screen.getByRole("button", { name: "Exact position" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "template-exact-fields");
    expect(document.getElementById("template-exact-fields")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Top-left pixel/ })).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const fields = document.getElementById("template-exact-fields")!;
    // Not a popover over the image: the bar grows.
    expect(bar()).toContainElement(fields);
    expect(screen.queryByRole("dialog")).toBeNull();
    const position = within(fields).getByRole("textbox", { name: /Top-left pixel/ });
    for (const input of [position, within(fields).getByRole("spinbutton", { name: "Width" }), within(fields).getByRole("spinbutton", { name: "Height" })]) {
      expect(input).toHaveClass("text-text");
    }
    expect(within(fields).getByRole("switch", { name: "Keep shape" })).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("template-exact-fields")).toBeNull();
    expect(state().placing).not.toBeNull();
  });

  it("shows the top-left pixel in the format of a pixel copy", async () => {
    await startPlacing({ template: { gx: 1_100_320, gy: 671_045 } });
    render(<TemplatePlacement />);
    const { position } = await openExact();
    expect(position).toHaveValue("[1100, 671] · 320, 45");
    expect(position).toHaveValue(positionText(1_100_320, 671_045));
    expect(position).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByRole("spinbutton", { name: "Width" })).toHaveValue(40);
    expect(screen.getByRole("spinbutton", { name: "Height" })).toHaveValue(20);
    expect(screen.getByRole("switch", { name: "Keep shape" })).toHaveAttribute("aria-checked", "true");
  });

  it("typing a pixel copy moves the template there", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user, position } = await openExact();
    await user.clear(position);
    await user.paste("[12, 34] · 567, 890");
    expect(placing()).toMatchObject({ gx: 12_567, gy: 34_890, w: 40, h: 20 });
    expect(position).toHaveAttribute("aria-invalid", "false");
    expect(box().style.transform).toBe(`translate3d(${edgeLng(12_567)}px, ${edgeLat(34_890)}px, 0)`);
  });

  it("also reads 'tx ty x y' and plain world coordinates", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user, position } = await openExact();
    await user.clear(position);
    await user.paste("1 2 3 4");
    expect(placing()).toMatchObject({ gx: 1003, gy: 2004 });
    await user.clear(position);
    await user.paste("5000, 6000");
    expect(placing()).toMatchObject({ gx: 5000, gy: 6000 });
  });

  it("marks text it cannot read, keeps the template in place and shows the real position again on blur", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user, position } = await openExact();
    await user.clear(position);
    await user.paste("somewhere nice");
    expect(position).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Paste a pixel position, like [1100, 671] · 320, 45.")).toBeInTheDocument();
    expect(placing()).toMatchObject({ gx: GX, gy: GY });
    await user.tab();
    expect(position).toHaveValue(positionText(GX, GY));
    expect(position).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("Paste a pixel position, like [1100, 671] · 320, 45.")).toBeNull();
  });

  it("refuses a pixel outside the world", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user, position } = await openExact();
    await user.clear(position);
    await user.paste("[2048, 0] · 0, 0");
    expect(position).toHaveAttribute("aria-invalid", "true");
    expect(placing()).toMatchObject({ gx: GX, gy: GY });
  });

  it("with 'Keep shape' on, the width sets the height too, and the height the width", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    await openExact();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Width" }), { target: { value: "100" } });
    expect(placing()).toMatchObject({ w: 100, h: 50, gx: GX, gy: GY });
    expect(screen.getByRole("spinbutton", { name: "Height" })).toHaveValue(50);
    fireEvent.change(screen.getByRole("spinbutton", { name: "Height" }), { target: { value: "10" } });
    expect(placing()).toMatchObject({ w: 20, h: 10 });
    expect(screen.getByRole("spinbutton", { name: "Width" })).toHaveValue(20);
    expect(bar()).toHaveTextContent("20 × 10");
  });

  it("with 'Keep shape' off, each side is set on its own", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user } = await openExact();
    const keep = screen.getByRole("switch", { name: "Keep shape" });
    await user.click(keep);
    expect(placing().aspectLock).toBe(false);
    expect(keep).toHaveAttribute("aria-checked", "false");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Width" }), { target: { value: "100" } });
    expect(placing()).toMatchObject({ w: 100, h: 20 });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Height" }), { target: { value: "7" } });
    expect(placing()).toMatchObject({ w: 100, h: 7 });
    await user.click(keep);
    expect(placing().aspectLock).toBe(true);
  });

  it("ignores a size that is empty, zero or negative", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    await openExact();
    const width = screen.getByRole("spinbutton", { name: "Width" });
    for (const value of ["", "0", "-5"]) {
      fireEvent.change(width, { target: { value } });
      expect(placing()).toMatchObject({ w: 40, h: 20 });
    }
  });

  it("'Done' saves what was typed, 'Keep shape' included", async () => {
    await startPlacing();
    render(<TemplatePlacement />);
    const { user, position } = await openExact();
    await user.clear(position);
    await user.paste("[12, 34] · 567, 890");
    await user.click(screen.getByRole("switch", { name: "Keep shape" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Width" }), { target: { value: "64" } });
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(templateById("t1")).toMatchObject({ gx: 12_567, gy: 34_890, w: 64, h: 20, aspectLock: false });
  });
});
