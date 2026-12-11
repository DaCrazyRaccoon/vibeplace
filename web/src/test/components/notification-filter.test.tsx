import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { NotificationsPanel } from "@/components/map/NotificationsPanel";
import { AccountMenu } from "@/components/map/AccountMenu";
import { useMapUi } from "@/components/map/map-ui-store";
import {
  LOCKED_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  categoryOf,
  hiddenCategoriesOf,
  isHidden,
  useNotificationFilter,
  visibleNotifications,
  visibleUnreadCount,
  type NotificationCategory,
} from "@/lib/notification-categories";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installLocalStorage } from "./helpers/dom";
import { makeNotification, makeUser } from "./helpers/fixtures";
import { resetLiveMock, resetToastMock, mobileState } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());
vi.mock("@/lib/template-preview", () => ({ getTemplatePreview: vi.fn(async () => null) }));

const note = (icon: string, title: string, extra: Partial<Parameters<typeof makeNotification>[0]> = {}) =>
  makeNotification({ type: "report_feedback", icon, title, ...extra });

const friend = () => note("friend", "Friend request");
const eventStart = () => note("event", "Event started: Winter", { isSystem: true, id: -5 });
const staff = () => note("info", "Server news", { isSystem: true, id: -6 });

beforeEach(() => {
  installLocalStorage();
  window.localStorage.clear();
  useNotificationFilter.setState({ byUser: {} });
  resetStores();
  resetApiMock();
  resetToastMock();
  resetLiveMock();
  mobileState.value = false;
  apiMock.getActiveGameEvents.mockResolvedValue({ events: [] });
});

describe("categoryOf", () => {
  // Every notification the server writes: [icon, title, broadcast, category].
  const cases: [string, string, boolean, NotificationCategory][] = [
    ["event", "Event started: Winter", true, "events"],
    ["event", "Next stop unlocked: Winter", true, "events"],
    ["event", "Treasure 2 found: Winter", true, "events"],
    ["event", "Vote closed: Next event", true, "events"],
    ["event", "Event ended: Winter", true, "events"],
    ["event", "Event ended: Winter", false, "events"],
    ["event", "Stop complete: Winter", false, "events"],
    ["info", "Join request approved", false, "alliance"],
    ["info", "Join request declined", false, "alliance"],
    ["info", "New join request", false, "alliance"],
    ["info", "Alliance level 4", false, "alliance"],
    ["friend", "Friend request", false, "friends"],
    ["friend", "Friend request accepted", false, "friends"],
    ["achievement", "Achievement unlocked", false, "achievements"],
    ["achievement", "Achievements unlocked", false, "achievements"],
    ["report", "Update on your report", false, "reports"],
    ["🔑", "Username changed", false, "account"],
    ["🔑", "Password changed", false, "account"],
    ["moderation", "Password reset link", false, "account"],
    ["info", "Verify your email address", false, "account"],
    ["warning", "Verify your email", false, "account"],
    ["info", "Your account recovery code", false, "account"],
    ["info", "Your login name changed", false, "account"],
    ["info", "Your account is linked", false, "account"],
    ["info", "Your link request was declined", false, "account"],
    ["info", "Your account link was removed", false, "account"],
    ["info", "Appeal approved", false, "staff"],
    ["moderation", "Appeal rejected", false, "staff"],
    ["info", "Suspension lifted", false, "staff"],
    ["info", "Gallery template removed", false, "staff"],
    ["gift", "A gift from the team", false, "staff"],
    ["warning", "Please read the rules", false, "staff"],
    ["maintenance", "Maintenance tonight", true, "staff"],
    ["info", "Welcome to openplace", true, "staff"],
  ];
  it.each(cases)("%s / %s (broadcast %s) is %s", (icon, title, isSystem, category) => {
    expect(categoryOf({ type: "report_feedback", icon, title, isSystem })).toBe(category);
  });

  it("puts an unknown kind in the always-on staff category", () => {
    const unknown = categoryOf({ type: "season_pass", icon: "sparkles", title: "Something new", isSystem: false });
    expect(unknown).toBe("staff");
    expect(LOCKED_CATEGORIES.has(unknown)).toBe(true);
  });

  it("does not trust a staff broadcast that copies an alliance title", () => {
    expect(categoryOf({ type: "report_feedback", icon: "info", title: "New join request", isSystem: true })).toBe("staff");
  });

  it("reads a real type once the server sends one", () => {
    expect(categoryOf({ type: "friend_request", icon: "info", title: "Hi", isSystem: false })).toBe("friends");
  });
});

