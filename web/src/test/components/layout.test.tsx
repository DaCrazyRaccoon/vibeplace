import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import Layout, { BrandMark } from "@/components/Layout";
import { ThemeProvider } from "@/lib/theme";
import { useAuthStore } from "@/stores/auth";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { makeUser, makeUserWithRole } from "./helpers/fixtures";
import { resetStores } from "./helpers/stores";
import { installLocalStorage, installPointerPolyfills } from "./helpers/dom";
import { randomMajorCityUrl } from "@/game/major-cities";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/game/major-cities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/game/major-cities")>();
  let n = 0;
  return { ...actual, randomMajorCityUrl: vi.fn(() => `/?lat=${++n}.00000&lng=2.00000&zoom=13`) };
});

installPointerPolyfills();
installLocalStorage();

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderLayout(path = "/account") {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<p>page body</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  resetStores();
  resetApiMock();
});

describe("Layout shell", () => {
  it("renders the outlet inside main, the theme selector and the footer", () => {
    renderLayout();
    expect(within(screen.getByRole("main")).getByText("page body")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Map data © OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · Places © GeoNames (CC BY 4.0) · Flags: Twemoji (CC BY 4.0)",
      ),
    ).toBeInTheDocument();
  });

  it("links the footer to rules, terms, privacy and conduct", () => {
    renderLayout();
    const nav = screen.getByRole("navigation", { name: "Rules and terms" });
    expect(within(nav).getByRole("link", { name: "Community rules" })).toHaveAttribute("href", "/login/rules");
    expect(within(nav).getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms/terms-of-service");
    expect(within(nav).getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/terms/privacy");
    expect(within(nav).getByRole("link", { name: "Code of Conduct" })).toHaveAttribute("href", "/terms/code-of-conduct");
  });

  it("shows a Sign in link when signed out", () => {
    useAuthStore.setState({ status: "unauthenticated", user: null });
    renderLayout();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  });

  it.each(["idle", "loading"] as const)(
    "B-72: shows neither Sign in nor the account menu while the session is %s (no flicker for signed-in players)",
    (status) => {
      useAuthStore.setState({ status, user: makeUser() });
      renderLayout();
      expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    },
  );
});

describe("Layout account menu", () => {
  it("shows the avatar initials and name when signed in", () => {
    useAuthStore.setState({ status: "authenticated", user: makeUser({ name: "alice" }) });
    renderLayout();
    const trigger = screen.getByRole("button", { name: "Account" });
    expect(trigger).toHaveTextContent("AL");
    expect(trigger).toHaveTextContent("alice");
  });

  it("lists the player's id, level and droplets plus account and profile-picture entries for a plain user", async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      status: "authenticated",
      user: makeUser({ id: 42, level: 3.9, droplets: 12345 }),
    });
    renderLayout();
    await user.click(screen.getByRole("button", { name: "Account" }));
    const menu = await screen.findByRole("menu");
    // Hardcoded English label (AUDIT F3-15) — locked as-is.
    expect(menu).toHaveTextContent("#42 · Lv 3 · 12,345 droplets");
    const items = within(menu).getAllByRole("menuitem").map((el) => el.textContent);
    expect(items).toEqual(["Store", "Account & security", "Profile picture", "Sign out"]);
  });

  it("adds Moderation for moderators and Administration for admins", async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ status: "authenticated", user: makeUserWithRole("moderator") });
    const view = renderLayout();
    await user.click(screen.getByRole("button", { name: "Account" }));
    let items = within(await screen.findByRole("menu")).getAllByRole("menuitem").map((el) => el.textContent);
    expect(items).toEqual(["Store", "Account & security", "Profile picture", "Moderation", "Sign out"]);
    await user.keyboard("{Escape}");
    view.unmount();

    useAuthStore.setState({ status: "authenticated", user: makeUserWithRole("admin") });
    renderLayout();
    await user.click(screen.getByRole("button", { name: "Account" }));
    items = within(await screen.findByRole("menu")).getAllByRole("menuitem").map((el) => el.textContent);
    expect(items).toEqual(["Store", "Account & security", "Profile picture", "Moderation", "Administration", "Sign out"]);
  });

  it.each([
    ["Account & security", "/account"],
    ["Profile picture", "/profile-picture"],
    ["Moderation", "/moderation"],
    ["Administration", "/admin"],
  ])("selecting %s navigates to %s", async (label, path) => {
    const user = userEvent.setup();
    useAuthStore.setState({ status: "authenticated", user: makeUserWithRole("admin") });
    renderLayout("/start");
    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: label }));
    expect(screen.getByTestId("location")).toHaveTextContent(path);
  });

  it("signs out through the api, clears the session and navigates home", async () => {
    const user = userEvent.setup();
    apiMock.logout.mockResolvedValue({ success: true });
    useAuthStore.setState({ status: "authenticated", user: makeUser() });
    renderLayout("/account");
    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(apiMock.logout).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("location")).toHaveTextContent("/");
    expect(useAuthStore.getState().status).toBe("unauthenticated");
    expect(useAuthStore.getState().user).toBeNull();
  });

});

