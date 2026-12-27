import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatDateTime } from "@/lib/format-time";
import { MemoryRouter, useLocation } from "react-router";
import { NotificationsPanel } from "@/components/map/NotificationsPanel";
import { useMapUi } from "@/components/map/map-ui-store";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installClipboard } from "./helpers/dom";
import { makeNotification } from "./helpers/fixtures";
import {
  emitLive,
  liveHandlerCount,
  mobileState,
  resetLiveMock,
  resetToastMock,
  toastMock,
} from "./helpers/ui-mocks";
import { resetStores } from "./helpers/stores";
import { useTemplates } from "@/templates/store";
import type { NotificationPage, SuccessResponse } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () =>
  (await import("./helpers/ui-mocks")).sonnerModule(),
);
vi.mock("@/hooks/use-mobile", async () =>
  (await import("./helpers/ui-mocks")).useMobileModule(),
);
vi.mock("@/lib/live", async () =>
  (await import("./helpers/ui-mocks")).liveModule(),
);

const preview = vi.hoisted(() => ({
  getTemplatePreview: vi.fn<(code: string) => Promise<string | null>>(),
}));
vi.mock("@/lib/template-preview", () => preview);

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <NotificationsPanel />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function page(
  ...notifications: ReturnType<typeof makeNotification>[]
): NotificationPage {
  return { notifications };
}

const open = () => useMapUi.setState({ notificationsOpen: true });
const list = () => screen.getByRole("list", { name: "Notifications" });
const rowButton = (title: string) =>
  within(list()).getByRole("button", { name: new RegExp(title) });

let writeText: ReturnType<typeof installClipboard>;

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  resetLiveMock();
  preview.getTemplatePreview.mockReset().mockResolvedValue(null);
  mobileState.value = false;
  writeText = installClipboard();
  apiMock.getActiveGameEvents.mockResolvedValue({ events: [] });
});

describe("NotificationsPanel loading states", () => {
  it("fetches nothing while closed", () => {
    renderPanel();
    expect(apiMock.getNotificationPage).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows skeletons, then the list", async () => {
    const pending = deferred<NotificationPage>();
    apiMock.getNotificationPage.mockReturnValueOnce(pending.promise);
    open();
    renderPanel();
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("dialog", { name: "Notifications" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Loading…")).toBeInTheDocument();
    pending.resolve(page(makeNotification({ title: "Hello there" })));
    expect(await screen.findByText("Hello there")).toBeInTheDocument();
    expect(screen.queryByLabelText("Loading…")).toBeNull();
  });

  it("shows the error state and retries", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(page(makeNotification({ title: "Recovered" })));
    open();
    renderPanel();
    expect(
      await screen.findByText("Couldn't load notifications."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Recovered")).toBeInTheDocument();
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2);
  });

  it("shows the empty state", async () => {
    apiMock.getNotificationPage.mockResolvedValueOnce(page());
    open();
    renderPanel();
    expect(await screen.findByText("No notifications")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Updates about your reports and the game will show up here.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mark all as read" }),
    ).toBeDisabled();
  });

  it("keeps the previous items visible while re-fetching on re-open (stale-while-revalidate)", async () => {
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(makeNotification({ title: "First load" })),
    );
    open();
    renderPanel();
    await screen.findByText("First load");
    act(() => useMapUi.getState().setNotificationsOpen(false));
    apiMock.getNotificationPage.mockReturnValueOnce(new Promise(() => {}));
    act(() => useMapUi.getState().setNotificationsOpen(true));
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2);
    expect(screen.getByText("First load")).toBeInTheDocument();
    expect(screen.queryByLabelText("Loading…")).toBeNull();
  });

  it("uses a bottom sheet on mobile", async () => {
    mobileState.value = true;
    apiMock.getNotificationPage.mockResolvedValueOnce(page());
    open();
    renderPanel();
    expect(await screen.findByRole("dialog")).toHaveClass("bottom-0");
  });
});

