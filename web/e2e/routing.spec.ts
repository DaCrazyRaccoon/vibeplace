/**
 * Route surface edges: the SPA shell answers only page loads (Accept: text/html),
 * unknown API paths answer 404 JSON (Batch 4, B-47), the client renders the
 * not-found page, /beta forwards to the map with its query, and
 * the map's camera lives in the URL (history still works, audit P-30).
 */
import { expect, gotoMap, test, waitForMapReady, type MapLike } from "./helpers";

test.describe("routing", () => {
  test("unknown client routes render the Page-not-found screen inside the content shell", async ({ page }) => {
    await page.goto("/definitely-not-a-route");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByText("The page you are looking for doesn't exist or has moved.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the map" })).toHaveAttribute("href", "/");
    // Content shell chrome (brand + footer links) wraps it.
    await expect(page.getByRole("link", { name: "openplace" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Community rules" })).toHaveAttribute("href", "/login/rules");
  });

  test("AUDIT BUG-33 / B-47: unknown API paths answer 404 JSON instead of index.html", async ({ page }) => {
    for (const path of ["/me/does-not-exist", "/admin/no-such-route"]) {
      const res = await page.request.get(path);
      expect(res.status(), path).toBe(404);
      expect(res.headers()["content-type"], path).toContain("application/json");
      expect(await res.json(), path).toEqual({ error: "Not Found", status: 404 });
    }
  });

  test("P-30: a pan writes the camera into the URL; Back and Forward still work", async ({ page }) => {
    await gotoMap(page, "?lat=48.8494&lng=2.3516&zoom=12");
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const map = (window as unknown as {
            map: MapLike & { once(type: string, cb: () => void): void; panBy(offset: [number, number], options: { duration: number }): void };
          }).map;
          map.once("moveend", () => resolve());
          map.panBy([400, 0], { duration: 0 });
        }),
    );
    // The debounced write-back (350 ms) replaces the URL of this history entry.
    await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("lng") !== "2.3516");
    const moved = new URL(page.url());
    const lng = Number(moved.searchParams.get("lng"));
    expect(lng).toBeGreaterThan(2.3516);
    expect(moved.searchParams.get("zoom")).toBe("12.00");

    // Leave through a router link; Back returns to the moved camera.
    await page.getByRole("link", { name: "Sign in" }).first().click();
    await page.waitForURL((url) => url.pathname === "/login");
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("lng") === moved.searchParams.get("lng"));
    await waitForMapReady(page);
    const center = await page.evaluate(() => (window as unknown as { map: MapLike }).map.getCenter());
    expect(center.lng).toBeCloseTo(lng, 4);
    await page.goForward();
    await page.waitForURL((url) => url.pathname === "/login");
  });

  test("/beta forwards to the map and keeps the deep-link query", async ({ page }) => {
    await page.goto("/beta?lat=48.8494&lng=2.3516&zoom=17.5");
    await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("zoom") === "17.5");
    expect(new URL(page.url()).searchParams.get("lat")).toBe("48.8494");
    await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  });
});
