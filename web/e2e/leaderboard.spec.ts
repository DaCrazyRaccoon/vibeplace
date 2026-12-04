/**
 * Flow 5 — the leaderboard dialog opens from the nav cluster and lists the
 * rows the leaderboard API returns (players by default, all-time), tabs
 * switch boards, region rows fly the camera.
 */
import { expect, gotoMap, test, type LeaderboardEntry, type MapLike } from "./helpers";

async function board(page: Parameters<typeof gotoMap>[0], path: string): Promise<LeaderboardEntry[]> {
  const res = await page.request.get(path);
  expect(res.status(), `GET ${path}`).toBe(200);
  return (await res.json()) as LeaderboardEntry[];
}

async function openLeaderboard(page: Parameters<typeof gotoMap>[0]) {
  await page.getByRole("button", { name: "Leaderboards" }).click();
  const dialog = page.getByRole("dialog", { name: "Leaderboards" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("leaderboard dialog", () => {
  test("opens on the Players tab, all-time period, and lists every API row in order", async ({ page }) => {
    const players = await board(page, "/leaderboard/player/all-time");
    expect(players.length).toBeGreaterThan(0);
    await gotoMap(page);
    const dialog = await openLeaderboard(page);

    for (const tab of ["Countries", "Regions", "Players", "Alliances"]) {
      await expect(dialog.getByRole("tab", { name: tab })).toBeVisible();
    }
    await expect(dialog.getByRole("tab", { name: "Players" })).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByRole("radio", { name: "All time" })).toHaveAttribute("aria-checked", "true");
    for (const period of ["Today", "This week", "This month"]) {
      await expect(dialog.getByRole("radio", { name: period })).toHaveAttribute("aria-checked", "false");
    }
    // The country filter belongs to the Regions tab only.
    await expect(dialog.getByRole("combobox", { name: "Filter by country" })).toHaveCount(0);

    const rows = dialog.locator("ol > li");
    await expect(rows).toHaveCount(players.length);
    for (let i = 0; i < players.length; i++) {
      const row = rows.nth(i);
      await expect(row.getByLabel(`Rank ${i + 1}`)).toHaveText(String(i + 1));
      await expect(row).toContainText(players[i].name ?? `#${players[i].id}`);
      await expect(row).toContainText(/\d[\d,]* px/);
      if (typeof players[i].allianceName === "string" && players[i].allianceName) {
        await expect(row).toContainText(`[${players[i].allianceName as string}]`);
      }
    }
  });

  test("Countries and Alliances tabs list one row per API entry (or the empty state)", async ({ page }) => {
    const countries = await board(page, "/leaderboard/country/all-time");
    const alliances = await board(page, "/leaderboard/alliance/all-time");
    await gotoMap(page);
    const dialog = await openLeaderboard(page);

    await dialog.getByRole("tab", { name: "Countries" }).click();
    await expect(dialog.getByRole("tab", { name: "Countries" })).toHaveAttribute("aria-selected", "true");
    if (countries.length === 0) {
      await expect(dialog.getByText("No entries for this filter yet.")).toBeVisible();
    } else {
      await expect(dialog.locator("ol > li")).toHaveCount(countries.length);
      await expect(dialog.locator("ol > li").first().getByLabel("Rank 1")).toBeVisible();
    }

    await dialog.getByRole("tab", { name: "Alliances" }).click();
    await expect(dialog.getByRole("tab", { name: "Alliances" })).toHaveAttribute("aria-selected", "true");
    if (alliances.length === 0) {
      await expect(dialog.getByText("No entries for this filter yet.")).toBeVisible();
    } else {
      const rows = dialog.locator("ol > li");
      await expect(rows).toHaveCount(alliances.length);
      for (let i = 0; i < alliances.length; i++) {
        await expect(rows.nth(i)).toContainText(alliances[i].name ?? `#${alliances[i].id}`);
      }
    }
  });

  test("Regions tab shows the country filter and a fly-to button moves the camera and closes the dialog", async ({
    page,
  }) => {
    const regions = await board(page, "/leaderboard/region/all-time/0?limit=50");
    await gotoMap(page);
    const dialog = await openLeaderboard(page);

    await dialog.getByRole("tab", { name: "Regions" }).click();
    await expect(dialog.getByRole("combobox", { name: "Filter by country" })).toBeVisible();
    if (regions.length === 0) {
      await expect(dialog.getByText("No entries for this filter yet.")).toBeVisible();
      return;
    }
    await expect(dialog.locator("ol > li")).toHaveCount(regions.length);

    const target = regions.find((entry) => entry.lastLatitude != null && entry.lastLongitude != null);
    test.skip(!target, "no region row carries last-painted coordinates on this stack");
    const name = target!.name ?? `#${target!.id}`;
    await dialog.getByRole("button", { name: `Fly to ${name}` }).first().click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const map = (window as unknown as { map: MapLike }).map;
            return { ...map.getCenter(), zoom: map.getZoom() };
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({
        lng: expect.closeTo(target!.lastLongitude as number, 3),
        lat: expect.closeTo(target!.lastLatitude as number, 3),
        zoom: expect.closeTo(12, 3),
      });
  });

  test("Escape closes the dialog", async ({ page }) => {
    await gotoMap(page);
    const dialog = await openLeaderboard(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
