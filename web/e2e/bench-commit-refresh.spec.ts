/**
 * Benchmark helper for audit P-6, second half: which pixel tiles the map
 * re-requests right after a paint commit — NOT part of the normal run:
 * skipped unless E2E_BENCH=1.
 *
 *   E2E_BENCH=1 npx playwright test bench-commit-refresh --reporter=line
 *
 * Signs in as player1 and opens the map near Paris at zoom 12, where three
 * native tiles are in view (1280 × 720). It waits for one periodic refresh
 * (so the next one is about 15 s away), then repaints the centre pixel of
 * the Paris deep link with the colour it does not have — the same pixel and
 * rule as paint.spec.ts (same centre, other zoom) — and counts
 * the pixel-tile requests in the COMMIT_WINDOW_MS after the paint answer.
 * JSON goes to E2E_BENCH_OUT (default test-results/bench/commit-refresh.json).
 */
import fs from "node:fs";
import path from "node:path";
import {
  ACCOUNTS,
  expect,
  gotoMap,
  loginViaApi,
  PAINT_COLORS,
  pixelAtViewportCenter,
  readTilePixel,
  rgbClose,
  test,
} from "./helpers";

const VIEW = "?lat=48.8494&lng=2.3516&zoom=12";
const COMMIT_WINDOW_MS = 3_000;

function tilePath(url: string): string | null {
  const pathname = new URL(url).pathname;
  return pathname.startsWith("/files/s0/tiles/") || pathname.startsWith("/files/s0/overview/") ? pathname : null;
}

test.describe("benchmark: pixel-tile refresh after a paint commit (audit P-6)", () => {
  test.skip(process.env.E2E_BENCH !== "1", "benchmark only: set E2E_BENCH=1");

  test("counts the tile requests right after one commit", async ({ page, context }, testInfo) => {
    test.setTimeout(120_000);
    const requests: Array<{ at: number; path: string }> = [];
    context.on("request", (request) => {
      const tile = tilePath(request.url());
      if (tile) requests.push({ at: Date.now(), path: tile });
    });

    await loginViaApi(page.request, ACCOUNTS.player1);
    await gotoMap(page, VIEW);
    await expect(page.locator("[data-openplace-charges]")).toHaveAttribute("data-openplace-charges", /^\d+$/);
    const readyAt = Date.now();
    const inView = new Set(requests.map((r) => r.path));

    // Wait for one periodic refresh of the tiles in view: the next one is
    // then about 15 s away, far outside the commit window.
    await expect
      .poll(() => new Set(requests.filter((r) => r.at > readyAt).map((r) => r.path)).size, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(inView.size);

    const target = await pixelAtViewportCenter(page);
    expect(target).toMatchObject({ tileX: 1037, tileY: 704 });
    const before = await readTilePixel(page, target.tileX, target.tileY, target.x, target.y);
    const wanted = rgbClose(before, PAINT_COLORS.red.rgb) ? PAINT_COLORS.blue : PAINT_COLORS.red;

    await page.getByRole("button", { name: "Colour palette" }).click();
    await page.getByRole("group", { name: "Colour palette" }).getByRole("button", { name: wanted.name, exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Toggle paint mode" }).click();
    await page.mouse.click(target.clientX, target.clientY);
    await expect(page.locator('[aria-label="1 queued"]')).toBeVisible();

    const paintResponse = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().includes(`/s0/pixel/${target.tileX}/${target.tileY}`),
    );
    await page.getByRole("button", { name: "Paint 1 px" }).click();
    const response = await paintResponse;
    expect(response.request().postDataJSON()).toEqual({ colors: [wanted.index], coords: [target.x, target.y] });
    const committedAt = Date.now();
    await page.waitForTimeout(COMMIT_WINDOW_MS); // the measurement window itself

    const afterCommit = requests.filter((r) => r.at >= committedAt && r.at < committedAt + COMMIT_WINDOW_MS);
    const result = {
      recordedAt: new Date().toISOString(),
      view: VIEW,
      viewport: page.viewportSize(),
      entryChunk: /src="(\/assets\/index-[^"]+\.js)"/.exec(await (await page.request.get("/")).text())?.[1] ?? null,
      tilesInView: [...inView].sort(),
      committedTile: `/files/s0/tiles/${target.tileX}/${target.tileY}.png`,
      commitWindowMs: COMMIT_WINDOW_MS,
      afterCommit: {
        requests: afterCommit.length,
        tiles: [...new Set(afterCommit.map((r) => r.path))].sort(),
      },
    };
    const out = process.env.E2E_BENCH_OUT ?? path.join(testInfo.project.testDir, "..", "test-results", "bench", "commit-refresh.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`[bench] commit refresh → ${out}\n${JSON.stringify({ inView: result.tilesInView.length, afterCommit: result.afterCommit })}`);
  });
});
