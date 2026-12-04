/**
 * Flow 1 — the map page boots for a signed-out visitor: MapLibre canvas,
 * the top-bar toggles (satellite / region borders / art opacity), the nav
 * cluster, the sign-in prompts, deep links and same-origin tile requests.
 */
import {
  ABOUT_SEEN_KEY,
  blockExternal,
  expect,
  flushFrames,
  gotoMap,
  PARIS_DEEP_LINK,
  test,
  waitForMapReady,
  type MapLike,
} from "./helpers";

/**
 * Set E2E_BACKEND_PRODUCTION=1 when the backend under test runs with
 * NODE_ENV=production: the static caching headers differ from the preview
 * stack's (audit P0b).
 */
const PRODUCTION_BACKEND = process.env.E2E_BACKEND_PRODUCTION === "1";

test.describe("home (map page, signed out)", () => {
  test("boots with one MapLibre canvas and exposes the instance as window.map", async ({ page }) => {
    await gotoMap(page);
    await expect(page.locator(".maplibregl-canvas")).toHaveCount(1);
    await expect(page.getByLabel("openplace world map")).toBeVisible();

    const layers = await page.evaluate(() => {
      const map = (window as unknown as { map: MapLike }).map;
      return {
        pixelLayer: !!map.getLayer("openplace-pixel-tiles"),
        pixelSource: !!map.getSource("openplace-pixel-tiles"),
        satelliteLayer: !!map.getLayer("openplace-satellite"),
        satelliteVisibility: map.getLayoutProperty("openplace-satellite", "visibility"),
        resampling: map.getPaintProperty("openplace-pixel-tiles", "raster-resampling"),
        opacity: map.getPaintProperty("openplace-pixel-tiles", "raster-opacity"),
      };
    });
    expect(layers).toEqual({
      pixelLayer: true,
      pixelSource: true,
      satelliteLayer: true,
      satelliteVisibility: "none",
      resampling: "nearest",
      opacity: 1,
    });
  });

  test("top bar shows the satellite, region-border and art-opacity toggles, all off", async ({ page }) => {
    await gotoMap(page);
    const satellite = page.getByRole("button", { name: "Toggle satellite" });
    const regions = page.getByRole("button", { name: "Toggle region borders" });
    const dim = page.getByRole("button", { name: "Toggle art opacity" });
    for (const button of [satellite, regions, dim]) {
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("aria-pressed", "false");
    }
    // Titles name the action the click will perform.
    await expect(satellite).toHaveAttribute("title", "Satellite");
    await expect(regions).toHaveAttribute("title", "Show region borders (zoom in to see them)");
    await expect(dim).toHaveAttribute("title", "Dim painted pixels");
    // Brand mark + search sit in the same row.
    await expect(page.getByRole("link", { name: "openplace" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Search for a place" })).toBeVisible();
  });

  test("bottom-right nav cluster exposes locate, measure, templates, leaderboards and help", async ({ page }) => {
    await gotoMap(page);
    for (const label of ["Fly to my location", "Measure an area", "Templates", "Leaderboards", "About & help"]) {
      await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Measure an area" })).toHaveAttribute("aria-pressed", "false");
  });

  test("signed-out visitors get two Sign in links and the paint cluster prompt", async ({ page }) => {
    await gotoMap(page);
    await expect(page.getByText("Sign in to paint on the canvas.")).toBeVisible();
    const links = page.getByRole("link", { name: "Sign in" });
    await expect(links).toHaveCount(2);
    await expect(page.getByRole("button", { name: /^Account menu/ })).toHaveCount(0);
    // No paint tools without a session.
    await expect(page.getByRole("button", { name: "Toggle paint mode" })).toHaveCount(0);

    await links.first().click();
    await page.waitForURL((url) => url.pathname === "/login");
    await expect(page.locator("#username")).toBeVisible();
    await expect(page.locator("#password")).toBeVisible();
    await expect(page.locator("form button[type=submit]")).toHaveText(/Sign in/);
  });

  test("index.html preloads the map route and the main font, and the font downloads once (audit P-26, P-50)", async ({
    page,
  }) => {
    const html = await (await page.request.get("/")).text();
    expect(html).toMatch(/<link rel="modulepreload" crossorigin href="\/assets\/MapPage-[\w-]+\.js">/);
    expect(html).toMatch(/<link rel="modulepreload" crossorigin href="\/assets\/vendor-maplibre-[\w-]+\.js">/);
    expect(html).toMatch(
      /<link rel="preload" as="font" type="font\/woff2" crossorigin href="\/assets\/mona-sans-latin-wght-normal-[\w-]+\.woff2">/,
    );
    const fontRequests: string[] = [];
    page.on("request", (request) => {
      if (/mona-sans-latin-wght-normal/.test(request.url())) fontRequests.push(request.url());
    });
    await gotoMap(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Same URL and CORS mode as the stylesheet's @font-face: the preload is reused.
    expect(fontRequests).toHaveLength(1);
  });

  test("a ?lat&lng&zoom deep link positions the camera", async ({ page }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
    const view = await page.evaluate(() => {
      const map = (window as unknown as { map: MapLike }).map;
      return { center: map.getCenter(), zoom: map.getZoom() };
    });
    expect(view.center.lng).toBeCloseTo(2.3516, 4);
    expect(view.center.lat).toBeCloseTo(48.8494, 4);
    expect(view.zoom).toBeCloseTo(17.5, 4);
  });

  test("at zoom 17.5 the pixel overlay requests the native Paris tile from the same origin", async ({ page, baseURL }) => {
    const tileRequest = page.waitForRequest(/\/files\/s0\/tiles\/1037\/704\.png/);
    await gotoMap(page, PARIS_DEEP_LINK);
    const request = await tileRequest;
    expect(request.url().startsWith(`${baseURL}/files/s0/tiles/`)).toBe(true);
    const response = await request.response();
    expect(response?.status()).toBe(200);
    expect(response?.headers()["content-type"]).toContain("image/png");
  });

  test("About & help opens the welcome dialog and Escape closes it", async ({ page }) => {
    await gotoMap(page);
    await page.getByRole("button", { name: "About & help" }).click();
    const dialog = page.getByRole("dialog", { name: "Welcome to openplace" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("a first visit auto-opens the welcome dialog; closing it remembers the visit", async ({ browser, baseURL }) => {
    // Own context WITHOUT the returning-visitor flag the shared fixture sets.
    const context = await browser.newContext({ baseURL });
    await blockExternal(context, baseURL!);
    const page = await context.newPage();
    // Page timers run on Playwright's clock (it flows like real time), so the
    // negative check below can jump past the 800 ms timer instead of sleeping.
    await page.clock.install();
    try {
      await gotoMap(page);
      expect(await page.evaluate((key) => window.localStorage.getItem(key), ABOUT_SEEN_KEY)).toBeNull();
      const dialog = page.getByRole("dialog", { name: "Welcome to openplace" });
      // Opens ~800 ms after the map chrome mounts.
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      expect(await page.evaluate((key) => window.localStorage.getItem(key), ABOUT_SEEN_KEY)).toBe("1");

      // With the flag set the next load stays quiet past the 800 ms timer:
      // jump the page clock 5 s (every due timer fires), let React commit.
      await page.reload();
      await waitForMapReady(page);
      await page.clock.fastForward(5_000);
      await flushFrames(page);
      await expect(dialog).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("an idle map fires no styledata storm and reports loaded() (Batch 4, P1)", async ({
    page,
  }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
    // Nothing moves during the sample: no camera change, no toggle, no queue.
    const stats = await page.evaluate(
      () =>
        new Promise<{ frames: number; loaded: number; sourceLoaded: number; styledata: number }>((resolve) => {
          const map = (window as unknown as { map: MapLike }).map;
          const out = { frames: 0, loaded: 0, sourceLoaded: 0, styledata: 0 };
          const onStyleData = () => {
            out.styledata += 1;
          };
          map.on("styledata", onStyleData);
          const tick = () => {
            out.frames += 1;
            if (map.loaded()) out.loaded += 1;
            if (map.isSourceLoaded("openplace-pixel-tiles")) out.sourceLoaded += 1;
            if (out.frames < 120) {
              requestAnimationFrame(tick);
            } else {
              map.off("styledata", onStyleData);
              resolve(out);
            }
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(stats.frames).toBe(120);
    // PaintLayer moves its layers only when the order is wrong, so the style is
    // not marked dirty every frame.
    expect(stats.styledata).toBeLessThan(30);
    expect(stats.loaded).toBeGreaterThan(0);
    expect(stats.sourceLoaded).toBeGreaterThan(0);
  });
  test("an untouched map settles: idle fires and loaded() is true (Batch 4, P1)", async ({ page }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
    const settled = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const map = (window as unknown as { map: MapLike & { once(type: string, cb: () => void): void; loaded(): boolean } }).map;
          const timer = setTimeout(() => resolve("timeout"), 8000);
          map.once("idle", () => {
            clearTimeout(timer);
            resolve(map.loaded() ? "idle" : "idle-not-loaded");
          });
        }),
    );
    expect(settled).toBe("idle");
  });

  test("Space and E do not enter paint mode while signed out (Batch 4, BUG-50a)", async ({ page }) => {
    await gotoMap(page, PARIS_DEEP_LINK);
    const paintInput = () =>
      page.evaluate(() => {
        const map = (window as unknown as { map: MapLike }).map;
        return { dragPan: map.dragPan.isEnabled(), cursor: map.getCanvas().style.cursor };
      });
    expect(await paintInput()).toEqual({ dragPan: true, cursor: "" });
    await page.keyboard.press("e");
    await page.keyboard.press("Space");
    // Explicit wait: any store update from the keys has committed.
    await flushFrames(page);
    expect(await paintInput()).toEqual({ dragPan: true, cursor: "" });
  });

  test("AUDIT P0b lock-in: hashed /assets chunks are served private, must-revalidate", async ({ page }) => {
    test.skip(PRODUCTION_BACKEND, "the backend runs with NODE_ENV=production (E2E_BACKEND_PRODUCTION=1)");
    const html = await (await page.request.get("/")).text();
    const match = /src="(\/assets\/index-[^"]+\.js)"/.exec(html);
    expect(match, "index.html references a hashed entry chunk").not.toBeNull();
    const asset = await page.request.get(match![1]);
    expect(asset.status()).toBe(200);
    expect(asset.headers()["content-type"]).toContain("javascript");
    expect(asset.headers()["cache-control"]).toBe("private, must-revalidate");
    // The shell itself carries the same header today.
    const shell = await page.request.get("/");
    expect(shell.headers()["cache-control"]).toBe("private, must-revalidate");
  });
  test("AUDIT P0b: hashed /assets/* chunks are served immutable with a long max-age (NODE_ENV=production)", async ({
    page,
  }) => {
    test.skip(!PRODUCTION_BACKEND, "needs a backend with NODE_ENV=production and E2E_BACKEND_PRODUCTION=1");
    const html = await (await page.request.get("/")).text();
    const match = /src="(\/assets\/index-[^"]+\.js)"/.exec(html);
    expect(match, "index.html references a hashed entry chunk").not.toBeNull();
    const asset = await page.request.get(match![1]);
    expect(asset.status()).toBe(200);
    expect(asset.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
    // The shell revalidates, so a deploy reaches every visitor within minutes (audit B-49).
    const shell = await page.request.get("/");
    expect(shell.headers()["cache-control"]).toBe(
      "public, max-age=300, s-maxage=300, stale-while-revalidate=300, stale-if-error=300",
    );
  });
});
