/**
 * Flow 6 — staff dashboards: /moderation (moderator+) and /admin (admin)
 * load for staffadmin and show counters that match the staff APIs; the
 * role gates answer with the Access-restricted page for lesser roles.
 */
import {
  ACCOUNTS,
  accountMenuButton,
  expect,
  fetchMe,
  gotoMap,
  loginViaApi,
  loginViaForm,
  statValue,
  test,
  type Account,
} from "./helpers";

async function count(page: Parameters<typeof gotoMap>[0], method: "get" | "post", path: string): Promise<number> {
  const res = method === "get" ? await page.request.get(path) : await page.request.post(path);
  expect(res.status(), `${method.toUpperCase()} ${path}`).toBe(200);
  const body = (await res.json()) as number | { tickets?: number; count?: number };
  if (typeof body === "number") return body;
  return (body.tickets ?? body.count) as number;
}

async function expectForbidden(page: Parameters<typeof gotoMap>[0], role: "moderator" | "admin", account: Account) {
  await expect(page.getByRole("heading", { name: "Access restricted" })).toBeVisible();
  const me = await fetchMe(page.request);
  await expect(page.getByText(`This area requires the ${role} role.`)).toBeVisible();
  await expect(page.getByText(`You are signed in as ${me.name} (${account.role}).`)).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to the map" })).toHaveAttribute("href", "/");
}

test.describe("moderation workspace (/moderation)", () => {
  test("staffadmin: the page loads with counters that match the moderator API", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.staffadmin);
    await page.goto("/moderation");
    await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
    for (const link of ["All tickets", "Recycle bin", "Appeals"]) {
      await expect(page.getByRole("link", { name: link })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "All tickets" })).toHaveAttribute("href", "/moderation/tickets");
    await expect(page.getByRole("link", { name: "Recycle bin" })).toHaveAttribute("href", "/moderation/recycle-bin");

    const open = await count(page, "get", "/moderator/open-tickets-count");
    const severe = await count(page, "post", "/moderator/severe-open-tickets-count");
    const mine = await count(page, "get", "/moderator/count-my-tickets");
    await expect(statValue(page, "Open tickets")).toHaveText(String(open));
    await expect(statValue(page, "Severe open")).toHaveText(String(severe));
    await expect(statValue(page, "Assigned to me")).toHaveText(String(mine));

    // Profile-moderation lookup card is part of the workspace.
    await expect(page.getByRole("button", { name: "Look up" })).toBeVisible();

    const res = await page.request.get("/moderator/tickets?page=1&limit=10");
    expect(res.status()).toBe(200);
    const { tickets } = (await res.json()) as { tickets: unknown[] };
    if (tickets.length === 0) {
      await expect(page.getByText("No open tickets — the queue is clear!")).toBeVisible();
    } else {
      await expect(page.getByRole("button", { name: "Ban", exact: true })).toHaveCount(tickets.length);
    }
  });

  test("AUDIT B1-11 lock-in: 'Assigned to me' shows the stubbed 0 from /moderator/count-my-tickets", async ({
    page,
  }) => {
    await loginViaApi(page.request, ACCOUNTS.modtester);
    const res = await page.request.get("/moderator/count-my-tickets");
    expect(res.status()).toBe(200);
    expect(await res.json()).toBe(0);
    await page.goto("/moderation");
    await expect(statValue(page, "Assigned to me")).toHaveText("0");
  });
  test.fixme(
    "AUDIT B1-11: /moderator/count-my-tickets returns the moderator's real assigned count and the tile shows it",
    async () => {},
  );

  test("modtester (moderator) can open the workspace", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.modtester);
    await page.goto("/moderation");
    await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
    await expect(statValue(page, "Open tickets")).toHaveText(/^\d+$/);
    await expect(statValue(page, "Severe open")).toHaveText(/^\d+$/);
  });

  test("player1 gets the Access-restricted page after signing in with a return path", async ({ page }) => {
    // The client-side path: the login page hydrates the session, then
    // react-router moves to /moderation. The direct full page load is
    // covered in "role gates on a direct full page load" below.
    await loginViaForm(page, ACCOUNTS.player1, "?r=%2Fmoderation");
    await page.waitForURL((url) => url.pathname === "/moderation");
    await expectForbidden(page, "moderator", ACCOUNTS.player1);
    // The API side agrees.
    expect((await page.request.get("/moderator/open-tickets-count")).status()).toBe(403);
  });
});

