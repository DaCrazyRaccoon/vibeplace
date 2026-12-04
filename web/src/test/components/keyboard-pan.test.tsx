import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { KeyboardPan } from "@/components/map/KeyboardPan";
import { createFakeMap, resetMapContext, type FakeMap } from "./helpers/map-mock";

vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());

const STEP = 36;

let map: FakeMap;

function press(code: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function release(code: string) {
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true }));
  });
}

const frames = (n: number) => act(() => vi.advanceTimersByTime(16 * n));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  map = createFakeMap();
  resetMapContext(map);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("KeyboardPan", () => {
  it("does nothing without a map", () => {
    resetMapContext(null);
    render(<KeyboardPan />);
    const event = press("KeyD");
    frames(3);
    expect(event.defaultPrevented).toBe(false);
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it("pans right by the capped frame step while D is held", () => {
    render(<KeyboardPan />);
    const event = press("KeyD");
    expect(event.defaultPrevented).toBe(true);
    expect(map.panBy).not.toHaveBeenCalled();
    frames(1);
    expect(map.panBy).toHaveBeenCalledTimes(1);
    expect(map.panBy).toHaveBeenLastCalledWith([STEP, 0], { duration: 0 });
    frames(2);
    expect(map.panBy).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["KeyA", [-STEP, 0]],
    ["KeyW", [0, -STEP]],
    ["KeyS", [0, STEP]],
    ["ArrowRight", [STEP, 0]],
    ["ArrowLeft", [-STEP, 0]],
    ["ArrowUp", [0, -STEP]],
    ["ArrowDown", [0, STEP]],
  ] as const)("%s pans by %j", (code, expected) => {
    render(<KeyboardPan />);
    press(code);
    frames(1);
    expect(map.panBy).toHaveBeenLastCalledWith(expected, { duration: 0 });
  });

  it("normalises diagonal movement", () => {
    render(<KeyboardPan />);
    press("KeyW");
    press("KeyD");
    frames(1);
    const [offset] = map.panBy.mock.calls.at(-1)!;
    expect(offset[0]).toBeCloseTo(STEP / Math.SQRT2, 6);
    expect(offset[1]).toBeCloseTo(-STEP / Math.SQRT2, 6);
  });

  it("opposite keys cancel out without panning", () => {
    render(<KeyboardPan />);
    press("KeyA");
    press("KeyD");
    frames(3);
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it("stops the loop when the last key is released", () => {
    render(<KeyboardPan />);
    press("KeyD");
    press("KeyS");
    frames(1);
    release("KeyD");
    frames(1);
    expect(map.panBy).toHaveBeenLastCalledWith([0, STEP], { duration: 0 });
    release("KeyS");
    const calls = map.panBy.mock.calls.length;
    frames(5);
    expect(map.panBy).toHaveBeenCalledTimes(calls);
  });

  it("ignores keys with ctrl, meta or alt held", () => {
    render(<KeyboardPan />);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      const event = press("KeyD", init);
      expect(event.defaultPrevented).toBe(false);
    }
    frames(3);
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it("ignores non-pan keys", () => {
    render(<KeyboardPan />);
    const event = press("KeyQ");
    expect(event.defaultPrevented).toBe(false);
    frames(2);
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it("ignores keys while typing in an input and stops if an input gains focus mid-pan", () => {
    render(<KeyboardPan />);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const event = press("KeyD", {}, input);
    expect(event.defaultPrevented).toBe(false);
    frames(2);
    expect(map.panBy).not.toHaveBeenCalled();

    input.blur();
    press("KeyD");
    frames(1);
    expect(map.panBy).toHaveBeenCalledTimes(1);
    input.focus();
    frames(3);
    expect(map.panBy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a menu", "menu"],
    ["a listbox (select)", "listbox"],
    ["a tab list", "tablist"],
    ["a radio / toggle group", "radiogroup"],
    ["a dialog", "dialog"],
    ["an alert dialog", "alertdialog"],
  ])("B-41: leaves arrows and WASD to %s that has focus", (_label, role) => {
    render(<KeyboardPan />);
    const widget = document.createElement("div");
    widget.setAttribute("role", role);
    const item = document.createElement("button");
    widget.appendChild(item);
    document.body.appendChild(widget);
    item.focus();
    for (const code of ["ArrowDown", "KeyD"]) {
      const event = press(code, {}, item);
      expect(event.defaultPrevented).toBe(false);
    }
    frames(3);
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it("B-41: stops a pan when focus moves into a dialog", () => {
    render(<KeyboardPan />);
    press("KeyD");
    frames(1);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    button.focus();
    frames(3);
    expect(map.panBy).toHaveBeenCalledTimes(1);
  });

  it("B-41: still pans from a plain focused button and inside the non-modal pixel panel", () => {
    render(<KeyboardPan />);
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    expect(press("KeyD", {}, button).defaultPrevented).toBe(true);
    release("KeyD");
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("data-map-panel", "");
    const inside = document.createElement("button");
    panel.appendChild(inside);
    document.body.appendChild(panel);
    inside.focus();
    expect(press("ArrowLeft", {}, inside).defaultPrevented).toBe(true);
    frames(1);
    expect(map.panBy).toHaveBeenLastCalledWith([-STEP, 0], { duration: 0 });
  });

  it("swallows auto-repeated keydowns of a held key (MapLibre must not see them)", () => {
    render(<KeyboardPan />);
    press("KeyD");
    const repeat = press("KeyD", { repeat: true });
    expect(repeat.defaultPrevented).toBe(true);
  });

  it("stops panning when the window loses focus", () => {
    render(<KeyboardPan />);
    press("KeyD");
    frames(1);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    frames(3);
    expect(map.panBy).toHaveBeenCalledTimes(1);
  });

  it("stops propagation so MapLibre's own key handler never sees the event", () => {
    render(<KeyboardPan />);
    const bubbleSpy = vi.fn();
    window.addEventListener("keydown", bubbleSpy);
    press("KeyD");
    expect(bubbleSpy).not.toHaveBeenCalled();
    press("KeyQ");
    expect(bubbleSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", bubbleSpy);
  });

  it("removes its listeners and cancels the loop on unmount", () => {
    const view = render(<KeyboardPan />);
    press("KeyD");
    frames(1);
    view.unmount();
    frames(3);
    expect(map.panBy).toHaveBeenCalledTimes(1);
    const event = press("KeyD");
    expect(event.defaultPrevented).toBe(false);
    frames(2);
    expect(map.panBy).toHaveBeenCalledTimes(1);
  });
});
