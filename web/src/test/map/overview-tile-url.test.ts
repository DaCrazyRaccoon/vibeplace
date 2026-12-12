import { describe, expect, it } from "vitest";
import { overviewTileUrl } from "@/map/pixel-protocol";

describe("overviewTileUrl", () => {
  it("changes every minute so no proxy or browser keeps a zoomed-out tile longer", () => {
    const first = overviewTileUrl(3, 127, 127, 60_000 * 1000);
    expect(first).toBe("/files/s0/overview/3/127/127.png?m=1000");
    expect(overviewTileUrl(3, 127, 127, 60_000 * 1000 + 59_999)).toBe(first);
    expect(overviewTileUrl(3, 127, 127, 60_000 * 1001)).not.toBe(first);
  });
});