describe("NotificationsPanel list rows", () => {
  it("renders unread, read, system and game-event rows with their meta lines", async () => {
    const createdAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({ id: 1, title: "Unread one", createdAt }),
        makeNotification({ id: 2, title: "Read one", read: true }),
        makeNotification({
          id: 3,
          title: "System one",
          isSystem: true,
          icon: "maintenance",
        }),
        makeNotification({
          id: 4,
          title: "Event one",
          isSystem: true,
          icon: "event",
        }),
        makeNotification({
          id: 5,
          title: "Event two",
          isSystem: true,
          icon: "event",
          read: true,
        }),
      ),
    );
    open();
    renderPanel();
    await screen.findByText("Unread one");
    const items = within(list()).getAllByRole("listitem");
    expect(items).toHaveLength(5);

    // A person as sender is named on the row; "Unread" is for screen readers.
    expect(items[0]).toHaveTextContent("From Mod Bob");
    expect(within(items[0]).getByText("Unread")).toHaveClass("sr-only");
    expect(within(items[0]).getByText("Unread one")).toHaveClass(
      "font-semibold",
    );
    const time = within(items[0]).getByText("2 hours ago");
    expect(time).toHaveAttribute("datetime", createdAt);
    expect(time).toHaveAttribute("title", formatDateTime(new Date(createdAt)));

    expect(items[1]).toHaveTextContent("From Mod Bob");
    expect(items[1]).not.toHaveTextContent("Unread");
    expect(within(items[1]).getByText("Read one")).not.toHaveClass(
      "font-semibold",
    );

    // The system as sender says nothing on a row: the line is left out.
    expect(items[2]).not.toHaveTextContent("System message");
    expect(items[2]).not.toHaveTextContent("From");
    expect(within(items[2]).getByText("Unread")).toHaveClass("sr-only");
    expect(items[2].querySelector("svg.lucide-wrench")).not.toBeNull();

    // Sticky events are gone (audit R-71): a game-event broadcast is a
    // normal system row — no "pinned" meta line, and it can be deleted.
    expect(items[3]).not.toHaveTextContent("System message");
    expect(items[3]).not.toHaveTextContent("pinned");
    expect(items[3].querySelector("svg.lucide-party-popper")).not.toBeNull();

    expect(items[4]).not.toHaveTextContent("System message");
    expect(items[4]).not.toHaveTextContent("Unread");
    for (const index of [0, 1, 2, 3, 4]) {
      expect(
        within(items[index]).getByRole("button", {
          name: "Delete notification",
        }),
      ).toBeInTheDocument();
    }
  });

  it.each([
    ["warning", "lucide-triangle-alert"],
    ["event", "lucide-party-popper"],
    ["maintenance", "lucide-wrench"],
    ["moderation", "lucide-shield"],
    ["report", "lucide-shield"],
    ["gift", "lucide-gift"],
    ["info", "lucide-info"],
    ["unknown-preset", "lucide-bell"],
  ])("maps the %s icon preset to %s", async (icon, cls) => {
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(makeNotification({ title: "Icon row", icon })),
    );
    open();
    renderPanel();
    await screen.findByText("Icon row");
    const item = within(list()).getByRole("listitem");
    expect(item.querySelector(`svg.${cls}`)).not.toBeNull();
  });

  it("moves the relative times on once a minute while open (audits P-30/P-52b removed the re-renders that did it)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-26T12:00:00Z"));
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    try {
      const createdAt = new Date(Date.now() - 60_000).toISOString();
      apiMock.getNotificationPage.mockResolvedValueOnce(
        page(makeNotification({ id: 1, title: "Tick row", createdAt })),
      );
      open();
      renderPanel();
      await screen.findByText("Tick row");
      expect(within(list()).getByText("1 minute ago")).toBeInTheDocument();
      const minuteTick = setIntervalSpy.mock.calls.find(
        ([, ms]) => ms === 60_000,
      )?.[0] as (() => void) | undefined;
      expect(minuteTick).toBeDefined();
      vi.setSystemTime(new Date(Date.now() + 180_000));
      act(() => minuteTick!());
      expect(within(list()).getByText("4 minutes ago")).toBeInTheDocument();
    } finally {
      setIntervalSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("renders server HTML messages as stripped plain text", async () => {
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({
          title: "Html row",
          message:
            "<b>Bold</b> text &amp; <script>alert(1)</script><img src=x onerror=alert(2)>",
        }),
      ),
    );
    open();
    renderPanel();
    await screen.findByText("Html row");
    const item = within(list()).getByRole("listitem");
    expect(item.querySelector("b, script, img")).toBeNull();
    expect(item).toHaveTextContent("Bold text & alert(1)");
  });

  it("parses each notification message once, not on every render (Batch 4, F3-18)", async () => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    try {
      apiMock.getNotificationPage.mockResolvedValueOnce(
        page(
          makeNotification({
            id: 91,
            title: "Memo row",
            message: "<b>Once</b> only please",
          }),
        ),
      );
      open();
      const view = renderPanel();
      await screen.findByText("Memo row");
      const first = parse.mock.calls.filter(
        (call) => call[0] === "<b>Once</b> only please",
      ).length;
      expect(first).toBe(1);
      const again = (
        <MemoryRouter initialEntries={["/"]}>
          <NotificationsPanel />
          <LocationProbe />
        </MemoryRouter>
      );
      view.rerender(again);
      view.rerender(again);
      expect(
        parse.mock.calls.filter((call) => call[0] === "<b>Once</b> only please")
          .length,
      ).toBe(1);
    } finally {
      parse.mockRestore();
    }
  });
});

