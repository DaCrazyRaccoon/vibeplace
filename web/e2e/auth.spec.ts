/**
 * Flows 2 and 7 — sign in through the login page, the account menu mirrors
 * GET /me, sign out returns to the signed-out state; plus the signed-out
 * route guards and the login error paths.
 */
import type { Page, Request, Route } from "@playwright/test";
import {
  ACCOUNTS,
  accountMenuButton,
  displayedLevel,
  expect,
  fetchMe,
  gotoMap,
  loginViaApi,
  loginViaForm,
  pixelsToNextLevel,
  test,
  toastWithText,
  waitForMapReady,
} from "./helpers";

test.describe("login", () => {
  test("signs in as player1 from the form; the account menu shows the profile from /me", async ({ page }) => {
    // Profile snapshot through the API, the numbers the menu must show.
    await loginViaApi(page.request, ACCOUNTS.player1);
    const me = await fetchMe(page.request);
    expect(me.role).toBe("user");

    // Then the real UI path: the login form. The shell's account slot shows
    // that the page's boot /me has answered and the form is hydrated.
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
    await page.locator("#username").fill(ACCOUNTS.player1.username);
    await page.locator("#password").fill(ACCOUNTS.player1.password);
    await page.locator("form button[type=submit]").click();
    await page.waitForURL((url) => url.pathname === "/");
    await waitForMapReady(page);
    const button = accountMenuButton(page);
    await expect(button).toBeVisible();

    // The trigger shows the DISPLAY name (nickname || name), not the login.
    await expect(button).toContainText(me.name);
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveCount(0);

    await button.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const level = displayedLevel(me.pixelsPainted);
    await expect(menu).toContainText(
      `#${me.id} · Level ${level} · ${me.pixelsPainted.toLocaleString("en-US")} px painted`,
    );
    const next = pixelsToNextLevel(me.pixelsPainted);
    await expect(menu).toContainText(
      `${me.droplets.toLocaleString("en-US")} droplets · ${next.count} px to level ${next.level}`,
    );
    await expect(menu.getByRole("menuitem", { name: "Favourite locations" })).toContainText(
      String(me.favoriteLocations.length),
    );
    for (const item of ["Notifications", "Store", "Account & security", "Sign out"]) {
      await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
    }
    // A plain player gets no staff entries.
    await expect(menu.getByRole("menuitem", { name: "Moderation" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Admin area" })).toHaveCount(0);
  });

  test("the level ring announces the pixels missing to the next level", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    const me = await fetchMe(page.request);
    await gotoMap(page);
    await expect(accountMenuButton(page)).toBeVisible();
    const next = pixelsToNextLevel(me.pixelsPainted);
    await expect(page.getByRole("img", { name: `${next.count} px to level ${next.level}` })).toBeVisible();
  });

  test("rejects a wrong password with the server message and stays signed out", async ({ page }) => {
    await loginViaForm(page, { ...ACCOUNTS.player1, password: "definitely-wrong" });
    await expect(page.getByText("Invalid username or password")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/login");
    expect((await page.request.get("/me")).status()).toBe(401);
  });

  test("honours a same-origin ?r= return path after sign-in", async ({ page }) => {
    await loginViaForm(page, ACCOUNTS.player1, "?r=%2Faccount");
    await page.waitForURL((url) => url.pathname === "/account");
    // The content shell's account slot shows the same display name.
    const slot = page.getByRole("button", { name: "Account", exact: true });
    await expect(slot).toBeVisible();
    const me = await fetchMe(page.request);
    await expect(slot).toContainText(me.name);
  });

  test("a ?r= value that is not a same-origin path (//evil.com, https://…) falls back to / (Batch 3, BUG-6)", async ({
    page,
    baseURL,
  }) => {
    await loginViaForm(page, ACCOUNTS.player1, "?r=%2F%2Fevil.com");
    await page.waitForURL((url) => url.pathname === "/");
    expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
    await expect(page.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
  });

  test("GET /me answers 401 with the Unauthorized body when no session exists", async ({ page }) => {
    const res = await page.request.get("/me");
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized", status: 401 });
  });

  test("a login body without credentials answers 400 with the validation message", async ({ page }) => {
    const res = await page.request.post("/login", { data: {} });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: "Username and password required" });
  });
  test("a malformed JSON login body answers 400 with a JSON error body (Batch 3, BUG-15)", async ({ page }) => {
    // A Buffer goes out byte-for-byte (Playwright JSON-encodes a STRING under
    // a JSON content-type, which the server reads as a valid JSON string).
    const res = await page.request.post("/login", {
      headers: { "content-type": "application/json" },
      data: Buffer.from("{bad"),
    });
    expect(res.status()).toBe(400);
    expect(res.headers()["content-type"] ?? "").toContain("application/json");
    expect(await res.json()).toEqual({ error: "Invalid JSON format" });

    // The same bytes under application/octet-stream are never parsed: the
    // handler sees no body and answers the validation message.
    const raw = await page.request.post("/login", {
      headers: { "content-type": "application/octet-stream" },
      data: Buffer.from("{bad"),
    });
    expect(raw.status()).toBe(400);
    expect(await raw.json()).toEqual({ error: "Username and password required" });
  });

  test("/login type-checks username and password and answers 400 for non-strings (Batch 3, BUG-34j)", async ({ page }) => {
    for (const data of [
      { username: 123, password: 123 },
      { username: ["a"], password: "x" },
      { username: ACCOUNTS.player1.username, password: null },
      [],
    ]) {
      const res = await page.request.post("/login", { data });
      expect(res.status(), JSON.stringify(data)).toBe(400);
      expect(await res.json()).toEqual({ error: "Username and password required" });
    }
  });
});

test.describe("logout", () => {
  test("Sign out from the map account menu returns to the signed-out state", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    await gotoMap(page);
    await expect(accountMenuButton(page)).toBeVisible();

    await accountMenuButton(page).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(toastWithText(page, "Signed out.")).toBeVisible();
    await expect(accountMenuButton(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveCount(2);
    await expect(page.getByText("Sign in to paint on the canvas.")).toBeVisible();
    // The cookie session is gone for the whole context, not just the UI.
    expect((await page.request.get("/me")).status()).toBe(401);
    // The map itself stays put — logout does not navigate.
    expect(new URL(page.url()).pathname).toBe("/");
  });
  test("signing out closes the /live stream, never re-opens it, and the next session opens its own (AUDIT BUG-35)", async ({
    page,
  }) => {
    // Page timers run on Playwright's clock: it flows like real time, and the
    // test can jump it past the longest reconnect back-off (30 s, lib/live.ts)
    // instead of sleeping.
    await page.clock.install();
    const live = trackLiveStreams(page);

    await loginViaApi(page.request, ACCOUNTS.player1);
    await gotoMap(page);
    await expect(accountMenuButton(page)).toBeVisible();
    // A signed-in tab holds exactly one stream, and the server accepted it.
    await expect.poll(() => live.open()).toBe(1);
    await expect.poll(() => live.statuses()).toEqual([200]);

    await accountMenuButton(page).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(toastWithText(page, "Signed out.")).toBeVisible();

    // The client closes the stream (the request ends as aborted) ...
    await expect.poll(() => live.open()).toBe(0);
    // ... and no timer opens a new one: run every pending page timer, then
    // wait for a later page request so a stray /live would already show.
    await page.clock.fastForward("01:00");
    await pageRequestBarrier(page);
    expect(live.total()).toBe(1);

    // The next session in the SAME tab (module state kept: client-side
    // navigation only) opens its own stream.
    await page.getByRole("link", { name: "Sign in" }).first().click();
    await page.waitForURL((url) => url.pathname === "/login");
    await page.locator("#username").fill(ACCOUNTS.staffadmin.username);
    await page.locator("#password").fill(ACCOUNTS.staffadmin.password);
    await page.locator("form button[type=submit]").click();
    await page.waitForURL((url) => url.pathname === "/");
    await expect(accountMenuButton(page)).toBeVisible();
    await expect.poll(() => live.open()).toBe(1);
    await expect.poll(() => live.statuses()).toEqual([200, 200]);
    expect(live.total()).toBe(2);
  });
});

/** Counts the page's GET /live requests and which of them are still open. */
function trackLiveStreams(page: Page) {
  const open = new Set<Request>();
  const all: Request[] = [];
  const statuses = new Map<Request, number>();
  const isLive = (request: Request) => new URL(request.url()).pathname === "/live";
  page.on("request", (request) => {
    if (!isLive(request)) return;
    all.push(request);
    open.add(request);
  });
  page.on("response", (response) => {
    if (isLive(response.request())) statuses.set(response.request(), response.status());
  });
  // An EventSource closed by the client ends as a failed (aborted) request.
  page.on("requestfailed", (request) => open.delete(request));
  page.on("requestfinished", (request) => open.delete(request));
  return {
    open: () => open.size,
    total: () => all.length,
    statuses: () => all.map((request) => statuses.get(request) ?? 0),
  };
}

/**
 * Explicit wait for a negative network check: the page issues a request
 * AFTER anything it could have started before, and the test waits until
 * Playwright has seen it.
 */
async function pageRequestBarrier(page: Page): Promise<void> {
  const marker = `/?e2e-barrier=${Date.now()}`;
  const seen = page.waitForRequest((request) => request.url().endsWith(marker));
  await page.evaluate((url) => void fetch(url).catch(() => undefined), marker);
  await seen;
}

test.describe("route guards (signed out)", () => {
  for (const path of ["/moderation", "/admin", "/account", "/admin/users?page=2"]) {
    test(`a direct load of ${path} redirects to /login with the return path`, async ({ page }) => {
      await page.goto(path);
      await page.waitForURL((url) => url.pathname === "/login");
      expect(new URL(page.url()).searchParams.get("r")).toBe(path);
      await expect(page.locator("#username")).toBeVisible();
    });
  }
});

/**
 * Boot of a guarded route on a FULL page load. `App` and `RequireRole`
 * share one in-flight `refresh()`, so the boot sends ONE GET /me, and a
 * failed refresh keeps a user that is already known (audit BUG-41). The
 * direct-load role gates themselves (403 page) are in staff.spec.ts.
 */
test.describe("route guards (signed in, full page load)", () => {
  const SERVER_ERROR = {
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ error: "Internal Server Error", status: 500 }),
  };

  function isGetMe(route: Route): boolean {
    const request = route.request();
    return request.method() === "GET" && new URL(request.url()).pathname === "/me";
  }

  test("a guarded route hydrates the session with a single GET /me on boot (Batch 4, BUG-41/F3-A-3)", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.staffadmin);
    const sequence: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/me") sequence.push("request");
    });
    page.on("response", (response) => {
      if (response.request().method() === "GET" && new URL(response.url()).pathname === "/me") sequence.push("response");
    });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Administration" })).toBeVisible();
    await expect.poll(() => sequence.filter((entry) => entry === "response").length).toBe(1);
    expect(sequence).toEqual(["request", "response"]);
  });

  test("a transient 500 on the boot /me is retried and the player stays signed in (Batch 4, BUG-41)", async ({
    page,
  }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    let served = 0;
    await page.route("**/me", (route) => {
      if (!isGetMe(route)) return route.fallback();
      served += 1;
      // The first call fails at once; the retry is real.
      return served === 1 ? route.fulfill(SERVER_ERROR) : route.fallback();
    });
  
    await page.goto("/moderation");
    // /moderation is staff-only: a signed-in player sees the 403 page and
    // stays signed in (no /login redirect). The retry took one extra /me.
    const account = page.getByRole("button", { name: "Account", exact: true });
    await expect(account).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/moderation");
    await expect(page.locator("#username")).toHaveCount(0);
    expect(served).toBe(2);
    const me = await fetchMe(page.request);
    await expect(account).toContainText(me.name);
  });

  test("a guarded page boots with one /me and keeps the session on a later transient failure (Batch 4, BUG-41)", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    let served = 0;
    await page.route("**/me", async (route) => {
      if (!isGetMe(route)) return route.fallback();
      served += 1;
      // Any refresh after the boot one fails; the cached user must survive it.
      if (served > 1) return route.fulfill(SERVER_ERROR);
      return route.fallback();
    });
  
    await page.goto("/moderation");
    await expect(page.getByRole("heading", { name: "Access restricted" })).toBeVisible();
    expect(served).toBe(1);
    // Trigger a refresh the way the app does after a 401 broadcast: it answers 500 here.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("openplace:unauthorized")));
    await expect.poll(() => served).toBe(2);
    await expect(page.getByRole("heading", { name: "Access restricted" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/moderation");
    const me = await fetchMe(page.request);
    await expect(page.getByRole("button", { name: "Account", exact: true })).toContainText(me.name);
  });
});
