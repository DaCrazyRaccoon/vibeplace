/**
 * The maintenance banner (components/MaintenanceBanner.tsx, lib/maintenance.ts):
 * shown only while staff have it on, closed per banner, read lightly, and
 * laid out as an overlay that reserves nothing.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { MaintenanceState } from "@/api/types";
import { MaintenanceBanner } from "@/components/MaintenanceBanner";
import { MAINTENANCE_CLEAR_VAR, MAINTENANCE_POLL_MS, resetMaintenanceForTests, setMaintenanceState } from "@/lib/maintenance";
import { en } from "@/i18n";
import { resetApiMock, type ApiMock } from "../helpers/api-fake";
import { installLocalStorage } from "./helpers/dom";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});

const liveHandlers = new Set<() => void>();
vi.mock("@/lib/live", () => ({
  onLive: vi.fn((event: string, handler: () => void) => {
    if (event !== "maintenance") throw new Error(`unexpected live event ${event}`);
    liveHandlers.add(handler);
    return () => liveHandlers.delete(handler);
  }),
}));

installLocalStorage();

const mockApi = api as unknown as ApiMock;
const OFF: MaintenanceState = { on: false, message: null, endsAt: null, updatedAt: null };
const ON: MaintenanceState = { on: true, message: null, endsAt: null, updatedAt: "2026-12-11T10:00:00.000Z" };
const banner = () => screen.queryByTestId("maintenance-banner");

/** Renders the banner and waits for its first read. */
async function show(state: MaintenanceState) {
  mockApi.getMaintenance.mockResolvedValue(state);
  const view = render(<MaintenanceBanner />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  resetApiMock(mockApi);
  resetMaintenanceForTests();
  liveHandlers.clear();
  window.localStorage.clear();
});

describe("MaintenanceBanner", () => {
  it("renders nothing while maintenance is off, before the first answer and after it", async () => {
    mockApi.getMaintenance.mockResolvedValue(OFF);
    const { container } = render(<MaintenanceBanner />);
    expect(container).toBeEmptyDOMElement();
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    expect(document.documentElement.style.getPropertyValue(MAINTENANCE_CLEAR_VAR)).toBe("");
  });

  it("shows the app's own sentence when staff gave no text", async () => {
    await show(ON);
    expect(banner()).toHaveTextContent("Maintenance in progress. Some things may be slow.");
    expect(banner()).toHaveAttribute("role", "status");
  });

  it("shows the staff text, and the expected end only while it is ahead", async () => {
    const ahead = new Date(Date.now() + 60 * 60_000);
    const view = await show({ ...ON, message: "Moving to a new server.", endsAt: ahead.toISOString() });
    const time = ahead.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(banner()).toHaveTextContent("Moving to a new server.");
    expect(banner()).toHaveTextContent(`Expected back at ${ahead.toDateString() === new Date().toDateString() ? time : ""}`);
    expect(banner()).not.toHaveTextContent("Maintenance in progress");
    view.unmount();

    resetMaintenanceForTests();
    await show({ ...ON, endsAt: new Date(Date.now() - 60_000).toISOString() });
    expect(banner()).not.toHaveTextContent("Expected back");
  });

  it("is an overlay under the top bar: fixed, click-through around the notice, moved by transform and opacity only", async () => {
    await show(ON);
    const overlay = banner()!.parentElement!;
    expect(overlay).toHaveClass("fixed", "inset-x-0", "pointer-events-none");
    expect(overlay.style.top).toContain("3.75rem");
    expect(overlay.className).not.toMatch(/\bbottom-|\binset-0\b|\bsticky\b/);
    expect(banner()).toHaveClass("pointer-events-auto", "animate-in", "fade-in", "slide-in-from-top-2", "motion-reduce:animate-none");
    // No size or margin transition that would move the page.
    expect(banner()!.className).not.toMatch(/transition-(all|\[height|\[margin)|\bh-0\b/);
  });

  it("closes for good, and comes back when staff change the banner", async () => {
    const view = await show(ON);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner()).toBeNull();
    view.unmount();

    // A new page load: still closed.
    resetMaintenanceForTests();
    const again = await show(ON);
    expect(banner()).toBeNull();

    // Staff change the text: a new banner.
    act(() => setMaintenanceState({ ...ON, message: "Back in ten minutes.", updatedAt: "2026-12-11T11:00:00.000Z" }));
    expect(banner()).toHaveTextContent("Back in ten minutes.");
    again.unmount();
  });

  it("goes away when staff switch it off", async () => {
    await show(ON);
    expect(banner()).not.toBeNull();
    act(() => setMaintenanceState({ ...OFF, updatedAt: "2026-12-11T12:00:00.000Z" }));
    expect(banner()).toBeNull();
    expect(document.documentElement.style.getPropertyValue(MAINTENANCE_CLEAR_VAR)).toBe("");
  });

  it("tells the phone toasts how far down to start while it shows", async () => {
    const view = await show(ON);
    expect(document.documentElement.style.getPropertyValue(MAINTENANCE_CLEAR_VAR)).toMatch(/^\d+px$/);
    view.unmount();
    expect(document.documentElement.style.getPropertyValue(MAINTENANCE_CLEAR_VAR)).toBe("");
  });

  it("asks again every two minutes while the tab is in view, and on the live signal", async () => {
    vi.useFakeTimers();
    mockApi.getMaintenance.mockResolvedValue(OFF);
    const view = render(<MaintenanceBanner />);
    await act(async () => {});
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(1);

    mockApi.getMaintenance.mockResolvedValue(ON);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
    });
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(2);
    expect(banner()).not.toBeNull();

    // A hidden tab does not ask.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
    });
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(2);
    // Back in view with an old answer: it asks at once.
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(3);

    expect(liveHandlers.size).toBe(1);
    await act(async () => {
      for (const handler of liveHandlers) handler();
    });
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(4);

    view.unmount();
    expect(liveHandlers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * MAINTENANCE_POLL_MS);
    expect(mockApi.getMaintenance).toHaveBeenCalledTimes(4);
  });

  it("keeps what it shows when a read fails", async () => {
    vi.useFakeTimers();
    await show(ON);
    mockApi.getMaintenance.mockRejectedValue(new Error("offline"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
    });
    expect(banner()).not.toBeNull();
    vi.useRealTimers();
    await waitFor(() => expect(mockApi.getMaintenance).toHaveBeenCalledTimes(2));
  });

  it("keeps its texts short and free of dashes", () => {
    const dict = en as Record<string, string>;
    for (const key of ["maintenance.default", "maintenance.ends", "maintenance.dismiss"]) {
      expect(dict[key], key).not.toMatch(/[—–]/);
      expect(dict[key].length, key).toBeLessThanOrEqual(60);
    }
  });
});
