import { beforeEach, describe, expect, it } from "vitest";
import { useMapUi } from "@/components/map/map-ui-store";

describe("measure area in the store", () => {
  beforeEach(() => useMapUi.getState().setMeasureActive(false));

  it("a dragged handle sets both corners, only while the tool is on", () => {
    const a = { globalX: 10, globalY: 20 };
    const b = { globalX: 30, globalY: 40 };
    useMapUi.getState().setMeasureCorners(a, b);
    expect(useMapUi.getState().measureA).toBeNull();
    useMapUi.getState().setMeasureActive(true);
    useMapUi.getState().setMeasureCorners(a, b);
    expect(useMapUi.getState()).toMatchObject({ measureA: a, measureB: b });
  });

  it("clearing the area ends a resize", () => {
    useMapUi.getState().setMeasureActive(true);
    useMapUi.getState().setMeasureResizing(true);
    useMapUi.getState().clearMeasure();
    expect(useMapUi.getState().measureResizing).toBe(false);
  });
});
