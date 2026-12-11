/**
 * Flow 4 — paint one pixel as player1 at a fixed deep link near Paris:
 * pick a colour, enter paint mode, click the map at zoom 17.5, submit, and
 * prove the change through the tile PNG bytes, a decoded tile pixel and the
 * pixel-info API. Every run repaints the SAME pixel with the colour it does
 * not currently have, so the check stays meaningful run after run.
 */
import {
  ACCOUNTS,
  accountMenuButton,
  expect,
  fetchMe,
  fetchPixelInfo,
  fetchTileBytes,
  gotoMap,
  loginViaApi,
  PAINT_COLORS,
  PARIS_DEEP_LINK,
  pixelAtViewportCenter,
  readTilePixel,
  rgbClose,
  test,
  toastWithText,
  type MapLike,
  type MeProfile,
} from "./helpers";

const dragPanEnabled = (page: Parameters<typeof gotoMap>[0]) =>
  page.evaluate(() => (window as unknown as { map: MapLike }).map.dragPan.isEnabled());

test.describe("paint one pixel (player1, near Paris)", () => {
  /** player1's profile, read before the map opens (the paint changes it). */
  let me: MeProfile;

  test.beforeEach(async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    me = await fetchMe(page.request);
    await gotoMap(page, PARIS_DEEP_LINK);
    await expect(accountMenuButton(page)).toBeVisible();
    // The charge HUD is hydrated once /me landed — the paint tools are live.
    await expect(page.locator("[data-openplace-charges]")).toHaveAttribute("data-openplace-charges", /^\d+$/);
    await expect(page.getByRole("button", { name: "Toggle paint mode" })).toHaveAttribute("aria-pressed", "false");
  });

  test("queues the centre pixel, submits it, and the tile bytes + pixel info change", async ({ page }) => {
    test.setTimeout(90_000);
    const target = await pixelAtViewportCenter(page);
    expect(target).toMatchObject({ tileX: 1037, tileY: 704 });

    const beforeBytes = await fetchTileBytes(page.request, target.tileX, target.tileY);
    const before = await readTilePixel(page, target.tileX, target.tileY, target.x, target.y);
    // Alternate: whatever colour is there now, paint the other one.
    const wanted = rgbClose(before, PAINT_COLORS.red.rgb) ? PAINT_COLORS.blue : PAINT_COLORS.red;

    // Choose the colour BEFORE arming the brush: with paint mode off, Escape
    // only closes the popover (PaintLayer's Escape would unequip the tool).
    await page.getByRole("button", { name: "Colour palette" }).click();
    const palette = page.getByRole("group", { name: "Colour palette" });
    await expect(palette).toBeVisible();
    const swatch = palette.getByRole("button", { name: wanted.name, exact: true });
    await swatch.click();
    await expect(swatch).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    const modeButton = page.getByRole("button", { name: "Toggle paint mode" });
    await modeButton.click();
    await expect(modeButton).toHaveAttribute("aria-pressed", "true");
    await expect(modeButton).toHaveAttribute("title", /^Painting on/);
    await expect.poll(() => dragPanEnabled(page)).toBe(false);

    await page.mouse.click(target.clientX, target.clientY);
    await expect(page.locator('[aria-label="1 queued"]')).toBeVisible();

    const submit = page.getByRole("button", { name: "Paint 1 px" });
    await expect(submit).toBeEnabled();
    const paintResponse = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && res.url().includes(`/s0/pixel/${target.tileX}/${target.tileY}`),
    );
    // Audit P-6: the map re-requests the committed tile right after the commit.
    const tileRequests: number[] = [];
    page.on("request", (request) => {
      if (request.url().includes(`/files/s0/tiles/${target.tileX}/${target.tileY}.png`)) tileRequests.push(Date.now());
    });
    await submit.click();
    const response = await paintResponse;
    const committedAt = Date.now();
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ painted: 1 });
    expect(response.request().postDataJSON()).toEqual({ colors: [wanted.index], coords: [target.x, target.y] });

    await expect(toastWithText(page, "Painted 1 px!")).toBeVisible();
    await expect.poll(() => tileRequests.filter((at) => at >= committedAt - 1_000).length).toBeGreaterThan(0);
    await expect(page.locator('[aria-label="0 queued"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Paint 0 px" })).toBeDisabled();
    // The brush stays equipped after a commit.
    await expect(modeButton).toHaveAttribute("aria-pressed", "true");

    const afterBytes = await fetchTileBytes(page.request, target.tileX, target.tileY);
    expect(afterBytes.equals(beforeBytes), "tile PNG bytes changed").toBe(false);
    const after = await readTilePixel(page, target.tileX, target.tileY, target.x, target.y);
    expect(after[3]).toBe(255);
    expect(rgbClose(after, wanted.rgb), `pixel is ${wanted.name}, got ${after.join(",")}`).toBe(true);

    const info = await fetchPixelInfo(page.request, target.tileX, target.tileY, target.x, target.y);
    expect(info.region.name).toBe("Paris");
    expect(info.paintedBy.id).toBe(me.id);
    expect(info.paintedBy.name).toBe(me.name);
    expect(typeof info.paintedBy.paintedAt).toBe("string");
    expect(Date.now() - new Date(info.paintedBy.paintedAt!).getTime()).toBeLessThan(120_000);
  });

  test("Escape unequips the brush but keeps the queue; Cancel discards it", async ({ page }) => {
    const target = await pixelAtViewportCenter(page);
    const modeButton = page.getByRole("button", { name: "Toggle paint mode" });
    await modeButton.click();
    await expect.poll(() => dragPanEnabled(page)).toBe(false);
    await page.mouse.click(target.clientX, target.clientY);
    await expect(page.locator('[aria-label="1 queued"]')).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(modeButton).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => dragPanEnabled(page)).toBe(true);
    await expect(page.locator('[aria-label="1 queued"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Paint 1 px" })).toBeEnabled();

    await page.getByRole("button", { name: "Discard queued pixels (Esc)" }).click();
    await expect(page.locator('[aria-label="0 queued"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Paint 0 px" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Discard queued pixels (Esc)" })).toBeDisabled();
  });

  test("the eraser button and E are mutually exclusive tools", async ({ page }) => {
    const brush = page.getByRole("button", { name: "Toggle paint mode" });
    const eraser = page.getByRole("button", { name: "Eraser (E)" });
    await expect(eraser).toHaveAttribute("aria-pressed", "false");

    await eraser.click();
    await expect(eraser).toHaveAttribute("aria-pressed", "true");
    await expect(brush).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => dragPanEnabled(page)).toBe(false);

    await brush.click();
    await expect(brush).toHaveAttribute("aria-pressed", "true");
    await expect(eraser).toHaveAttribute("aria-pressed", "false");

    // E re-arms the eraser; pressing it again leaves paint mode entirely.
    await page.keyboard.press("e");
    await expect(eraser).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("e");
    await expect(eraser).toHaveAttribute("aria-pressed", "false");
    await expect(brush).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => dragPanEnabled(page)).toBe(true);
  });

  test("the line tool is locked below level 100 for staff-less players", async ({ page }) => {
    const unlocked = Math.floor((me.pixelsPainted / 30) ** 0.65 + 1) >= 100;
    // Line, rectangle and circle sit behind the one Shapes button.
    const shapes = page.getByRole("button", { name: unlocked ? "Shapes" : "Shapes unlock at level 100", exact: true });
    await expect(shapes).toBeVisible();
    await expect(shapes).toHaveAttribute("aria-disabled", String(!unlocked));
  });
});

test.describe("paint gating below native zoom", () => {
  test("clicks in paint mode at zoom 9 are refused with the zoom hint", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.player1);
    await gotoMap(page, "?lat=48.8494&lng=2.3516&zoom=9");
    await expect(accountMenuButton(page)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Zoom in to level 11+ to paint" })).toBeVisible();

    await page.getByRole("button", { name: "Toggle paint mode" }).click();
    await expect.poll(() => dragPanEnabled(page)).toBe(false);
    const target = await pixelAtViewportCenter(page);
    await page.mouse.click(target.clientX, target.clientY);

    await expect(toastWithText(page, "Zoom in to level 11+ to paint")).toBeVisible();
    await expect(page.locator('[aria-label="0 queued"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Paint 0 px" })).toBeDisabled();
  });
});
