/**
 * src/components/map/easy-paint.ts: with Easy paint on a stroke selects only
 * the pixels where the template wants the selected colour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/map/template-tool", () => ({ ensureTemplatePanel: vi.fn(() => Promise.resolve()) }));

import { JUST_PAINTED_MS, easyPaintPixels, setEasyPaint, useEasyPaint } from "@/components/map/easy-paint";
import { usePaintQueue } from "@/map/paint-queue";

type Target = { inBounds: boolean; target: number; correct: boolean };
const NONE: Target = { inBounds: false, target: -1, correct: false };
const win = window as unknown as { __openplaceEasyPaint?: unknown };

function installTool(targets: Record<string, Target>) {
  win.__openplaceEasyPaint = {
    enabled: () => true,
    targetAt: (gx: number, gy: number) => targets[`${gx},${gy}`] ?? NONE,
  };
}
const announce = (enabled: boolean) =>
  window.dispatchEvent(new CustomEvent("openplace:easy-paint", { detail: { enabled } }));

beforeEach(() => {
  announce(false);
});
afterEach(() => {
  delete win.__openplaceEasyPaint;
});

describe("easyPaintPixels", () => {
  const points = [
    { gx: 1, gy: 1 },
    { gx: 2, gy: 1 },
    { gx: 3, gy: 1 },
    { gx: 4, gy: 1 },
    { gx: 5, gy: 1 },
  ];

  it("is null while the mode is off: the stroke paints as usual", () => {
    installTool({});
    expect(easyPaintPixels(points, 7)).toBeNull();
  });

  it("is null when the overlay has no easy paint (old copy)", () => {
    announce(true);
    expect(easyPaintPixels(points, 7)).toBeNull();
  });

  it("selects only the pixels where the template wants the selected colour", () => {
    installTool({
      "1,1": { inBounds: true, target: 7, correct: false },
      "2,1": { inBounds: true, target: 7, correct: true },
      "3,1": { inBounds: true, target: -1, correct: false },
      "4,1": { inBounds: true, target: 15, correct: false },
      "5,1": { inBounds: true, target: 7, correct: false },
    });
    announce(true);
    // Red (7) selected: the teal (15) pixel, the right pixel and the empty pixel stay out.
    expect(easyPaintPixels(points, 7)).toEqual([
      { globalX: 1, globalY: 1, colorIndex: 7 },
      { globalX: 5, globalY: 1, colorIndex: 7 },
    ]);
    // Teal selected: only the teal pixel. Never the other colours of the stroke.
    expect(easyPaintPixels(points, 15)).toEqual([{ globalX: 4, globalY: 1, colorIndex: 15 }]);
    // A colour the template does not have here: nothing.
    expect(easyPaintPixels(points, 19)).toEqual([]);
  });
});

describe("pixels painted a moment ago", () => {
  afterEach(() => {
    vi.useRealTimers();
    usePaintQueue.setState({ queue: [], queueCost: 0, committing: false });
  });

  it("are not selected again until the overlay has had time to see them", () => {
    vi.useFakeTimers();
    installTool({
      "1,1": { inBounds: true, target: 7, correct: false },
      "2,1": { inBounds: true, target: 7, correct: false },
    });
    announce(true);
    const sent = { globalX: 1, globalY: 1, colorIndex: 7, cost: 1 };
    const refused = { globalX: 2, globalY: 1, colorIndex: 7, cost: 1 };
    usePaintQueue.setState({ queue: [sent, refused], queueCost: 2 });
    usePaintQueue.setState({ committing: true });
    // The server took the first pixel; the second stays queued.
    usePaintQueue.setState({ queue: [refused], queueCost: 1, committing: false });
    const points = [
      { gx: 1, gy: 1 },
      { gx: 2, gy: 1 },
    ];
    expect(easyPaintPixels(points, 7)).toEqual([{ globalX: 2, globalY: 1, colorIndex: 7 }]);
    vi.advanceTimersByTime(JUST_PAINTED_MS + 1);
    expect(easyPaintPixels(points, 7)).toHaveLength(2);
  });
});

describe("state bridge", () => {
  it("mirrors the overlay's announcements", () => {
    announce(true);
    expect(useEasyPaint.getState().enabled).toBe(true);
    announce(false);
    expect(useEasyPaint.getState().enabled).toBe(false);
  });

  it("setEasyPaint asks the overlay; it rejects when the overlay has no easy paint", async () => {
    await expect(setEasyPaint(true)).rejects.toThrow();
    installTool({});
    const heard = vi.fn();
    window.addEventListener("openplace:easy-paint-set", heard);
    await setEasyPaint(true);
    window.removeEventListener("openplace:easy-paint-set", heard);
    expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({ enabled: true });
  });
});
