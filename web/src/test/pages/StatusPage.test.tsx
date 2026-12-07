import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { translate as t } from "@/i18n";
import type { StatusSummary } from "@/api/types";
import StatusPage from "@/pages/StatusPage";
import { api } from "@/api";
import { pending, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;

/** 90 UTC days that end on 6 December 2026; measured since 27 October. */
function days(): StatusSummary["days"] {
  const end = Date.parse("2026-12-06T00:00:00Z");
  return Array.from({ length: 90 }, (_, i) => {
    const at = end - (89 - i) * 86_400_000;
    const date = new Date(at).toISOString().slice(0, 10);
    if (date < "2026-10-27") return { date, expected: 0, seen: 0 };
    if (date === "2026-12-06") return { date, expected: 144, seen: 144 };
    if (date === "2026-12-05") return { date, expected: 288, seen: 287 };
    if (date === "2026-12-04") return { date, expected: 288, seen: 264 };
    if (date === "2026-12-03") return { date, expected: 288, seen: 0 };
    return { date, expected: 288, seen: 288 };
  });
}

const SUMMARY: StatusSummary = {
  now: "2026-12-06T12:02:00.000Z",
  since: "2026-10-27T00:00:00.000Z",
  state: "operational",
  uptime: { day: 99.6528, week: 99.999, month: 98.2, quarter: 100 },
  days: days(),
  incidents: [
    { from: "2026-12-04T10:00:00.000Z", to: "2026-12-04T12:00:00.000Z", minutes: 120 },
    { from: "2026-12-03T00:00:00.000Z", to: "2026-12-03T00:35:00.000Z", minutes: 35 },
    { from: "2026-12-01T00:00:00.000Z", to: "2026-12-01T01:05:00.000Z", minutes: 65 },
  ],
  lastSnapshotAt: "2026-12-06T06:00:00.000Z",
};

const figure = (label: string) => screen.getByText(label).parentElement!;
const strip = () => screen.getByRole("slider", { name: t("status.bars") });

describe("StatusPage", () => {
  beforeEach(() => {
    resetMockApi(mockApi);
    mockApi.getStatusSummary.mockResolvedValue(SUMMARY);
  });

  it("holds the layout with skeletons while the first answer is on its way", async () => {
    mockApi.getStatusSummary.mockReturnValue(pending());
    const { container } = render(<StatusPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Status" })).toBeInTheDocument();
    expect(container.querySelectorAll("[data-slot=skeleton]").length).toBeGreaterThanOrEqual(7);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    // The labels are there already, so nothing moves when the numbers come.
    expect(screen.getByText("24 hours")).toBeInTheDocument();
    expect(screen.getByText("90 days ago")).toBeInTheDocument();
    await act(async () => {});
  });

  it("says the site works and shows the four uptime figures with two decimals", async () => {
    render(<StatusPage />);
    expect(await screen.findByRole("status")).toHaveTextContent("All systems working");
    expect(within(figure("24 hours")).getByText("99.65%")).toBeInTheDocument();
    // Rounded down: 99.999 is not shown as 100.
    expect(within(figure("7 days")).getByText("99.99%")).toBeInTheDocument();
    expect(within(figure("30 days")).getByText("98.20%")).toBeInTheDocument();
    expect(within(figure("90 days")).getByText("100.00%")).toBeInTheDocument();
    expect(screen.getByText(/Missing checks count as downtime\. Measured since Oct 2\d, 2026\.$/)).toBeInTheDocument();
    expect(screen.getByText(/^Last canvas snapshot: /)).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
  });

  it("says so in words when the server is slow", async () => {
    mockApi.getStatusSummary.mockResolvedValue({ ...SUMMARY, state: "degraded" });
    render(<StatusPage />);
    expect(await screen.findByRole("status")).toHaveTextContent("Some features are slow");
  });

  it("shows the failure with a Retry that loads the page", async () => {
    mockApi.getStatusSummary.mockRejectedValueOnce(new Error("down"));
    render(<StatusPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The server did not answer");
    expect(screen.queryByText("24 hours")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("status")).toHaveTextContent("All systems working");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mockApi.getStatusSummary).toHaveBeenCalledTimes(2);
  });

  it("has placeholders before the first check is recorded", async () => {
    mockApi.getStatusSummary.mockResolvedValue({
      ...SUMMARY,
      since: null,
      uptime: { day: null, week: null, month: null, quarter: null },
      days: days().map((day) => ({ ...day, expected: 0, seen: 0 })),
      incidents: [],
      lastSnapshotAt: null,
    });
    render(<StatusPage />);
    expect(await screen.findByRole("status")).toHaveTextContent("All systems working");
    // Four figures, the line above the strip and the downtime list.
    expect(screen.getAllByText("No data yet")).toHaveLength(6);
    expect(screen.queryByText(/Measured since/)).toBeNull();
    expect(screen.queryByText(/Last canvas snapshot/)).toBeNull();
    expect(screen.queryByText("No downtime in the last 30 days")).toBeNull();
    fireEvent.keyDown(strip(), { key: "End" });
    expect(strip()).toHaveAttribute("aria-valuetext", "Dec 6: no data");
  });

  describe("the 90-day strip", () => {
    it("draws one bar per day and totals the downtime while no day is picked", async () => {
      const { container } = render(<StatusPage />);
      await screen.findByRole("status");
      expect(container.querySelectorAll("rect[data-date]")).toHaveLength(90);
      // 1 + 24 + 288 missed checks of five minutes.
      expect(strip()).toHaveAttribute("aria-valuetext", "Downtime in 90 days: 26 h 5 min");
      expect(strip()).toHaveAttribute("tabindex", "0");
    });

    it("tells the four kinds of day apart by height", async () => {
      const { container } = render(<StatusPage />);
      await screen.findByRole("status");
      const height = (date: string) => Number(container.querySelector(`rect[data-date="${date}"]`)!.getAttribute("height"));
      const full = height("2026-12-06");
      const partial = height("2026-12-04");
      const down = height("2026-12-03");
      const none = height("2026-10-01");
      expect(full).toBeGreaterThan(height("2026-12-05"));
      expect(height("2026-12-05")).toBeGreaterThan(partial);
      expect(partial).toBeGreaterThan(down);
      expect(down).toBeGreaterThan(none);
      expect(none).toBeGreaterThan(0);
    });

    it("reads a day with the arrow keys", async () => {
      render(<StatusPage />);
      await screen.findByRole("status");
      const bars = strip();
      fireEvent.keyDown(bars, { key: "ArrowLeft" });
      expect(bars).toHaveAttribute("aria-valuetext", "Dec 6: 100%");
      fireEvent.keyDown(bars, { key: "ArrowLeft" });
      expect(screen.getByText("Dec 5: 99.65%, 5 minutes down")).toBeInTheDocument();
      fireEvent.keyDown(bars, { key: "ArrowLeft" });
      expect(bars).toHaveAttribute("aria-valuetext", "Dec 4: 91.66%, 2 h down");
      fireEvent.keyDown(bars, { key: "ArrowLeft" });
      expect(bars).toHaveAttribute("aria-valuetext", "Dec 3: 0.00%, 24 h down");
      fireEvent.keyDown(bars, { key: "Home" });
      expect(bars).toHaveAttribute("aria-valuetext", "Sep 8: no data");
      expect(bars).toHaveAttribute("aria-valuenow", "0");
      fireEvent.blur(bars);
      expect(bars).toHaveAttribute("aria-valuetext", "Downtime in 90 days: 26 h 5 min");
    });

    it("reads the day under a finger", async () => {
      render(<StatusPage />);
      await screen.findByRole("status");
      const bars = strip();
      bars.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 44, right: 900, bottom: 44, x: 0, y: 0, toJSON: () => ({}) });
      fireEvent.pointerDown(bars, { clientX: 885, pointerType: "touch" });
      expect(bars).toHaveAttribute("aria-valuetext", "Dec 5: 99.65%, 5 minutes down");
      // A finger that lifts leaves the day shown.
      fireEvent.pointerLeave(bars, { pointerType: "touch" });
      expect(bars).toHaveAttribute("aria-valuetext", "Dec 5: 99.65%, 5 minutes down");
    });
  });

  describe("the downtime list", () => {
    it("lists each incident with its start and how long it lasted", async () => {
      render(<StatusPage />);
      const list = await screen.findByRole("list", { name: t("status.incidents") });
      const rows = within(list).getAllByRole("listitem");
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent("2 h");
      expect(rows[1]).toHaveTextContent("35 minutes");
      expect(rows[2]).toHaveTextContent("1 h 5 min");
      const start = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
        .format(new Date("2026-12-04T10:00:00.000Z"));
      expect(within(rows[0]!).getByText(start).tagName).toBe("TIME");
    });

    it("says so when there was none", async () => {
      mockApi.getStatusSummary.mockResolvedValue({ ...SUMMARY, incidents: [] });
      render(<StatusPage />);
      expect(await screen.findByText("No downtime in the last 30 days")).toBeInTheDocument();
      expect(screen.queryByRole("list")).toBeNull();
    });
  });

  describe("refresh", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    });

    it("asks again every minute, only while the tab is visible", async () => {
      render(<StatusPage />);
      await act(async () => {});
      expect(mockApi.getStatusSummary).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(mockApi.getStatusSummary).toHaveBeenCalledTimes(2);

      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      await act(async () => {
        vi.advanceTimersByTime(180_000);
      });
      expect(mockApi.getStatusSummary).toHaveBeenCalledTimes(2);

      // Back on the tab: at once, not at the next minute.
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(mockApi.getStatusSummary).toHaveBeenCalledTimes(3);
    });

    it("keeps the numbers and says so when a later answer fails", async () => {
      render(<StatusPage />);
      await act(async () => {});
      mockApi.getStatusSummary.mockRejectedValueOnce(new Error("down"));
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("The server did not answer");
      expect(within(figure("24 hours")).getByText("99.65%")).toBeInTheDocument();
    });
  });
});
