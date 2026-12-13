import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { AccountMenu } from "@/components/map/AccountMenu";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { levelProgress } from "@/game/levels";
import { ThemeProvider } from "@/lib/theme";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installLocalStorage, installPointerPolyfills } from "./helpers/dom";
import { makeUser, makeUserWithRole } from "./helpers/fixtures";
import { emitLive, liveHandlerCount, resetLiveMock, resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import type { MeProfile, UserRole } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());
// Pass-through spy: AccountMenu calls levelProgress once per render (audit P-30 test).
vi.mock("@/game/levels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/game/levels")>();
  return { ...actual, levelProgress: vi.fn(actual.levelProgress) };
});

installPointerPolyfills();
installLocalStorage();

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

/** Stands in for MapView: writes the camera into the URL with replace navigations. */
function CameraWriter({ onReady }: { onReady: (navigate: NavigateFunction) => void }) {
  const navigate = useNavigate();
  useEffect(() => {
    onReady(navigate);
  });
  return null;
}

function renderMenu() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={["/"]}>
        <AccountMenu />
        <LocationProbe />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const trigger = () => screen.getByRole("button", { name: /Account menu/ });

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(trigger());
  return screen.findByRole("menu");
}

function signInWithCount(count: number, overrides: Partial<MeProfile> = {}) {
  apiMock.getNotificationCount.mockResolvedValue({ count });
  return signIn(makeUser(overrides));
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  resetLiveMock();
  // Staff accounts read what waits for them (lib/staff-inbox).
  apiMock.getModeratorOpenTicketsCount.mockResolvedValue({ tickets: 0 });
  apiMock.getBotFlagCount.mockResolvedValue({ open: 0, enabled: true });
  apiMock.getPendingAppealCount.mockResolvedValue({ count: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AccountMenu signed out", () => {
  it("renders nothing and never polls", () => {
    signIn(null);
    const { container } = renderMenu();
    expect(container.querySelector("button")).toBeNull();
    expect(apiMock.getNotificationCount).not.toHaveBeenCalled();
    expect(liveHandlerCount("notification")).toBe(0);
  });
});

describe("AccountMenu staff inbox", () => {
  it("shows staff what waits: tickets, bot flags and appeals, on the avatar and on Moderation", async () => {
    apiMock.getModeratorOpenTicketsCount.mockResolvedValue({ tickets: 4 });
    apiMock.getBotFlagCount.mockResolvedValue({ open: 2, enabled: true });
    apiMock.getPendingAppealCount.mockResolvedValue({ count: 1 });
    signInWithCount(0, { role: "moderator" });
    renderMenu();
    await waitFor(() => expect(screen.getByTestId("staff-inbox-badge")).toHaveTextContent("7"));
    expect(trigger()).toHaveAccessibleName("Account menu, waiting for staff: 4 tickets, 2 bot flags, 1 appeals");
    const menu = await openMenu(userEvent.setup());
    expect(within(menu).getByRole("menuitem", { name: /Moderation/ })).toHaveTextContent("7");
  });

  it("keeps the other counts when one of the routes fails, and shows no badge at zero", async () => {
    apiMock.getModeratorOpenTicketsCount.mockResolvedValue({ tickets: 0 });
    apiMock.getBotFlagCount.mockRejectedValue(new Error("no route"));
    apiMock.getPendingAppealCount.mockResolvedValue({ count: 0 });
    signInWithCount(0, { role: "moderator" });
    renderMenu();
    await waitFor(() => expect(apiMock.getPendingAppealCount).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("staff-inbox-badge")).toBeNull();
  });

  it("asks nothing for a player", async () => {
    signInWithCount(0);
    renderMenu();
    await act(async () => {});
    expect(apiMock.getModeratorOpenTicketsCount).not.toHaveBeenCalled();
    expect(apiMock.getBotFlagCount).not.toHaveBeenCalled();
  });
});

describe("AccountMenu unread badge", () => {
  it("fetches the count on mount and shows it on the trigger", async () => {
    signInWithCount(3);
    renderMenu();
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 3 unread notifications"));
    expect(trigger()).toHaveTextContent("3");
  });

  it("caps the badge at 9+", async () => {
    signInWithCount(42);
    renderMenu();
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 42 unread notifications"));
    expect(trigger()).toHaveTextContent("9+");
  });

  it("shows no badge at zero", async () => {
    signInWithCount(0);
    renderMenu();
    await act(async () => {});
    expect(trigger()).toHaveAccessibleName("Account menu");
    expect(trigger().querySelector(".bg-danger")).toBeNull();
  });

  it("ignores a failed count request", async () => {
    apiMock.getNotificationCount.mockRejectedValue(new Error("down"));
    signIn(makeUser());
    renderMenu();
    await act(async () => {});
    expect(trigger()).toHaveAccessibleName("Account menu");
  });

  it("polls every 60 seconds", () => {
    vi.useFakeTimers();
    apiMock.getNotificationCount.mockResolvedValue({ count: 0 });
    signIn(makeUser());
    renderMenu();
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(59_999));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(60_000));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(3);
  });

  it("P-52j: a hidden tab skips the poll and catches up once when it becomes visible", () => {
    vi.useFakeTimers();
    apiMock.getNotificationCount.mockResolvedValue({ count: 0 });
    signIn(makeUser());
    renderMenu();
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => vi.advanceTimersByTime(180_000));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(60_000));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(3);
    visibility.mockRestore();
  });

  it("re-fetches on the live notification signal and unsubscribes on unmount", async () => {
    signInWithCount(1);
    const view = renderMenu();
    expect(liveHandlerCount("notification")).toBe(1);
    act(() => emitLive("notification"));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(liveHandlerCount("notification")).toBe(0);
  });

  it("re-fetches whenever the notifications panel opens or closes", async () => {
    signInWithCount(1);
    renderMenu();
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    act(() => useMapUi.getState().setNotificationsOpen(true));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(2);
    act(() => useMapUi.getState().setNotificationsOpen(false));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 1 unread notification"));
  });

  it("does not re-fetch on a /me refresh that keeps the same user id (Batch 4, P17/F3-1)", async () => {
    signInWithCount(1);
    renderMenu();
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    act(() => useAuthStore.getState().patchUser({ droplets: 5 }));
    act(() => useAuthStore.getState().patchUser({ pixelsPainted: 251 }));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 1 unread notification"));
  });


  it("stops the poll and the live subscription when the user signs out", async () => {
    vi.useFakeTimers();
    apiMock.getNotificationCount.mockResolvedValue({ count: 2 });
    signIn(makeUser());
    renderMenu();
    act(() => useAuthStore.setState({ user: null, status: "unauthenticated" }));
    expect(liveHandlerCount("notification")).toBe(0);
    act(() => vi.advanceTimersByTime(120_000));
    expect(apiMock.getNotificationCount).toHaveBeenCalledTimes(1);
  });
});