test.describe("admin dashboard (/admin)", () => {
  test("staffadmin: /admin redirects to the dashboard whose counters match the admin API", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.staffadmin);
    await page.goto("/admin");
    await page.waitForURL((url) => url.pathname === "/admin/dashboard");
    await expect(page.getByRole("heading", { name: "Administration" })).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Administration" });
    for (const tab of ["Dashboard", "Events", "Mods", "Users", "Alliances", "Moderation log"]) {
      await expect(nav.getByRole("link", { name: tab, exact: true })).toBeVisible();
    }
    // Mock-only tabs never show against the real backend.
    await expect(nav.getByRole("link", { name: "Audit Logs" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Ban Waves" })).toHaveCount(0);

    const open = await count(page, "get", "/admin/open-tickets-count");
    const severe = await count(page, "post", "/admin/severe-open-tickets-count");
    const appeals = await count(page, "get", "/appeal/pending-count");
    await expect(statValue(page, "Open tickets")).toHaveText(String(open));
    await expect(statValue(page, "Severe open")).toHaveText(String(severe));
    await expect(statValue(page, "Pending appeals")).toHaveText(String(appeals));
    await expect(page.getByRole("link", { name: "Open tickets" })).toHaveAttribute("href", "/moderation/tickets?status=open");
    await expect(page.getByRole("link", { name: "Pending appeals" })).toHaveAttribute("href", "/moderation/appeals");
    await expect(page.getByRole("link", { name: "Pixel recycle bin" })).toHaveAttribute("href", "/moderation/recycle-bin");

    const countsRes = await page.request.get("/admin/count-all-tickets");
    expect(countsRes.status()).toBe(200);
    const counts = (await countsRes.json()) as Record<string, number>;
    await expect(page.getByText("Open tickets by reason")).toBeVisible();
    const table = page.getByRole("table");
    const reasons: Array<[string, string]> = [
      ["griefing", "Griefing"],
      ["inappropriate_content", "Inappropriate content"],
      ["hate_speech", "Hate speech"],
      ["doxxing", "Doxxing"],
      ["bot", "Botting"],
      ["other", "Other"],
    ];
    for (const [key, label] of reasons) {
      // `has` is matched relative to each row, so the inner locator is page-rooted.
      const link = page.getByRole("link", { name: label, exact: true });
      await expect(table.getByRole("link", { name: label, exact: true })).toHaveAttribute(
        "href",
        `/moderation/tickets?status=open&reason=${key.replaceAll("_", "-")}`,
      );
      const row = table.locator("tbody tr").filter({ has: link });
      await expect(row.locator("td").last()).toHaveText(String(counts[key] ?? 0));
    }
    const totalRow = table.locator("tbody tr").last();
    await expect(totalRow).toContainText("Total");
    await expect(totalRow.locator("td").last()).toHaveText(String(counts.total_open_tickets ?? 0));

    // Notification composer: Send stays disabled until title + message exist.
    await expect(page.getByText("Send a notification")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  // Both gates below sign in through the form with a return path (client-side
  // navigation into the guarded route); direct loads are covered below.
  test("modtester (moderator) gets the Access-restricted page on /admin", async ({ page }) => {
    await loginViaForm(page, ACCOUNTS.modtester, "?r=%2Fadmin");
    await page.waitForURL((url) => url.pathname === "/admin");
    await expectForbidden(page, "admin", ACCOUNTS.modtester);
    expect((await page.request.get("/admin/open-tickets-count")).status()).toBe(403);
  });

  test("player1 gets the Access-restricted page on /admin", async ({ page }) => {
    await loginViaForm(page, ACCOUNTS.player1, "?r=%2Fadmin%2Fdashboard");
    await page.waitForURL((url) => url.pathname === "/admin/dashboard");
    await expectForbidden(page, "admin", ACCOUNTS.player1);
    expect((await page.request.get("/admin/open-tickets-count")).status()).toBe(403);
  });
});

/**
 * A FULL page load of a guarded URL (typed address, bookmark, reload): the
 * boot hydrates the session with one GET /me and the guard renders the
 * 403 page in place — no sign-out, no /login redirect (audit T-21).
 */
test.describe("role gates on a direct full page load", () => {
  const cases: Array<{ path: string; role: "moderator" | "admin"; account: Account }> = [
    { path: "/moderation", role: "moderator", account: ACCOUNTS.player1 },
    { path: "/admin", role: "admin", account: ACCOUNTS.player1 },
    { path: "/admin/users", role: "admin", account: ACCOUNTS.player1 },
    { path: "/admin", role: "admin", account: ACCOUNTS.modtester },
  ];
  for (const { path, role, account } of cases) {
    test(`${account.role} loading ${path} directly gets the Access-restricted page`, async ({ page }) => {
      await loginViaApi(page.request, account);
      await page.goto(path);
      await expectForbidden(page, role, account);
      expect(new URL(page.url()).pathname).toBe(path);
      await expect(page.locator("#username")).toHaveCount(0);
    });
  }
});

test.describe("staff entries in the map account menu", () => {
  test("staffadmin sees Moderation and Admin area; Admin area opens the dashboard", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.staffadmin);
    await gotoMap(page);
    await accountMenuButton(page).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Moderation" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Admin area" }).click();
    await page.waitForURL((url) => url.pathname === "/admin/dashboard");
    await expect(page.getByRole("heading", { name: "Administration" })).toBeVisible();
  });

  test("modtester sees Moderation but no Admin area; Moderation opens the workspace", async ({ page }) => {
    await loginViaApi(page.request, ACCOUNTS.modtester);
    await gotoMap(page);
    await accountMenuButton(page).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Admin area" })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Moderation" }).click();
    await page.waitForURL((url) => url.pathname === "/moderation");
    await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
  });
});