describe("back to the map", () => {
  it("the header has ONE link to the map (logo and button); without a place the map opens where the player was", async () => {
    renderLayout("/store?tab=flags");
    const back = screen.getByRole("link", { name: "Back to the map" });
    expect(back).toHaveTextContent("Map");
    expect(back.querySelector("img")).not.toBeNull();
    expect(back).toHaveAttribute("href", "/");
    expect(within(screen.getByRole("banner")).getAllByRole("link")).toHaveLength(1);
    const randomUrl = vi.mocked(randomMajorCityUrl);
    randomUrl.mockClear();
    await userEvent.click(back);
    expect(randomUrl).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/);
  });
});

describe("BrandMark", () => {
  const randomUrl = vi.mocked(randomMajorCityUrl);

  beforeEach(() => {
    randomUrl.mockClear();
  });

  it("drops the player on a random major city instead of following the href", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark />
        <LocationProbe />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "openplace" });
    expect(link).toHaveAttribute("href", "/");
    expect(link.querySelector("img")).toHaveAttribute("src", "/logo-512x512.png");
    await user.click(link);
    expect(randomUrl).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("location")).toHaveTextContent(randomUrl.mock.results[0].value as string);
  });

  it.each([
    ["Ctrl", "{Control>}", "{/Control}"],
    ["Meta", "{Meta>}", "{/Meta}"],
    ["Shift", "{Shift>}", "{/Shift}"],
  ])("B-70: a %s-click keeps the browser default (new tab/window) and picks no city", async (_name, down, up) => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.keyboard(down);
    await user.click(screen.getByRole("link", { name: "openplace" }));
    await user.keyboard(up);
    expect(randomUrl).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/account");
  });

  it("B-70: a middle click picks no city", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.pointer({ keys: "[MouseMiddle]", target: screen.getByRole("link", { name: "openplace" }) });
    expect(randomUrl).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/account");
  });

  it("picks a fresh city on every click", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("link", { name: "openplace" }));
    const first = screen.getByTestId("location").textContent;
    await user.click(screen.getByRole("link", { name: "openplace" }));
    expect(screen.getByTestId("location").textContent).not.toBe(first);
    expect(randomUrl).toHaveBeenCalledTimes(2);
  });

  it("follows a custom `to` target as a plain link", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark to="/moderation" />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("link", { name: "openplace" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/moderation");
    expect(randomUrl).not.toHaveBeenCalled();
  });

  it("uses a real major-city deep link (integration with the city list)", async () => {
    randomUrl.mockImplementationOnce(() => "/?lat=51.50720&lng=-0.12760&zoom=13");
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/account"]}>
        <BrandMark />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("link", { name: "openplace" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/?lat=51.50720&lng=-0.12760&zoom=13");
  });
});

describe("Layout account slot while the profile loads", () => {
  // jsdom has no wide screen: the key of the narrow layout.
  const KEY = "openplace:shell:account-chip-width:base";
  beforeEach(() => window.localStorage.removeItem(KEY));

  it("keeps the room of the account chip from the last visit", () => {
    window.localStorage.setItem(KEY, "163");
    useAuthStore.setState({ status: "loading", user: null });
    renderLayout();
    expect(screen.getByTestId("account-slot").style.width).toBe("163px");
  });

  it("keeps the default room without a stored width, or with a bad one", () => {
    window.localStorage.setItem(KEY, "9999");
    useAuthStore.setState({ status: "loading", user: null });
    renderLayout();
    const slot = screen.getByTestId("account-slot");
    expect(slot.style.width).toBe("");
    expect(slot.className).toContain("sm:w-20");
  });

  it("stores the chip width for a signed-in player and forgets it for a visitor", () => {
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(141);
    useAuthStore.setState({ status: "authenticated", user: makeUser() });
    const view = renderLayout();
    expect(window.localStorage.getItem(KEY)).toBe("141");
    view.unmount();
    useAuthStore.setState({ status: "unauthenticated", user: null });
    renderLayout();
    expect(window.localStorage.getItem(KEY)).toBeNull();
    width.mockRestore();
  });
});