describe("AccountMenu and the router (audit P-30)", () => {
  it("does not re-render when the map writes its camera into the URL; its links still navigate", async () => {
    signInWithCount(0);
    const writer: { navigate?: NavigateFunction } = {};
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/"]}>
          <AccountMenu />
          <CameraWriter onReady={(navigate) => (writer.navigate = navigate)} />
          <LocationProbe />
        </MemoryRouter>
      </ThemeProvider>,
    );
    await waitFor(() => expect(apiMock.getNotificationCount).toHaveBeenCalled());
    const renders = vi.mocked(levelProgress).mock.calls.length;
    act(() => {
      void writer.navigate!("/?lat=1&lng=2&zoom=12", { replace: true });
    });
    act(() => {
      void writer.navigate!("/?lat=3&lng=4&zoom=12", { replace: true });
    });
    expect(vi.mocked(levelProgress).mock.calls.length).toBe(renders);
    const user = userEvent.setup();
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: /Store/ }));
    expect(screen.getByTestId("location")).toHaveTextContent("/store");
  });
});

describe("AccountMenu trigger", () => {
  it("shows avatar initials, the name and a level ring with the progress label", async () => {
    signInWithCount(0, { name: "alice", pixelsPainted: 250 });
    renderMenu();
    const progress = levelProgress(250);
    const label = `${progress.pixelsToNextLevel} px to level ${progress.currentLevel + 1}`;
    expect(trigger()).toHaveTextContent("AL");
    expect(trigger()).toHaveTextContent("alice");
    const ring = within(trigger()).getByRole("img", { name: label });
    expect(ring.tagName.toLowerCase()).toBe("svg");
    const circles = ring.querySelectorAll("circle");
    const circumference = 2 * Math.PI * 17;
    expect(Number(circles[1].getAttribute("stroke-dashoffset"))).toBeCloseTo(circumference * (1 - progress.progress), 6);
  });
});

