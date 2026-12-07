import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { AdminActivity } from "@/api/types";
import { fillGaps, lastSpan, nearestIndex, niceMax } from "@/lib/activity";
import AdminActivityPage from "@/pages/admin/AdminActivityPage";
import { type ApiMock, pending, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

const mockApi = api as unknown as ApiMock;

const ACTIVITY: AdminActivity = {
  generatedAt: "2026-03-10T12:30:00.000Z",
  days: [
    { date: "2026-03-07", painters: 10, pixels: 1000 },
    { date: "2026-03-09", painters: 40, pixels: 5000 },
    { date: "2026-03-10", painters: 25, pixels: 1234 },
  ],
  hours: [
    { hour: "2026-03-10T09:00:00.000Z", painters: 3, pixels: 30 },
    { hour: "2026-03-10T11:00:00.000Z", painters: 8, pixels: 80 },
  ],
  online: [
    { hour: "2026-03-10T10:00:00.000Z", players: 12, streams: 15 },
    { hour: "2026-03-10T11:00:00.000Z", players: 31, streams: 40 },
  ],
  onlineNow: { players: 17, streams: 20 },
};

const tile = (label: string) => screen.getByText(label).parentElement!;

beforeEach(() => {
  resetApiMock(mockApi);
});

describe("AdminActivityPage", () => {
  it("shows the three tiles and one chart per series", async () => {
    mockApi.getAdminActivity.mockResolvedValue(ACTIVITY);
    render(<AdminActivityPage />);
    await waitFor(() => expect(within(tile("Online now")).getByText("17")).toBeInTheDocument());
    expect(within(tile("Painters today (UTC)")).getByText("25")).toBeInTheDocument();
    expect(within(tile("Peak, 30 days")).getByText("31")).toBeInTheDocument();
    for (const name of ["Painters per day", "Painters per hour", "Players online"]) {
      expect(screen.getByRole("slider", { name })).toBeInTheDocument();
    }
    // The line above each chart names the peak until a point is picked.
    expect(screen.getByText(/^Peak on .*: 40 painters, 5,000 pixels$/)).toBeInTheDocument();
    expect(screen.getByText(/^Peak on .*: up to 31 online$/)).toBeInTheDocument();
  });

  it("gives a day nobody painted a zero and reads a point with the arrow keys", async () => {
    mockApi.getAdminActivity.mockResolvedValue(ACTIVITY);
    render(<AdminActivityPage />);
    const chart = await screen.findByRole("slider", { name: "Painters per day" });
    // Today (10 March) is still running: the chart ends at 9 March.
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(chart).toHaveAttribute("aria-valuetext", expect.stringMatching(/: 40 painters, 5,000 pixels$/));
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(screen.getByText(/UTC: 0 painters, 0 pixels$/)).toBeInTheDocument();
    expect(chart).toHaveAttribute("aria-valuenow", "1");
    fireEvent.blur(chart);
    expect(screen.getAllByText(/^Peak on /)).toHaveLength(3);
  });

  it("uses the singular for one painter and one pixel", async () => {
    mockApi.getAdminActivity.mockResolvedValue({
      ...ACTIVITY,
      hours: [{ hour: "2026-03-10T11:00:00.000Z", painters: 1, pixels: 1 }],
    });
    render(<AdminActivityPage />);
    expect(await screen.findByText(/^Peak on .*: 1 painter, 1 pixel$/)).toBeInTheDocument();
  });

  it("says so when the server has no hourly data and no samples", async () => {
    mockApi.getAdminActivity.mockResolvedValue({ ...ACTIVITY, hours: [], online: [] });
    render(<AdminActivityPage />);
    expect(await screen.findByText("No hourly data. The paint log is off or empty.")).toBeInTheDocument();
    expect(screen.getByText("No samples yet. The server takes one every 5 minutes.")).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Painters per hour" })).toBeNull();
    // No stored sample: the live count is the peak.
    expect(within(tile("Peak, 30 days")).getByText("17")).toBeInTheDocument();
  });

  it("says so when the chosen range holds nothing", async () => {
    mockApi.getAdminActivity.mockResolvedValue({
      ...ACTIVITY,
      online: [{ hour: "2026-02-20T09:00:00.000Z", players: 1, streams: 1 }],
    });
    render(<AdminActivityPage />);
    const group = await screen.findByRole("group", { name: "Range, Players online" });
    expect(screen.getByText("Nothing in this range.")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: "30 days" }));
    expect(screen.getByRole("slider", { name: "Players online" })).toBeInTheDocument();
    expect(screen.getByText(/: up to 1 online$/)).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  });

  it("holds dashes while loading and offers a retry after a failure", async () => {
    mockApi.getAdminActivity.mockReturnValue(pending());
    const { unmount } = render(<AdminActivityPage />);
    expect(within(tile("Online now")).getByText("-")).toBeInTheDocument();
    unmount();

    mockApi.getAdminActivity.mockRejectedValueOnce(new Error("boom"));
    mockApi.getAdminActivity.mockResolvedValue(ACTIVITY);
    render(<AdminActivityPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the activity.");
    // A failed load is not "empty": no empty text, no chart.
    expect(screen.queryByText("Nobody has painted yet.")).toBeNull();
    expect(screen.queryByText("No samples yet. The server takes one every 5 minutes.")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getAllByText("-").length).toBeGreaterThanOrEqual(6);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(within(tile("Online now")).getByText("17")).toBeInTheDocument();
  });
});

