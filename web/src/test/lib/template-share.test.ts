/** lib/template-share.ts: the image and payload a share code is made from. */
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { TILE_SIZE } from "@/game/coords";
import type { TemplateTile } from "@/game/event-template";
import { PALETTE } from "@/game/palette";
import { encodeSharePayload, MAX_SHARE_PIXELS, shareIdentity, templateBounds, templateRgba } from "@/lib/template-share";

function tile(tileX: number, tileY: number, pixels: [x: number, y: number, colorId: number][]): TemplateTile {
  const grid = new Uint8Array(TILE_SIZE * TILE_SIZE);
  for (const [x, y, colorId] of pixels) grid[y * TILE_SIZE + x] = colorId;
  return { tileX, tileY, grid, total: pixels.length };
}

describe("templateBounds", () => {
  it("is the box around the target pixels of every tile, in world pixels", () => {
    const tiles = [tile(3, 4, [[998, 10, 7]]), tile(4, 4, [[1, 12, 5]])];
    expect(templateBounds(tiles)).toEqual({ gx: 3998, gy: 4010, w: 4, h: 3 });
    expect(templateBounds([tile(0, 0, [])])).toBeNull();
  });
});

describe("templateRgba", () => {
  it("paints each target pixel in its palette colour and leaves the rest clear", () => {
    const tiles = [tile(3, 4, [[998, 10, 7]]), tile(4, 4, [[1, 12, 5]])];
    const bounds = templateBounds(tiles)!;
    const rgba = templateRgba(tiles, bounds);
    expect(rgba).toHaveLength(4 * 3 * 4);
    const red = PALETTE[7].rgba;
    expect([...rgba.slice(0, 4)]).toEqual([red[0], red[1], red[2], 255]);
    // The second pixel sits 3 right and 2 down.
    expect([...rgba.slice((2 * 4 + 3) * 4, (2 * 4 + 3) * 4 + 4)]).toEqual([255, 255, 255, 255]);
    expect(rgba.filter((value, index) => index % 4 === 3 && value === 255)).toHaveLength(2);
  });
});

describe("share payload", () => {
  it("encodes as the template tool reads it and names the same template the same", async () => {
    const payload = { v: 3, n: "Party", d: "data:image/png;base64,AAAA", p: [10, 20] };
    const code = await encodeSharePayload(payload);
    const match = /^OPTT1([GJ])\.([A-Za-z0-9_-]+)$/.exec(code)!;
    const bytes = Buffer.from(match[2].replace(/-/g, "+").replace(/_/g, "/"), "base64");
    expect(JSON.parse((match[1] === "G" ? gunzipSync(bytes) : bytes).toString("utf8"))).toEqual(payload);

    const bounds = { gx: 10, gy: 20, w: 4, h: 3 };
    const identity = await shareIdentity("data:image/png;base64,AAAA", bounds);
    expect(identity).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await shareIdentity("data:image/png;base64,AAAA", bounds)).toBe(identity);
    expect(await shareIdentity("data:image/png;base64,AAAA", { ...bounds, gx: 11 })).not.toBe(identity);
    expect(MAX_SHARE_PIXELS).toBe(25_000_000);
  });
});