describe("NotificationsPanel mark as read", () => {
  it("leaves the sender off a row sent by the staff team and keeps it in the detail view", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({
          id: 21,
          title: "Team note",
          read: true,
          sendingUser: { id: 0, name: "Admin team" },
        }),
      ),
    );
    open();
    renderPanel();
    await screen.findByText("Team note");
    expect(within(list()).getByRole("listitem")).not.toHaveTextContent(
      "Admin team",
    );
    await user.click(rowButton("Team note"));
    expect(screen.getByRole("article")).toHaveTextContent("From Admin team");
  });

  it("keeps the mark-all icon button in the header, disabled while nothing is unread, and marks everything optimistically", async () => {
    const user = userEvent.setup();
    const pending = deferred<SuccessResponse>();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({ id: 1, title: "A" }),
        makeNotification({ id: 2, title: "B", read: true }),
      ),
    );
    apiMock.markAllNotificationsRead.mockReturnValueOnce(pending.promise);
    open();
    renderPanel();
    await screen.findByText("A");
    const markAll = screen.getByRole("button", { name: "Mark all as read" });
    expect(markAll).toHaveAttribute("title", "Mark all as read");
    expect(markAll).toBeEnabled();
    // In the header, where the filter button is: no row of its own.
    expect(screen.getByRole("heading").parentElement).toContainElement(
      markAll,
    );
    await user.click(markAll);
    expect(apiMock.markAllNotificationsRead).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Unread/)).toBeNull();
    // It stays in place, disabled, once nothing is unread (optimistic update).
    expect(markAll).toBeDisabled();
    pending.resolve({ success: true });
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        "All notifications marked as read.",
      ),
    );
    expect(markAll).toBeDisabled();
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(1);
  });

  it("reloads when mark-all fails", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage
      .mockResolvedValueOnce(page(makeNotification({ id: 1, title: "A" })))
      .mockResolvedValueOnce(page(makeNotification({ id: 1, title: "A" })));
    apiMock.markAllNotificationsRead.mockRejectedValueOnce(new Error("no"));
    open();
    renderPanel();
    await screen.findByText("A");
    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() =>
      expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByText(/Unread/)).toBeInTheDocument();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("opening an unread notification marks it read and shows the detail view", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({
          id: 11,
          title: "Open me",
          message: "Body <i>text</i>",
        }),
      ),
    );
    apiMock.markNotificationsRead.mockResolvedValueOnce({ success: true });
    open();
    renderPanel();
    await screen.findByText("Open me");
    await user.click(rowButton("Open me"));
    expect(apiMock.markNotificationsRead).toHaveBeenCalledWith([11]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Open me");
    expect(screen.getByRole("article")).toHaveTextContent("Body text");
    expect(screen.getByRole("article")).toHaveTextContent("From Mod Bob");
    expect(screen.queryByRole("list")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Mark all as read" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Back to notifications" }),
    );
    expect(within(list()).getByRole("listitem")).not.toHaveTextContent(
      "Unread",
    );
  });

  it("does not call the api again for an already-read notification", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(makeNotification({ id: 12, title: "Seen", read: true })),
    );
    open();
    renderPanel();
    await screen.findByText("Seen");
    await user.click(rowButton("Seen"));
    expect(apiMock.markNotificationsRead).not.toHaveBeenCalled();
  });

  it("reloads the list when marking read fails", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage
      .mockResolvedValueOnce(page(makeNotification({ id: 13, title: "Flaky" })))
      .mockResolvedValueOnce(
        page(makeNotification({ id: 13, title: "Flaky" })),
      );
    apiMock.markNotificationsRead.mockRejectedValueOnce(new Error("no"));
    open();
    renderPanel();
    await screen.findByText("Flaky");
    await user.click(rowButton("Flaky"));
    await waitFor(() =>
      expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2),
    );
  });

  it("shows the system label in the detail view of a game-event broadcast, with a delete button and no pinned banner (R-71)", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({
          id: 14,
          title: "Event sys",
          isSystem: true,
          icon: "event",
          read: true,
        }),
      ),
    );
    open();
    renderPanel();
    await screen.findByText("Event sys");
    await user.click(rowButton("Event sys"));
    const article = screen.getByRole("article");
    expect(article).toHaveTextContent("System message");
    expect(article).not.toHaveTextContent("Event · ends");
    expect(article).not.toHaveTextContent("pinned");
    expect(
      within(article).getByRole("button", { name: "Delete notification" }),
    ).toBeInTheDocument();
  });
});

