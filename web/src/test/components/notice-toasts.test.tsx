import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { NotificationItem } from "@/api/types";
import { NoticeToasts } from "@/components/NoticeToasts";
import { useMapUi } from "@/components/map/map-ui-store";
import { useNotificationFilter } from "@/lib/notification-categories";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installLocalStorage } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { emitLive, resetLiveMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
const { toastMock } = vi.hoisted(() => ({ toastMock: Object.assign(vi.fn(), { dismiss: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());
installLocalStorage();

const notice = (over: Partial<NotificationItem>): NotificationItem => ({
  id: -1, read: false, createdAt: "2026-12-26T10:00:00.000Z", type: "report_feedback", icon: "event",
  title: "Event started: Harbour", message: "<p>Build it</p>", sendingUser: { id: -1, name: "System" }, isSystem: true, ...over,
});
const inbox = (...notifications: NotificationItem[]) => apiMock.getNotificationPage.mockResolvedValue({ notifications });
const shown = () => toastMock.mock.calls as [string, { id: string; action: { label: string } }][];

async function push(...notifications: NotificationItem[]) {
  inbox(...notifications);
  const before = apiMock.getNotificationPage.mock.calls.length;
  await act(async () => emitLive("notification"));
  await waitFor(() => expect(apiMock.getNotificationPage.mock.calls.length).toBeGreaterThan(before));
}

describe("NoticeToasts", () => {
  beforeEach(async () => {
    resetStores();
    resetApiMock();
    toastMock.mockReset();
    resetLiveMock();
    signIn(makeUser());
    useMapUi.setState({ notificationsOpen: false });
    inbox(notice({}));
    render(<MemoryRouter><NoticeToasts /></MemoryRouter>);
    await waitFor(() => expect(apiMock.getNotificationPage).toHaveBeenCalled());
    await act(async () => {});
  });

  it("stays silent about what was there already, and shows what arrives once", async () => {
    expect(shown()).toHaveLength(0);
    const fresh = notice({ id: 7, icon: "achievement", title: "Achievement", createdAt: "2026-12-26T10:05:00.000Z", isSystem: false });
    await push(fresh, notice({}));
    expect(shown().map(([title]) => title)).toEqual(["Achievement"]);
    await push(fresh, notice({}));
    expect(shown()).toHaveLength(1);
  });

  it("shows an edited notice again, by the event's name, with a way to the place", async () => {
    await push(notice({ createdAt: "2026-12-26T11:00:00.000Z", updateNote: "Tile 2 of 5 is open", location: { lat: 1, lng: 2, zoom: 12 } }));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]![0]).toBe("Harbour");
    expect(shown()[0]![1].action.label).toBe("Go there");
    act(() => useMapUi.setState({ notificationsOpen: true }));
    expect(toastMock.dismiss).toHaveBeenCalledWith("notice--1");
  });

  it("does not bring up an older notice that a deletion moved into the page", async () => {
    await push(notice({ id: -9, createdAt: "2026-12-20T10:00:00.000Z" }));
    expect(shown()).toHaveLength(0);
  });

  it("follows the category filter and leaves the open panel alone", async () => {
    act(() => useNotificationFilter.getState().setCategory(makeUser().id, "events", false));
    await push(notice({ createdAt: "2026-12-26T11:00:00.000Z" }));
    expect(shown()).toHaveLength(0);
    act(() => useNotificationFilter.getState().showAll(makeUser().id));
    act(() => useMapUi.setState({ notificationsOpen: true }));
    await push(notice({ createdAt: "2026-12-26T12:00:00.000Z" }));
    expect(shown()).toHaveLength(0);
  });
});
