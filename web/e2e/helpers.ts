/**
 * Shared helpers for the Playwright flows (area TE1).
 *
 * Everything here mirrors what the app does TODAY. Nothing is imported from
 * src/ so the suite stays independent of the code it exercises — the small
 * bits of game math (coordinates, level formula, palette entries) are copied
 * verbatim from src/game so a refactor that changes them is caught here.
 */
import {
  expect,
  test as base,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

/* ------------------------------------------------------------------ */
/* Target stack and accounts (environment, preview-stack defaults)      */
/* ------------------------------------------------------------------ */
// The ONE place the suite reads its environment. e2e/README.md lists the
// variables; e2e/seed-preview.mjs reads the same names.

/** The local preview stack (start-preview.cmd). */
export const DEFAULT_BASE_URL = "http://localhost:3010";
/** Password of the preview accounts (start-preview.cmd, e2e/seed-preview.mjs). */
export const DEFAULT_PASSWORD = "preview1234";

/** Hosts the suite may drive without E2E_ALLOW_REMOTE=1 (URL.hostname form). */
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/**
 * The suite signs in, paints pixels and reads staff data, so it must never
 * reach a live server by accident: any host other than localhost,
 * 127.0.0.1 or [::1] is refused unless E2E_ALLOW_REMOTE=1.
 */
export function assertLocalBaseUrl(baseURL: string): void {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error(`[e2e] E2E_BASE_URL is not a valid URL: ${JSON.stringify(baseURL)}`);
  }
  if (LOCAL_HOSTNAMES.has(url.hostname) || readEnv("E2E_ALLOW_REMOTE") === "1") return;
  throw new Error(
    `[e2e] Refusing to run against ${url.origin}: the suite signs in, paints pixels and changes data. ` +
      `Only localhost, 127.0.0.1 and [::1] are allowed. Set E2E_ALLOW_REMOTE=1 to override on purpose ` +
      `(never against production).`,
  );
}

/** E2E_BASE_URL (checked by assertLocalBaseUrl) or the local preview stack. */
export function resolveBaseUrl(): string {
  const baseURL = readEnv("E2E_BASE_URL") ?? DEFAULT_BASE_URL;
  assertLocalBaseUrl(baseURL);
  return baseURL;
}

export interface Account {
  username: string;
  password: string;
  role: "user" | "moderator" | "admin";
}

function accountFromEnv(userVar: string, passwordVar: string, username: string, role: Account["role"]): Account {
  return {
    username: readEnv(userVar) ?? username,
    password: readEnv(passwordVar) ?? readEnv("E2E_PASSWORD") ?? DEFAULT_PASSWORD,
    role,
  };
}

/**
 * The accounts the flows sign in with (create them with
 * e2e/seed-preview.mjs). User ids differ from stack to stack: read them
 * from GET /me, never hard-code them.
 */
export const ACCOUNTS: Readonly<Record<"player1" | "staffadmin" | "modtester", Account>> = {
  player1: accountFromEnv("E2E_PLAYER", "E2E_PLAYER_PASSWORD", "player1", "user"),
  staffadmin: accountFromEnv("E2E_ADMIN", "E2E_ADMIN_PASSWORD", "staffadmin", "admin"),
  modtester: accountFromEnv("E2E_MODERATOR", "E2E_MODERATOR_PASSWORD", "modtester", "moderator"),
};

/* ------------------------------------------------------------------ */
/* Server shapes the flows read (api/types.ts, field names verbatim)    */
/* ------------------------------------------------------------------ */

export interface MeProfile {
  id: number;
  /** nickname || name — the UI shows THIS, not the login name. */
  name: string;
  role: string;
  droplets: number;
  pixelsPainted: number;
  level: number;
  charges: { cooldownMs: number; count: number; max: number; boost: string | null };
  favoriteLocations: Array<{ id: number; name: string; latitude: number; longitude: number }>;
  /** Base cap + one slot per 10 display levels — grows with pixelsPainted. */
  maxFavoriteLocations: number;
  [key: string]: unknown;
}

export interface PixelInfo {
  region: { id: number; cityId: number; name: string; number: number; countryId: number; flagId: number };
  paintedBy: { id: number; name?: string; paintedAt?: string; [key: string]: unknown };
}