describe("NotificationsPanel delete", () => {
  it("removes the row optimistically and calls the api", async () => {
    const user = userEvent.setup();
    const pending = deferred<SuccessResponse>();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({ id: 21, title: "Keep" }),
        makeNotification({ id: 22, title: "Drop" }),
      ),
    );
    apiMock.deleteNotifications.mockReturnValueOnce(pending.promise);
    open();
    renderPanel();
    await screen.findByText("Drop");
    const dropRow = within(list()).getAllByRole("listitem")[1];
    await user.click(
      within(dropRow).getByRole("button", { name: "Delete notification" }),
    );
    expect(apiMock.deleteNotifications).toHaveBeenCalledWith([22]);
    expect(screen.queryByText("Drop")).toBeNull();
    expect(screen.getByText("Keep")).toBeInTheDocument();
    pending.resolve({ success: true });
    await act(async () => {});
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("deletes everything at once after a confirmation", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage
      .mockResolvedValueOnce(page(makeNotification({ id: 31, title: "One" }), makeNotification({ id: 32, title: "Two" })))
      .mockResolvedValue(page());
    apiMock.deleteAllNotifications.mockResolvedValueOnce({ success: true });
    open();
    renderPanel();
    await screen.findByText("One");
    await user.click(screen.getByRole("button", { name: "Delete all" }));
    expect(apiMock.deleteAllNotifications).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog", { name: "Delete all notifications?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete all" }));
    await screen.findByText("No notifications");
    expect(apiMock.deleteAllNotifications).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith("Notifications deleted.");
    expect(screen.getByRole("button", { name: "Delete all" })).toBeDisabled();
  });

  it("shows what changed on an edited notice, under the event's name", async () => {
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(makeNotification({ id: -33, title: "Event started: Harbour", updateNote: "Tile 2 of 5 is open" })),
    );
    open();
    renderPanel();
    expect(await screen.findByText("Harbour")).toBeInTheDocument();
    expect(screen.getByText("Updated")).toBeInTheDocument();
    expect(screen.getByText("Tile 2 of 5 is open")).toBeInTheDocument();
  });

  it("toasts and reloads when the server refuses the deletion", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage
      .mockResolvedValueOnce(
        page(makeNotification({ id: 23, title: "Sticky" })),
      )
      .mockResolvedValueOnce(
        page(makeNotification({ id: 23, title: "Sticky" })),
      );
    apiMock.deleteNotifications.mockRejectedValueOnce(new Error("refused"));
    open();
    renderPanel();
    await screen.findByText("Sticky");
    await user.click(
      screen.getByRole("button", { name: "Delete notification" }),
    );
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Couldn't delete the notification.",
      ),
    );
    await waitFor(() =>
      expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByText("Sticky")).toBeInTheDocument();
  });

  it("deleting from the detail view returns to the list without the item", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        makeNotification({ id: 24, title: "Detail drop", read: true }),
        makeNotification({ id: 25, title: "Other", read: true }),
      ),
    );
    apiMock.deleteNotifications.mockResolvedValueOnce({ success: true });
    open();
    renderPanel();
    await screen.findByText("Detail drop");
    await user.click(rowButton("Detail drop"));
    await user.click(
      within(screen.getByRole("article")).getByRole("button", {
        name: "Delete notification",
      }),
    );
    expect(apiMock.deleteNotifications).toHaveBeenCalledWith([24]);
    expect(screen.queryByRole("article")).toBeNull();
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Other")).toBeInTheDocument();
  });
});