describe("AccountMenu items", () => {
  it("lists the player entries and the profile label lines for a plain user", async () => {
    const user = userEvent.setup();
    signInWithCount(3, { id: 42, pixelsPainted: 250, droplets: 1234 });
    renderMenu();
    const menu = await openMenu(user);
    const progress = levelProgress(250);
    expect(menu).toHaveTextContent(`#42 · Level ${progress.currentLevel} · 250 px painted`);
    expect(menu).toHaveTextContent(`1,234 droplets · ${progress.pixelsToNextLevel} px to level ${progress.currentLevel + 1}`);
    const items = within(menu).getAllByRole("menuitem").map((el) => el.textContent);
    expect(items).toEqual([
      "Notifications3 unread notifications3",
      "Favourite locations0",
      "Store",
      "Account & security",
      // Group D entries (components/social/SocialMenuItems.tsx).
      "My profile",
      "Friends",
      "My reports",
      "Recap",
      "Sign out",
    ]);
    expect(within(menu).getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    expect(menu).toHaveTextContent("Theme");
  });

  it("shows the favourite count and hides the notification badge when nothing is unread", async () => {
    const user = userEvent.setup();
    signInWithCount(0, {
      favoriteLocations: [
        { id: 1, name: "a", latitude: 0, longitude: 0 },
        { id: 2, name: "b", latitude: 0, longitude: 0 },
      ],
    });
    renderMenu();
    const menu = await openMenu(user);
    expect(within(menu).getByRole("menuitem", { name: /Favourite locations/ })).toHaveTextContent("2");
    expect(within(menu).getByRole("menuitem", { name: "Notifications" })).not.toHaveTextContent("unread");
  });

  it.each([
    ["moderator", ["Notifications", "Favourite locations0", "Store", "Account & security", "My profile", "Friends", "My reports", "Recap", "Moderation", "Sign out"]],
    // A role string that is not on the staff list gets no staff entry.
    ["global_moderator", ["Notifications", "Favourite locations0", "Store", "Account & security", "My profile", "Friends", "My reports", "Recap", "Sign out"]],
    ["admin", ["Notifications", "Favourite locations0", "Store", "Account & security", "My profile", "Friends", "My reports", "Recap", "Moderation", "Admin area", "Sign out"]],
    ["deleted", ["Notifications", "Favourite locations0", "Store", "Account & security", "My profile", "Friends", "My reports", "Recap", "Sign out"]],
  ] as const)("shows the staff entries for role %s", async (role, expected) => {
    const user = userEvent.setup();
    apiMock.getNotificationCount.mockResolvedValue({ count: 0 });
    signIn(makeUserWithRole(role as UserRole));
    renderMenu();
    const menu = await openMenu(user);
    expect(within(menu).getAllByRole("menuitem").map((el) => el.textContent)).toEqual(expected);
  });

  it("opens the notifications and favourites panels through the store", async () => {
    const user = userEvent.setup();
    signInWithCount(0);
    renderMenu();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Notifications" }));
    expect(useMapUi.getState().notificationsOpen).toBe(true);
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: /Favourite locations/ }));
    expect(useMapUi.getState().favoritesOpen).toBe(true);
  });

  it.each([
    ["Store", "/store"],
    ["Account & security", "/account"],
    ["Moderation", "/moderation"],
    ["Admin area", "/admin"],
  ])("navigates to %s → %s", async (label, path) => {
    const user = userEvent.setup();
    apiMock.getNotificationCount.mockResolvedValue({ count: 0 });
    signIn(makeUserWithRole("admin"));
    renderMenu();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: label }));
    expect(screen.getByTestId("location")).toHaveTextContent(path);
  });

  it("signs out and toasts on success", async () => {
    const user = userEvent.setup();
    apiMock.logout.mockResolvedValue({ success: true });
    signInWithCount(0);
    renderMenu();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Sign out" }));
    expect(apiMock.logout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Signed out."));
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("still reports 'Signed out.' when the logout request fails", async () => {
    const user = userEvent.setup();
    apiMock.logout.mockRejectedValue(new Error("network"));
    signInWithCount(0);
    renderMenu();
    await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Signed out."));
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });

});
