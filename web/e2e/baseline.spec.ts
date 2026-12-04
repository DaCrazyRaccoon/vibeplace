/**
 * Flow 8 — the pre-upgrade consistency gate ("an existing user still works").
 *
 * e2e/baseline/*.json are committed, SYNTHETIC fixture files (no real player
 * data, audit X-31): e2e/seed-preview.mjs writes the same values into the
 * stack, and every run compares the live answers against them:
 *   - player1-me.json: the player's GET /me — identity, flags, picture and
 *     favourites exactly; the numbers that only grow as minimums;
 *   - known-pixel.json: one pixel the seed paints as the player, with its
 *     region.
 * A missing file FAILS the test. Nothing is ever recorded from a live stack
 * into the repo.
 */
import fs from "node:fs";
import path from "node:path";
import { ACCOUNTS, expect, fetchMe, fetchPixelInfo, loginViaApi, test, type MeProfile, type PixelInfo } from "./helpers";

/**
 * /me fields an upgrade must not change for an existing account, compared
 * byte for byte. Personal or stack-specific fields are left out on purpose:
 * `id` (auto-increment), `email` / `emailVerified` (encrypted per stack),
 * `allianceId` / `allianceRole` (the seed creates no alliance).
 */
const STABLE_ME_KEYS = [
  "name",
  "role",
  "country",
  "discord",
  "discordUserId",
  "banned",
  "verified",
  "suspensionReason",
  "timeoutUntil",
  "equippedFlag",
  "extraColorsBitmap",
  "flagsBitmap",
  "experiments",
  "isCustomer",
  "needsPhoneVerification",
  "showLastPixel",
  "picture",
] as const;

interface FavouriteBaseline {
  name: string;
  latitude: number;
  longitude: number;
}

interface MeBaseline {
  account: keyof typeof ACCOUNTS;
  stable: Record<(typeof STABLE_ME_KEYS)[number], unknown>;
  /** The seeded favourites; other favourites on the stack are allowed. */
  favoriteLocations: FavouriteBaseline[];
  charges: { cooldownMs: number; boost: string | null; minMax: number };
  /** Numbers that only ever grow for an existing account. */
  progress: { minPixelsPainted: number; minLevel: number; minMaxFavoriteLocations: number };
}

interface PixelBaseline {
  tile: { x: number; y: number };
  pixel: { x: number; y: number };
  region: PixelInfo["region"];
  paintedBy: { account: keyof typeof ACCOUNTS };
}

function readBaseline<T>(name: string): T {
  const file = path.join(test.info().project.testDir, "baseline", name);
  if (!fs.existsSync(file)) {
    throw new Error(
      `[e2e] Baseline file e2e/baseline/${name} is missing. The baseline files are committed, synthetic ` +
        `fixtures: restore it from git, then run "node e2e/seed-preview.mjs" (see e2e/README.md). ` +
        `The suite never records a baseline from a live stack.`,
    );
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function pickStable(me: MeProfile): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of STABLE_ME_KEYS) out[key] = me[key] ?? null;
  return out;
}

test.describe("pre-upgrade consistency baseline", () => {
  test("player1's GET /me matches the synthetic baseline", async ({ page }) => {
    const baseline = readBaseline<MeBaseline>("player1-me.json");
    // The file and this test name the same fields.
    expect(Object.keys(baseline.stable).sort()).toEqual([...STABLE_ME_KEYS].sort());

    await loginViaApi(page.request, ACCOUNTS[baseline.account]);
    const me = await fetchMe(page.request);
    expect(Number.isInteger(me.id) && me.id > 0, `id ${me.id} is a positive integer`).toBe(true);
    expect(me.role).toBe(ACCOUNTS[baseline.account].role);

    // Identity, flags, picture, suspension fields: byte for byte.
    expect(pickStable(me)).toEqual(baseline.stable);
    // The seeded favourites are all there (ids differ per stack).
    const favourites = me.favoriteLocations.map(({ name, latitude, longitude }) => ({ name, latitude, longitude }));
    expect(favourites).toEqual(expect.arrayContaining(baseline.favoriteLocations));
    // Alliance fields exist with the right types.
    expect(me.allianceId === null || Number.isInteger(me.allianceId)).toBe(true);
    expect(typeof me.allianceRole).toBe("string");

    // Charge economy constants.
    expect(me.charges.cooldownMs).toBe(baseline.charges.cooldownMs);
    expect(me.charges.boost).toBe(baseline.charges.boost);
    expect(me.charges.max).toBeGreaterThanOrEqual(baseline.charges.minMax);
    expect(me.charges.count).toBeLessThanOrEqual(me.charges.max);
    // Progress only ever grows (the paint flow adds pixels; nothing removes them).
    expect(me.pixelsPainted).toBeGreaterThanOrEqual(baseline.progress.minPixelsPainted);
    expect(me.level).toBeGreaterThanOrEqual(baseline.progress.minLevel);
    // Favourite cap = base + one slot per 10 display levels: steps up, never down.
    expect(me.maxFavoriteLocations).toBeGreaterThanOrEqual(baseline.progress.minMaxFavoriteLocations);
    expect(Number.isFinite(me.droplets)).toBe(true);
    expect(me.droplets).toBeGreaterThanOrEqual(0);
  });

  test("the seeded pixel keeps its region and painter", async ({ page }) => {
    const baseline = readBaseline<PixelBaseline>("known-pixel.json");
    const meBaseline = readBaseline<MeBaseline>("player1-me.json");
    const painter = ACCOUNTS[baseline.paintedBy.account];
    await loginViaApi(page.request, painter);
    const me = await fetchMe(page.request);

    const info = await fetchPixelInfo(page.request, baseline.tile.x, baseline.tile.y, baseline.pixel.x, baseline.pixel.y);
    // The Region row id is a surrogate key that differs between data sets
    // (preview database vs. a production copy); compare the stable fields.
    const { id: _stackRegionId, ...region } = info.region;
    const { id: _baselineRegionId, ...expectedRegion } = baseline.region;
    expect(region).toEqual(expectedRegion);
    expect(info.paintedBy.id, "painted by the seeded player (run node e2e/seed-preview.mjs)").toBe(me.id);
    expect(info.paintedBy.name).toBe(meBaseline.stable.name);
    // The tile that holds it still serves as a PNG.
    const tile = await page.request.get(`/files/s0/tiles/${baseline.tile.x}/${baseline.tile.y}.png`);
    expect(tile.status()).toBe(200);
    expect(tile.headers()["content-type"]).toContain("image/png");
  });
});