describe("NotificationsPanel event attachments", () => {
  const withAttachments = () =>
    makeNotification({
      id: 31,
      title: "Event with extras",
      read: true,
      location: { lat: 50.85, lng: 4.35, zoom: 14 },
      templateCode: "ABCDEFGHIJ",
    });

  it("cannot be deleted while its event runs, and can once it has ended", async () => {
    const user = userEvent.setup();
    const running = {
      locationLat: 50.85,
      locationLng: 4.35,
      templateCode: "ABCDEFGHIJ",
    };
    apiMock.getActiveGameEvents.mockResolvedValueOnce({
      events: [running],
    } as never);
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(withAttachments(), makeNotification({ id: 32, title: "Plain" })),
    );
    open();
    const view = renderPanel();
    await screen.findByText("Event with extras");
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Delete notification" }),
      ).toHaveLength(1),
    );
    await user.click(rowButton("Event with extras"));
    expect(
      screen.queryByRole("button", { name: "Delete notification" }),
    ).toBeNull();
    expect(
      screen.getByText("This stays here until the event ends."),
    ).toBeInTheDocument();
    view.unmount();

    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    renderPanel();
    await screen.findByText("Event with extras");
    expect(
      screen.getAllByRole("button", { name: "Delete notification" }),
    ).toHaveLength(1);
  });

  it("a notice that names its event follows that event, whatever its location", async () => {
    const user = userEvent.setup();
    const notice = () => makeNotification({ id: 33, title: "Treasure hunt", read: true, eventId: 7 });
    apiMock.getActiveGameEvents.mockResolvedValueOnce({ events: [{ id: 7, locationLat: 1, locationLng: 2 }] } as never);
    apiMock.getNotificationPage.mockResolvedValueOnce(page(notice()));
    open();
    const view = renderPanel();
    await screen.findByText("Treasure hunt");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete notification" })).toBeNull());
    await user.click(rowButton("Treasure hunt"));
    expect(screen.queryByRole("button", { name: "Delete notification" })).toBeNull();
    view.unmount();

    // Another event at the same place does not keep it.
    apiMock.getActiveGameEvents.mockResolvedValueOnce({ events: [{ id: 8, locationLat: 1, locationLng: 2 }] } as never);
    apiMock.getNotificationPage.mockResolvedValueOnce(page(notice()));
    renderPanel();
    await screen.findByText("Treasure hunt");
    expect(screen.getAllByRole("button", { name: "Delete notification" })).toHaveLength(1);
  });

  it("jumps to the event location and closes the panel", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    await user.click(rowButton("Event with extras"));
    await user.click(
      screen.getByRole("button", { name: "Open event location" }),
    );
    expect(useMapUi.getState().notificationsOpen).toBe(false);
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/?lat=50.85&lng=4.35&zoom=14",
    );
  });

  it("shows a skeleton while the template preview loads, then the image (or nothing)", async () => {
    const user = userEvent.setup();
    const pending = deferred<string | null>();
    preview.getTemplatePreview.mockReturnValueOnce(pending.promise);
    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    await user.click(rowButton("Event with extras"));
    expect(preview.getTemplatePreview).toHaveBeenCalledWith("ABCDEFGHIJ");
    expect(screen.queryByRole("img", { name: "Template preview" })).toBeNull();
    pending.resolve("data:image/png;base64,QUJD");
    const img = await screen.findByRole("img", { name: "Template preview" });
    expect(img).toHaveAttribute("src", "data:image/png;base64,QUJD");
    expect(screen.getByText("ABCDEFGHIJ")).toBeInTheDocument();
  });

  it("renders no preview when the share service cannot resolve the code", async () => {
    const user = userEvent.setup();
    preview.getTemplatePreview.mockResolvedValueOnce(null);
    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    await user.click(rowButton("Event with extras"));
    await act(async () => {});
    expect(screen.queryByRole("img", { name: "Template preview" })).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Copy template code/ }),
    ).toBeInTheDocument();
  });

  it("copies the code, toasts and flips the icon to a check for 1.6 s", async () => {
    vi.useFakeTimers();
    try {
      apiMock.getNotificationPage.mockResolvedValueOnce(
        page(withAttachments()),
      );
      open();
      renderPanel();
      await act(async () => {});
      fireEvent.click(rowButton("Event with extras"));
      const copy = screen.getByRole("button", { name: /^Copy template code/ });
      expect(copy.querySelector("svg.lucide-copy")).not.toBeNull();
      fireEvent.click(copy);
      await act(async () => {});
      expect(writeText).toHaveBeenCalledWith("ABCDEFGHIJ");
      expect(toastMock.success).toHaveBeenCalledWith(
        "Template share code copied.",
      );
      expect(copy.querySelector("svg.lucide-check")).not.toBeNull();
      expect(copy).toHaveClass("bg-success/10");
      act(() => vi.advanceTimersByTime(1599));
      expect(copy.querySelector("svg.lucide-check")).not.toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(copy.querySelector("svg.lucide-copy")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("toasts an error when neither the clipboard API nor execCommand works", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    fireEvent.click(rowButton("Event with extras"));
    fireEvent.click(screen.getByRole("button", { name: /^Copy template code/ }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Couldn't copy. Select it and copy manually.",
      ),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: /^Copy template code/ })
        .querySelector("svg.lucide-copy"),
    ).not.toBeNull();
  });

  it("resets the copied check mark when another notification is opened", async () => {
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(
        withAttachments(),
        makeNotification({
          id: 32,
          title: "Second event",
          read: true,
          templateCode: "KLMNOPQRST",
        }),
      ),
    );
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    fireEvent.click(rowButton("Event with extras"));
    fireEvent.click(screen.getByRole("button", { name: /^Copy template code/ }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /^Copy template code/ })
          .querySelector("svg.lucide-check"),
      ).not.toBeNull(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Back to notifications" }),
    );
    fireEvent.click(rowButton("Second event"));
    expect(
      screen
        .getByRole("button", { name: /^Copy template code/ })
        .querySelector("svg.lucide-copy"),
    ).not.toBeNull();
    expect(screen.getByText("KLMNOPQRST")).toBeInTheDocument();
    // The second preview resolves to no image: nothing to wait for, so flush it.
    await act(async () => {});
  });

  it("opens the template import dialog on the code and closes the panel", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(page(withAttachments()));
    open();
    renderPanel();
    await screen.findByText("Event with extras");
    await user.click(rowButton("Event with extras"));
    expect(useTemplates.getState().importCode).toBeNull();
    await user.click(screen.getByRole("button", { name: "Import template" }));
    expect(useMapUi.getState().notificationsOpen).toBe(false);
    expect(useTemplates.getState().importCode).toBe("ABCDEFGHIJ");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("shows no attachment box for plain notifications", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValueOnce(
      page(makeNotification({ id: 33, title: "Plain", read: true })),
    );
    open();
    renderPanel();
    await screen.findByText("Plain");
    await user.click(rowButton("Plain"));
    expect(
      screen.queryByRole("button", { name: "Open event location" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Copy template code/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Import template" }),
    ).toBeNull();
  });
});

