/**
 * Template overlay (public/template-overlay.js) embedded in the SPA — Batch 5.
 * A saved 2×2 template is seeded into the overlay's storage before the page
 * loads; the map then shows its layer below the paint preview, the analysis
 * fetches tiles without a cache buster, and the overlay follows the map
 * instance across an SPA navigation.
 */
import { expect, test, type Page } from "@playwright/test";
import { gotoMap, PARIS_DEEP_LINK } from "./helpers";

const WORLD_PIXELS = 2048 * 1000;
const STORE_KEY = "rtpl_templates_v1";
// 2×2 opaque red PNG.
const RED_2X2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwyBEIAAAP//AAABJ8gAAAAASUVORK5CYII=";

function lngLatToGlobalPixel(lng: number, lat: number): { gx: number; gy: number } {
  const gx = ((lng + 180) / 360) * WORLD_PIXELS;
  const rad = (lat * Math.PI) / 180;
  const gy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * WORLD_PIXELS;
  return { gx: Math.floor(gx), gy: Math.floor(gy) };
}

type LayerInfo = { id: string }[];

async function templateLayerIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = (window as unknown as { map?: { getStyle(): { layers: LayerInfo } } }).map;
    if (!map) return [];
    return map.getStyle().layers.map((layer) => layer.id).filter((id) => id.startsWith("rtpl-lyr-"));
  });
}

async function layerOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = (window as unknown as { map: { getStyle(): { layers: LayerInfo } } }).map;
    return map.getStyle().layers.map((layer) => layer.id);
  });
}

test.describe("template overlay", () => {
  test.beforeEach(async ({ page }) => {
    const params = new URLSearchParams(PARIS_DEEP_LINK);
    const { gx, gy } = lngLatToGlobalPixel(Number(params.get("lng")), Number(params.get("lat")));
    const template = {
      id: 1,
      name: "e2e square",
      dataUrl: RED_2X2,
      naturalW: 2,
      naturalH: 2,
      gx,
      gy,
      w: 2,
      h: 2,
      opacity: 0.7,
      visible: true,
      locked: false,
      archived: false,
    };
    await page.addInitScript(
      ([key, value]) => {
        window.localStorage.setItem(key, value);
      },
      [STORE_KEY, JSON.stringify([template])] as const,
    );
  });

  test("renders a saved template below the paint preview and fetches analysis tiles without a cache buster (Batch 5)", async ({
    page,
  }) => {
    const tileRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/files/s0/tiles/")) tileRequests.push(url.search);
    });
    await gotoMap(page, PARIS_DEEP_LINK);
    await expect.poll(async () => (await templateLayerIds(page)).length, { timeout: 30_000 }).toBeGreaterThan(0);

    const order = await layerOrder(page);
    const template = order.findIndex((id) => id.startsWith("rtpl-lyr-"));
    const paint = order.indexOf("openplace-paint-queue-canvas-fill");
    const selection = order.indexOf("openplace-pixel-selection-fill");
    expect(template).toBeGreaterThanOrEqual(0);
    // The paint preview is above the template (audit BUG-52), and so is the
    // pixel selection (Batch 9, B-82).
    if (paint >= 0) expect(template).toBeLessThan(paint);
    if (selection >= 0) expect(template).toBeLessThan(selection);

    // The saved image moved to IndexedDB; localStorage keeps only the
    // metadata (Batch 9, P-9: overlay 1.13 migrates the old key on load).
    const storage = await page.evaluate(() => ({
      legacy: window.localStorage.getItem("rtpl_templates_v1"),
      meta: window.localStorage.getItem("rtpl_templates_v2"),
    }));
    expect(storage.legacy).toBeNull();
    const meta = JSON.parse(storage.meta ?? "[]") as { name: string; dataUrl?: string }[];
    expect(meta.map((t) => t.name)).toEqual(["e2e square"]);
    expect(meta[0].dataUrl).toBeUndefined();

    // One copy runs, and it never adds a Date.now() buster (audit P12, BUG-54).
    expect(await page.evaluate(() => (window as unknown as { __rtplRunning?: boolean }).__rtplRunning)).toBe(true);
    expect(tileRequests.some((search) => search.includes("_="))).toBe(false);
  });

  test("follows the map across an SPA navigation away and back (Batch 5, BUG-55)", async ({ page }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
    await expect.poll(async () => (await templateLayerIds(page)).length, { timeout: 30_000 }).toBeGreaterThan(0);

    // /login unmounts the map view; going back mounts a new MapLibre instance.
    await page.goto("/login");
    await expect(page.locator("#username")).toBeVisible();
    await page.goBack();
    await expect.poll(async () => (await templateLayerIds(page)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  });
});
