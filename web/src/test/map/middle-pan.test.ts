import { describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { enableMiddleButtonPan } from "@/map/middle-pan";

function setup() {
  const canvas = document.createElement("canvas");
  const panBy = vi.fn();
  const map = { getCanvas: () => canvas, panBy } as unknown as maplibregl.Map;
  return { canvas, panBy, stop: enableMiddleButtonPan(map, "crosshair") };
}
const press = (canvas: HTMLElement, button: number) =>
  canvas.dispatchEvent(new MouseEvent("mousedown", { button, clientX: 100, clientY: 100, cancelable: true }));
const move = (x: number, y: number, buttons = 4) => window.dispatchEvent(new MouseEvent("mousemove", { buttons, clientX: x, clientY: y }));

describe("middle-button pan", () => {
  it("moves the map with a middle-button drag and gives the cursor back", () => {
    const { canvas, panBy } = setup();
    press(canvas, 1);
    expect(canvas.style.cursor).toBe("grabbing");
    move(130, 90);
    expect(panBy).toHaveBeenCalledWith([-30, 10], { animate: false });
    window.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
    expect(canvas.style.cursor).toBe("crosshair");
    move(200, 200);
    expect(panBy).toHaveBeenCalledTimes(1);
  });

  it("without a tool cursor it gives back the cursor that was there", () => {
    const canvas = document.createElement("canvas");
    canvas.style.cursor = "pointer";
    const map = { getCanvas: () => canvas, panBy: vi.fn() } as unknown as maplibregl.Map;
    enableMiddleButtonPan(map);
    press(canvas, 1);
    expect(canvas.style.cursor).toBe("grabbing");
    window.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
    expect(canvas.style.cursor).toBe("pointer");
  });

  it("leaves the left button alone", () => {
    const { canvas, panBy } = setup();
    press(canvas, 0);
    move(130, 90, 1);
    expect(panBy).not.toHaveBeenCalled();
  });

  it("ends when the button was let go outside the window, and when removed", () => {
    const { canvas, panBy, stop } = setup();
    press(canvas, 1);
    move(130, 90, 0);
    expect(panBy).not.toHaveBeenCalled();
    expect(canvas.style.cursor).toBe("crosshair");
    stop();
    press(canvas, 1);
    move(150, 150);
    expect(panBy).not.toHaveBeenCalled();
  });
});