describe("NotificationsPanel live updates and closing", () => {
  it("subscribes to the notification signal while open and re-fetches on push", async () => {
    apiMock.getNotificationPage
      .mockResolvedValueOnce(
        page(makeNotification({ id: 41, title: "Before push" })),
      )
      .mockResolvedValueOnce(
        page(makeNotification({ id: 42, title: "After push" })),
      );
    open();
    renderPanel();
    await screen.findByText("Before push");
    expect(liveHandlerCount("notification")).toBe(1);
    act(() => emitLive("notification"));
    expect(await screen.findByText("After push")).toBeInTheDocument();
    expect(apiMock.getNotificationPage).toHaveBeenCalledTimes(2);
  });

  it("does not subscribe while closed and unsubscribes on close", async () => {
    renderPanel();
    expect(liveHandlerCount("notification")).toBe(0);
    apiMock.getNotificationPage.mockResolvedValueOnce(page());
    act(() => open());
    await screen.findByText("No notifications");
    expect(liveHandlerCount("notification")).toBe(1);
    act(() => useMapUi.getState().setNotificationsOpen(false));
    expect(liveHandlerCount("notification")).toBe(0);
  });

  it("Escape closes the sheet through the store and forgets the selected notification", async () => {
    const user = userEvent.setup();
    apiMock.getNotificationPage.mockResolvedValue(
      page(makeNotification({ id: 51, title: "Detail", read: true })),
    );
    open();
    renderPanel();
    await screen.findByText("Detail");
    await user.click(rowButton("Detail"));
    expect(screen.getByRole("article")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().notificationsOpen).toBe(false);
    act(() => open());
    await screen.findByRole("list", { name: "Notifications" });
    expect(screen.queryByRole("article")).toBeNull();
  });
});
