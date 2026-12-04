/**
 * Benchmark helper for audit P-6 (pixel-tile refresh), "before" and "after"
 * numbers — NOT part of the normal run: skipped unless E2E_BENCH=1.
 *
 *   E2E_BENCH=1 npx playwright test bench-tile-refresh --reporter=line
 *
 * Opens the map signed out (nothing can be painted) at a fixed view, then
 * counts the pixel-tile requests (/files/s0/tiles/… native and
 * /files/s0/overview/… pyramid) and their bytes:
 *   1. idle: E2E_BENCH_IDLE_MS (default 60 000 ms), nothing moves;
 *   2. panning: E2E_BENCH_PAN_MS (default 20 000 ms) of scripted panBy steps
 *      in a closed square, so the view returns to the start.
 * The numbers go as JSON to E2E_BENCH_OUT (default
 * test-results/bench/tile-refresh.json; Playwright empties test-results at
 * the start of every run, so keep a copy elsewhere). E2E_BENCH_VIEW
 * ("lat,lng,zoom", default 48.8494,2.3516,8) changes the view.
 */
import fs from "node:fs";
import path from "node:path";
import type { Request } from "@playwright/test";
import { expect, gotoMap, test, type MapLike } from "./helpers";

const IDLE_MS = Number(process.env.E2E_BENCH_IDLE_MS ?? 60_000);
const PAN_MS = Number(process.env.E2E_BENCH_PAN_MS ?? 20_000);
const [LAT, LNG, ZOOM] = (process.env.E2E_BENCH_VIEW ?? "48.8494,2.3516,8").split(",").map(Number);
/** One panBy step: screen pixels and animation time. */
const PAN_STEPS: Array<[number, number]> = [
  [300, 0],
  [0, 300],
  [-300, 0],
  [0, -300],
];
const PAN_STEP_MS = 800;

interface TileSample {
  url: string;
  kind: "native" | "overview";
  status: number;
  /** Bytes on the wire (encoded body); 0 for a cache hit. */
  transferBytes: number;
  /** Decoded body length. */
  bodyBytes: number;
  failed: boolean;
}

function tileKind(url: string): TileSample["kind"] | null {
  const pathname = new URL(url).pathname;
  if (pathname.startsWith("/files/s0/tiles/")) return "native";
  if (pathname.startsWith("/files/s0/overview/")) return "overview";
  return null;
}

function summarize(samples: TileSample[], durationMs: number) {
  const perMinute = (value: number) => Math.round((value * 60_000) / durationMs);
  const transferBytes = samples.reduce((sum, s) => sum + s.transferBytes, 0);
  const bodyBytes = samples.reduce((sum, s) => sum + s.bodyBytes, 0);
  const byStatus: Record<string, number> = {};
  for (const s of samples) {
    const key = s.failed ? "failed" : String(s.status);
    byStatus[key] = (byStatus[key] ?? 0) + 1;
  }
  return {
    durationMs,
    requests: samples.length,
    native: samples.filter((s) => s.kind === "native").length,
    overview: samples.filter((s) => s.kind === "overview").length,
    uniqueTiles: new Set(samples.map((s) => new URL(s.url).pathname)).size,
    transferBytes,
    bodyBytes,
    byStatus,
    perMinute: { requests: perMinute(samples.length), transferBytes: perMinute(transferBytes), bodyBytes: perMinute(bodyBytes) },
  };
}

test.describe("benchmark: pixel-tile refresh (audit P-6)", () => {
  test.skip(process.env.E2E_BENCH !== "1", "benchmark only: set E2E_BENCH=1");

  test("counts tile requests and bytes while idle and while panning", async ({ page, context, baseURL }, testInfo) => {
    test.setTimeout(IDLE_MS + PAN_MS + 120_000);
    expect(Number.isFinite(LAT) && Number.isFinite(LNG) && Number.isFinite(ZOOM), "E2E_BENCH_VIEW is lat,lng,zoom").toBe(true);

    let phase: "boot" | "idle" | "panning" | "done" = "boot";
    const samples: Record<"idle" | "panning", TileSample[]> = { idle: [], panning: [] };
    const pending = new Set<Promise<void>>();
    const phaseOf = new Map<Request, "idle" | "panning">();

    // Context level: covers requests from the page and from its workers.
    context.on("request", (request) => {
      if ((phase === "idle" || phase === "panning") && tileKind(request.url())) phaseOf.set(request, phase);
    });
    const record = (request: Request, failed: boolean) => {
      const bucket = phaseOf.get(request);
      const kind = tileKind(request.url());
      if (!bucket || !kind) return;
      const job = (async () => {
        const response = failed ? null : await request.response();
        const sizes = failed ? null : await request.sizes().catch(() => null);
        const body = response ? await response.body().catch(() => null) : null;
        samples[bucket].push({
          url: request.url(),
          kind,
          status: response?.status() ?? 0,
          transferBytes: sizes?.responseBodySize ?? 0,
          bodyBytes: body?.length ?? 0,
          failed,
        });
      })();
      pending.add(job);
      void job.finally(() => pending.delete(job));
    };
    context.on("requestfinished", (request) => record(request, false));
    context.on("requestfailed", (request) => record(request, true));

    // Signed out: the paint tools do not exist, the bench cannot paint.
    const view = `?lat=${LAT}&lng=${LNG}&zoom=${ZOOM}`;
    await gotoMap(page, view);
    await expect(page.getByRole("button", { name: "Toggle paint mode" })).toHaveCount(0);

    phase = "idle";
    const idleStart = Date.now();
    await page.waitForTimeout(IDLE_MS); // the measurement window itself, not a wait for a condition
    const idleMs = Date.now() - idleStart;

    phase = "panning";
    const panStart = Date.now();
    let steps = 0;
    while (Date.now() - panStart < PAN_MS) {
      const [dx, dy] = PAN_STEPS[steps % PAN_STEPS.length];
      await page.evaluate(
        ({ dx, dy, duration }) =>
          new Promise<void>((resolve) => {
            const map = (window as unknown as { map: MapLike & { once(type: string, cb: () => void): void; panBy(offset: [number, number], options: { duration: number }): void } }).map;
            map.once("moveend", () => resolve());
            map.panBy([dx, dy], { duration });
          }),
        { dx, dy, duration: PAN_STEP_MS },
      );
      steps += 1;
    }
    const panMs = Date.now() - panStart;
    phase = "done";
    await Promise.all([...pending]);

    const result = {
      recordedAt: new Date().toISOString(),
      baseURL,
      view: { lat: LAT, lng: LNG, zoom: ZOOM },
      viewport: page.viewportSize(),
      entryChunk: /src="(\/assets\/index-[^"]+\.js)"/.exec(await (await page.request.get("/")).text())?.[1] ?? null,
      panning: { steps, stepPx: 300, stepMs: PAN_STEP_MS },
      idle: summarize(samples.idle, idleMs),
      panned: summarize(samples.panning, panMs),
    };
    const out = process.env.E2E_BENCH_OUT ?? path.join(testInfo.project.testDir, "..", "test-results", "bench", "tile-refresh.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    await testInfo.attach("tile-refresh.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
    console.log(`[bench] tile refresh → ${out}\n${JSON.stringify({ idle: result.idle.perMinute, panned: result.panned.perMinute })}`);
  });
});