export interface LeaderboardEntry {
  id: number;
  name?: string;
  pixelsPainted: number;
  lastLatitude?: number | null;
  lastLongitude?: number | null;
  [key: string]: unknown;
}

/** The MapLibre surface reached through `window.map` (MapView exposes it). */
export interface MapLike {
  isStyleLoaded(): boolean;
  isSourceLoaded(id: string): boolean;
  loaded(): boolean;
  on(type: string, listener: () => void): void;
  off(type: string, listener: () => void): void;
  getLayer(id: string): unknown;
  getSource(id: string): unknown;
  getPaintProperty(layer: string, name: string): unknown;
  getLayoutProperty(layer: string, name: string): unknown;
  getZoom(): number;
  getCenter(): { lng: number; lat: number };
  getCanvas(): HTMLCanvasElement;
  unproject(point: [number, number]): { lng: number; lat: number };
  project(lngLat: [number, number]): { x: number; y: number };
  dragPan: { isEnabled(): boolean };
}

/* ------------------------------------------------------------------ */
/* Hermetic browser: no request ever leaves the preview stack            */
/* ------------------------------------------------------------------ */

/** Minimal valid MapLibre style served in place of the OpenFreeMap basemap. */
const EMPTY_STYLE = { version: 8, sources: {}, layers: [] };

/**
 * Same-origin requests pass through; the basemap style is answered with an
 * empty style (so the map still fires `load` and adds its custom layers);
 * every other host (satellite tiles, sprites, fonts, …) is aborted.
 */
export async function blockExternal(context: BrowserContext, baseURL: string): Promise<void> {
  const origin = new URL(baseURL).origin;
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url === origin || url.startsWith(`${origin}/`)) return route.fallback();
    if (/^https:\/\/tiles\.openfreemap\.org\/styles\//.test(url)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(EMPTY_STYLE),
      });
    }
    return route.abort("blockedbyclient");
  });
}

/** AboutDialog's first-visit flag (src/components/map/AboutDialog.tsx). */
export const ABOUT_SEEN_KEY = "openplace:about:seen";

/**
 * Every test runs as a RETURNING visitor: the welcome dialog auto-opens
 * 800 ms after the map mounts when this flag is missing, and as a modal it
 * hides the whole chrome from role queries and intercepts clicks. The
 * first-visit behaviour itself is covered by an explicit test that opens
 * its own context without this script.
 */
export async function markAboutSeen(context: BrowserContext): Promise<void> {
  await context.addInitScript((key: string) => {
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      /* storage unavailable */
    }
  }, ABOUT_SEEN_KEY);
}

export const test = base.extend<{ hermetic: void }>({
  hermetic: [
    async ({ context, baseURL }, use) => {
      // Second guard for a spec that overrides baseURL with test.use().
      const target = baseURL ?? DEFAULT_BASE_URL;
      assertLocalBaseUrl(target);
      await blockExternal(context, target);
      await markAboutSeen(context);
      await use();
    },
    { auto: true },
  ],
});

export { expect };

/* ------------------------------------------------------------------ */
/* Session helpers (cookie session shared by page + page.request)       */
/* ------------------------------------------------------------------ */

export async function loginViaApi(request: APIRequestContext, account: Account): Promise<void> {
  const res = await request.post("/login", {
    data: { username: account.username, password: account.password },
  });
  expect(res.status(), `POST /login as ${account.username}`).toBe(200);
  expect(await res.json()).toEqual({ success: true });
}

/**
 * GET /me through the API context. Safe at any time: the backend reports
 * the recharged charge count without writing it (audit P26/D24), so a
 * concurrent /me from the page cannot make this call fail.
 */
export async function fetchMe(request: APIRequestContext): Promise<MeProfile> {
  const res = await request.get("/me");
  expect(res.status(), "GET /me").toBe(200);
  return (await res.json()) as MeProfile;
}

export async function fetchPixelInfo(
  request: APIRequestContext,
  tileX: number,
  tileY: number,
  x: number,
  y: number,
): Promise<PixelInfo> {
  const res = await request.get(`/s0/pixel/${tileX}/${tileY}?x=${x}&y=${y}`);
  expect(res.status(), `GET /s0/pixel/${tileX}/${tileY}?x=${x}&y=${y}`).toBe(200);
  return (await res.json()) as PixelInfo;
}

