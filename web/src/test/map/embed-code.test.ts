import { describe, expect, it } from "vitest";
import { embedCode } from "@/components/map/MeasureTool";

describe("embedCode", () => {
  it("makes an iframe of /embed centred on the area", () => {
    const code = embedCode({ x0: 1_024_000, y0: 1_024_000, width: 100, height: 50 }, 'Live "canvas"');
    expect(code).toMatch(/^<iframe src="http:\/\/[^"]+\/embed\?lat=-?\d+\.\d{5}&lng=-?\d+\.\d{5}&zoom=\d+\.\d{2}" width="600" height="400"/);
    expect(code).toContain('title="Live &quot;canvas&quot;"');
  });

  it("zooms out for a big area and stays within the map's zoom range", () => {
    const zoomOf = (side: number) => Number(/zoom=([\d.]+)/.exec(embedCode({ x0: 0, y0: 1_000_000, width: side, height: side }, "x"))![1]);
    // 10 pixels fill 320 of the 400 CSS pixels: 32 CSS pixels each.
    expect(zoomOf(10)).toBeCloseTo(Math.log2((32 * 2_048_000) / 512), 1);
    expect(zoomOf(400)).toBeGreaterThan(zoomOf(4000));
    expect(zoomOf(2_000_000)).toBe(4);
  });
});