describe("filter", () => {
  it("hides only switched-off categories and never a locked one", () => {
    const items = [friend(), eventStart(), staff(), note("🔑", "Password changed")];
    const hidden = [...NOTIFICATION_CATEGORIES];
    expect(visibleNotifications(items, hidden).map((n) => n.title)).toEqual(["Server news", "Password changed"]);
    expect(visibleNotifications(items, ["friends"]).map((n) => n.title)).not.toContain("Friend request");
    expect(visibleNotifications(items, [])).toBe(items);
    expect(isHidden(staff(), ["staff"])).toBe(false);
  });

  it("takes hidden unread notifications off the badge count", () => {
    const page = [friend(), { ...friend(), read: true }, eventStart(), staff()];
    expect(visibleUnreadCount(3, page, ["friends"])).toBe(2);
    expect(visibleUnreadCount(3, page, ["friends", "events"])).toBe(1);
    expect(visibleUnreadCount(3, page, [])).toBe(3);
    expect(visibleUnreadCount(0, page, ["friends"])).toBe(0);
  });

  it("stores the choice per account and refuses locked categories", () => {
    const { setCategory, showAll } = useNotificationFilter.getState();
    setCategory(7, "friends", false);
    setCategory(7, "staff", false);
    setCategory(7, "account", false);
    expect(hiddenCategoriesOf(7)).toEqual(["friends"]);
    expect(hiddenCategoriesOf(8)).toEqual([]);
    expect(hiddenCategoriesOf(undefined)).toEqual([]);
    // A fresh page reads it back from storage.
    useNotificationFilter.setState({ byUser: {} });
    expect(hiddenCategoriesOf(7)).toEqual(["friends"]);
    setCategory(7, "friends", true);
    expect(hiddenCategoriesOf(7)).toEqual([]);
    setCategory(7, "events", false);
    showAll(7);
    useNotificationFilter.setState({ byUser: {} });
    expect(hiddenCategoriesOf(7)).toEqual([]);
  });

  it("ignores junk in storage", () => {
    window.localStorage.setItem("openplace:notif-hidden:7", JSON.stringify(["staff", "nope", "events"]));
    expect(hiddenCategoriesOf(7)).toEqual(["events"]);
    window.localStorage.setItem("openplace:notif-hidden:9", "{broken");
    expect(hiddenCategoriesOf(9)).toEqual([]);
  });
});

describe("NotificationsPanel category filter", () => {
  const renderPanel = () =>
    render(
      <MemoryRouter>
        <NotificationsPanel />
      </MemoryRouter>,
    );
  const list = () => screen.getByRole("list", { name: "Notifications" });

  beforeEach(() => {
    signIn(makeUser({ id: 7 }));
    useMapUi.setState({ notificationsOpen: true });
  });

  it("offers one switch per category, all on, the locked ones disabled", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend()] });
    renderPanel();
    await user.click(await screen.findByRole("button", { name: "Filter notifications" }));
    const switches = screen.getAllByRole("switch");
    expect(switches.map((s) => s.getAttribute("aria-checked"))).toEqual(Array(7).fill("true"));
    for (const name of ["Events", "Alliance", "Friends", "Achievements", "Report updates"]) {
      expect(screen.getByRole("switch", { name })).toBeEnabled();
    }
    expect(screen.getByRole("switch", { name: /Account and security/ })).toBeDisabled();
    expect(screen.getByRole("switch", { name: /Staff and moderation/ })).toBeDisabled();
  });

  it("hides a switched-off category, marks the button and remembers it", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend(), eventStart(), staff()] });
    renderPanel();
    await user.click(await screen.findByRole("button", { name: "Filter notifications" }));
    await user.click(screen.getByRole("switch", { name: "Friends" }));
    expect(within(list()).queryByText("Friend request")).toBeNull();
    expect(within(list()).getByText("Event started: Winter")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter notifications, 1 category hidden" })).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Events" }));
    expect(screen.getByRole("button", { name: "Filter notifications, 2 categories hidden" })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("openplace:notif-hidden:7")!)).toEqual(["events", "friends"]);
  });

  it("says when the filter hides everything and shows all again", async () => {
    const user = userEvent.setup();
    useNotificationFilter.getState().setCategory(7, "friends", false);
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend()] });
    renderPanel();
    expect(await screen.findByText("Hidden by your filter")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark all as read" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(within(list()).getByText("Friend request")).toBeInTheDocument();
    expect(window.localStorage.getItem("openplace:notif-hidden:7")).toBeNull();
  });

  it("marks only the visible notifications read while a filter is on", async () => {
    const user = userEvent.setup();
    useNotificationFilter.getState().setCategory(7, "friends", false);
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend(), eventStart(), staff()] });
    apiMock.markNotificationsRead.mockResolvedValue({ success: true });
    renderPanel();
    const markAll = await screen.findByRole("button", { name: "Mark all as read" });
    await waitFor(() => expect(markAll).toBeEnabled());
    await user.click(markAll);
    expect(apiMock.markNotificationsRead).toHaveBeenCalledWith([-5, -6]);
    expect(apiMock.markAllNotificationsRead).not.toHaveBeenCalled();
  });
});

describe("AccountMenu unread badge with a filter", () => {
  const trigger = () => screen.getByRole("button", { name: /Account menu/ });
  const renderMenu = () =>
    render(
      <MemoryRouter>
        <AccountMenu />
      </MemoryRouter>,
    );

  it("leaves hidden categories out of the count", async () => {
    useNotificationFilter.getState().setCategory(7, "friends", false);
    apiMock.getNotificationCount.mockResolvedValue({ count: 3 });
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend(), friend(), staff()] });
    signIn(makeUser({ id: 7 }));
    renderMenu();
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 1 unread notification"));
  });

  it("recounts when a category is switched", async () => {
    apiMock.getNotificationCount.mockResolvedValue({ count: 2 });
    apiMock.getNotificationPage.mockResolvedValue({ notifications: [friend(), staff()] });
    signIn(makeUser({ id: 7 }));
    renderMenu();
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 2 unread notifications"));
    expect(apiMock.getNotificationPage).not.toHaveBeenCalled();
    act(() => useNotificationFilter.getState().setCategory(7, "friends", false));
    await waitFor(() => expect(trigger()).toHaveAccessibleName("Account menu, 1 unread notification"));
  });
});