/** Sign in through the real login form (the UI path, not the API shortcut). */
export async function loginViaForm(page: Page, account: Account, query = ""): Promise<void> {
  await page.goto(`/login${query}`);
  await page.locator("#username").fill(account.username);
  await page.locator("#password").fill(account.password);
  await page.locator("form button[type=submit]").click();
}

/* ------------------------------------------------------------------ */
/* Map page helpers                                                    */
/* ------------------------------------------------------------------ */

/** Fixed deep link near Paris used by the paint flow (zoom ≥ native 11). */
export const PARIS_DEEP_LINK = "?lat=48.8494&lng=2.3516&zoom=17.5";

/**
 * Ready = `window.map` exists, the pixel-tile layer was added (happens on
 * MapLibre's `load`) and the pixel-tile source has its tiles for the view.
 *
 * Deliberately NOT `isStyleLoaded()` / `loaded()`: PaintLayer's `styledata`
 * handler calls `moveLayer` unconditionally (audit P1), so the style is
 * re-marked dirty every frame and PaintLayer's per-frame `sync()` pushes
 * `setData` into its GeoJSON preview source. A probe on the live page saw
 * `isStyleLoaded()` true in 2 of ~340 frames and `loaded()` in none, so a
 * per-frame poll on either is a lottery. `isSourceLoaded` looks at the
 * pixel-tile source alone (true in ~335 of ~340 frames).
 */
export async function waitForMapReady(page: Page): Promise<void> {
  await page.locator(".maplibregl-canvas").waitFor();
  await page.waitForFunction(() => {
    const map = (window as unknown as { map?: MapLike }).map;
    if (!map) return false;
    if (!map.getLayer("openplace-pixel-tiles") || !map.getSource("openplace-pixel-tiles")) return false;
    return map.isSourceLoaded("openplace-pixel-tiles");
  });
}

export async function gotoMap(page: Page, query = ""): Promise<void> {
  await page.goto(`/${query}`);
  await waitForMapReady(page);
}

/**
 * Explicit wait for NEGATIVE checks (no fixed sleep): the page runs
 * `frames` animation frames and then one macrotask. A store update from an
 * input event commits in a microtask and its passive effects flush before
 * the next frame, so whatever the input could have changed has changed by
 * the time this resolves. Needs a running page clock (not paused).
 */
export async function flushFrames(page: Page, frames = 2): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const step = (left: number) => {
          if (left <= 0) {
            window.setTimeout(resolve, 0);
            return;
          }
          window.requestAnimationFrame(() => step(left - 1));
        };
        step(count);
      }),
    frames,
  );
}

export function pixelLayerOpacity(page: Page): Promise<unknown> {
  return page.evaluate(() =>
    (window as unknown as { map: MapLike }).map.getPaintProperty("openplace-pixel-tiles", "raster-opacity"),
  );
}

export function accountMenuButton(page: Page): Locator {
  // aria-label is "Account menu" or "Account menu — N unread notifications".
  return page.getByRole("button", { name: /^Account menu/ });
}

export function toastWithText(page: Page, text: string): Locator {
  return page.locator("[data-sonner-toast]").filter({ hasText: text });
}

/** Value span of a stat tile: `<span>value</span><span>label</span>`. */
export function statValue(page: Page, label: string): Locator {
  return page.getByText(label, { exact: true }).locator("xpath=preceding-sibling::span[1]");
}

/* ------------------------------------------------------------------ */
/* Game math copied from src/game (coords.ts, levels.ts, palette.ts)    */
/* ------------------------------------------------------------------ */

export const TILE_SIZE = 1000;
export const WORLD_PIXELS = 2048 * TILE_SIZE;

/** Integer level shown in the account menu: floor((px / 30) ** 0.65 + 1). */
export function displayedLevel(pixelsPainted: number): number {
  return Math.floor((pixelsPainted / 30) ** 0.65 + 1);
}