describe("activity ranges", () => {
  it("shows as many complete buckets as the range names", async () => {
    const hours = Array.from({ length: 80 }, (_, i) => ({
      hour: new Date(Date.parse("2026-03-10T12:00:00.000Z") - i * 3_600_000).toISOString(),
      painters: 1,
      pixels: 1,
    })).reverse();
    mockApi.getAdminActivity.mockResolvedValue({ ...ACTIVITY, hours });
    render(<AdminActivityPage />);
    const group = await screen.findByRole("group", { name: "Range, Painters per hour" });
    fireEvent.click(within(group).getByRole("button", { name: "24 hours" }));
    // 24 complete hours: 12:00 is still running and stays out.
    expect(screen.getByRole("slider", { name: "Painters per hour" })).toHaveAttribute("aria-valuemax", "23");
  });
});

describe("activity series helpers", () => {
  it("fills the missing steps with zero", () => {
    const buckets = [
      { t: 0, painters: 1, pixels: 1 },
      { t: 30, painters: 2, pixels: 2 },
    ];
    const times = (end: number) => fillGaps(buckets, 10, end).map((b) => [b.t, b.painters]);
    expect(times(30)).toEqual([[0, 1], [10, 0], [20, 0], [30, 2]]);
    // To the end of the range, also when nobody painted lately; not past it.
    expect(times(50).slice(-2)).toEqual([[40, 0], [50, 0]]);
    expect(times(20)).toEqual([[0, 1], [10, 0], [20, 0]]);
    expect(fillGaps([], 10, 30)).toEqual([]);
    expect(fillGaps(buckets, 10, -10)).toEqual([]);
  });

  it("keeps the last span", () => {
    const items = [{ t: 1 }, { t: 5 }, { t: 9 }];
    expect(lastSpan(items, 4, 9)).toEqual([{ t: 5 }, { t: 9 }]);
    expect(lastSpan(items, null, 9)).toBe(items);
  });

  it("rounds the axis top up to 1, 2 or 5 times a power of ten", () => {
    expect([0, 1, 3, 20, 21, 51, 999, 1000].map(niceMax)).toEqual([2, 2, 5, 20, 50, 100, 1000, 1000]);
  });

  it("finds the nearest point in time", () => {
    const points = [0, 10, 20, 40].map((t) => ({ t, value: 0, label: "" }));
    expect([-5, 4, 5, 6, 29, 31, 99].map((t) => nearestIndex(points, t))).toEqual([0, 0, 0, 1, 2, 3, 3]);
  });
});
