/**
 * Flow 3 — the art-opacity toggle sets `raster-opacity` on the pixel-tile
 * layer to 0.2 and back to 1; plus the satellite and region-border toggles
 * that share the top bar.
 */
import { expect, gotoMap, PARIS_DEEP_LINK, pixelLayerOpacity, test, waitForMapReady, type MapLike } from "./helpers";

test.describe("map toggles", () => {
  test.beforeEach(async ({ page }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
  });

  test("art opacity toggle dims the pixel layer to 0.2 and restores it to 1", async ({ page }) => {
    const button = page.getByRole("button", { name: "Toggle art opacity" });
    expect(await pixelLayerOpacity(page)).toBe(1);
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("title", "Dim painted pixels");

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAttribute("title", "Restore art opacity");
    await expect.poll(() => pixelLayerOpacity(page)).toBe(0.2);

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("title", "Dim painted pixels");
    await expect.poll(() => pixelLayerOpacity(page)).toBe(1);
  });

  test("art opacity is not persisted across a reload", async ({ page }) => {
    const button = page.getByRole("button", { name: "Toggle art opacity" });
    await button.click();
    await expect.poll(() => pixelLayerOpacity(page)).toBe(0.2);

    await page.reload();
    await waitForMapReady(page);
    await expect(page.getByRole("button", { name: "Toggle art opacity" })).toHaveAttribute("aria-pressed", "false");
    expect(await pixelLayerOpacity(page)).toBe(1);
  });

  test("satellite toggle flips the satellite raster layer's visibility", async ({ page }) => {
    const button = page.getByRole("button", { name: "Toggle satellite" });
    const visibility = () =>
      page.evaluate(() =>
        (window as unknown as { map: MapLike }).map.getLayoutProperty("openplace-satellite", "visibility"),
      );
    expect(await visibility()).toBe("none");
    await expect(button).toHaveAttribute("title", "Satellite");

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAttribute("title", "Vector");
    await expect.poll(visibility).toBe("visible");

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("title", "Satellite");
    await expect.poll(visibility).toBe("none");
  });

  test("region borders toggle fetches /region/points once and flips the border layer", async ({ page }) => {
    const button = page.getByRole("button", { name: "Toggle region borders" });
    const layerState = () =>
      page.evaluate(() => {
        const map = (window as unknown as { map: MapLike }).map;
        const layer = map.getLayer("openplace-region-borders-line");
        return layer ? map.getLayoutProperty("openplace-region-borders-line", "visibility") : "absent";
      });
    // Nothing is fetched or added until the first enable.
    expect(await layerState()).toBe("absent");

    const pointsRequest = page.waitForRequest(/\/region\/points/);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAttribute("title", "Hide region borders");
    expect((await pointsRequest).method()).toBe("GET");
    // ~70k sites are triangulated client-side before the layer appears.
    await expect.poll(layerState, { timeout: 30_000 }).toBe("visible");

    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect.poll(layerState).toBe("none");
  });
});