/** "{count} px to level {level}" label of the level ring. */
export function pixelsToNextLevel(pixelsPainted: number): { count: number; level: number } {
  const current = displayedLevel(pixelsPainted);
  const nextLevelPixels = Math.ceil(30 * (current + 1 - 1) ** (1 / 0.65));
  return { count: Math.max(0, nextLevelPixels - pixelsPainted), level: current + 1 };
}

export interface PaintColor {
  index: number;
  name: string;
  rgb: readonly [number, number, number];
}

/** Two free palette entries the paint flow alternates between. */
export const PAINT_COLORS = {
  red: { index: 7, name: "Red", rgb: [237, 28, 36] },
  blue: { index: 19, name: "Blue", rgb: [64, 147, 228] },
} as const satisfies Record<string, PaintColor>;

export function rgbClose(a: readonly number[], b: readonly number[], tolerance = 8): boolean {
  return (
    Math.abs(a[0] - b[0]) <= tolerance &&
    Math.abs(a[1] - b[1]) <= tolerance &&
    Math.abs(a[2] - b[2]) <= tolerance
  );
}

export interface TargetPixel {
  tileX: number;
  tileY: number;
  x: number;
  y: number;
  globalX: number;
  globalY: number;
  /** Screen position of the pixel centre (page.mouse coordinates). */
  clientX: number;
  clientY: number;
}

/**
 * The game pixel under the viewport centre, plus where to click to hit it.
 * Replicates PaintInputLayer.toPoint (unproject → lngLatToGlobalPixel →
 * floor) and then projects the pixel CENTRE back to the screen.
 */
export function pixelAtViewportCenter(page: Page): Promise<TargetPixel> {
  return page.evaluate(
    ({ WORLD, TILE }) => {
      const map = (window as unknown as { map: MapLike }).map;
      const canvas = map.getCanvas();
      const rect = canvas.getBoundingClientRect();
      const center = map.unproject([rect.width / 2, rect.height / 2]);
      const wrapLng = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
      const lat = Math.min(85.05112878, Math.max(-85.05112878, center.lat));
      const gxF = ((wrapLng(center.lng) + 180) / 360) * WORLD;
      const latRad = (lat * Math.PI) / 180;
      const gyF = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * WORLD;
      const globalX = Math.floor(gxF);
      const globalY = Math.floor(gyF);
      const centreLng = ((globalX + 0.5) / WORLD) * 360 - 180;
      const centreLat =
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (globalY + 0.5)) / WORLD))) * 180) / Math.PI;
      const point = map.project([centreLng, centreLat]);
      return {
        tileX: Math.floor(globalX / TILE),
        tileY: Math.floor(globalY / TILE),
        x: globalX % TILE,
        y: globalY % TILE,
        globalX,
        globalY,
        clientX: rect.left + point.x,
        clientY: rect.top + point.y,
      };
    },
    { WORLD: WORLD_PIXELS, TILE: TILE_SIZE },
  );
}

/* ------------------------------------------------------------------ */
/* Tile helpers                                                        */
/* ------------------------------------------------------------------ */

export function tilePath(tileX: number, tileY: number): string {
  return `/files/s0/tiles/${tileX}/${tileY}.png`;
}

export async function fetchTileBytes(
  request: APIRequestContext,
  tileX: number,
  tileY: number,
): Promise<Buffer> {
  const res = await request.get(tilePath(tileX, tileY), { headers: { "cache-control": "no-cache" } });
  expect(res.status(), `GET ${tilePath(tileX, tileY)}`).toBe(200);
  expect(res.headers()["content-type"]).toContain("image/png");
  return res.body();
}

/** Decode ONE pixel of a tile PNG in the browser (canvas readback). */
export function readTilePixel(
  page: Page,
  tileX: number,
  tileY: number,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  return page.evaluate(
    async ({ url, px, py }) => {
      const res = await fetch(url, { cache: "no-store", credentials: "include" });
      if (!res.ok) throw new Error(`tile ${url} answered ${res.status}`);
      const bitmap = await createImageBitmap(await res.blob(), {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("2d context unavailable");
      ctx.drawImage(bitmap, 0, 0);
      const d = ctx.getImageData(px, py, 1, 1).data;
      return [d[0], d[1], d[2], d[3]] as [number, number, number, number];
    },
    { url: `${tilePath(tileX, tileY)}?_=${Date.now()}`, px: x, py: y },
  );
}
