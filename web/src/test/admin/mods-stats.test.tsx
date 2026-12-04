import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { ModeratorStats } from "@/api/types";
import { ModsStatsPanel } from "@/pages/admin/mods-stats";
import { type ApiMock, deferred, pending, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

const mockApi = api as unknown as ApiMock;

// Noon UTC keeps the local-vs-UTC date identical for every offset up to ±11h.
const NOW = new Date("2026-09-04T12:00:00.000Z");

const STATS: ModeratorStats = {
  items: [
    { user: { id: 3, name: "Mia", role: "moderator" }, total: 5, ban: 1, ignored: 2, timeout: 2, suspensionRate: 0.6 },
    { user: { id: 4, name: "Noah", role: "admin" }, total: 12, ban: 4, ignored: 5, timeout: 3, suspensionRate: 0.256 },
    { user: { id: 5, name: "Ava", role: "moderator" }, total: 8, ban: 0, ignored: 8, timeout: 0, suspensionRate: 0 },
  ],
};

beforeEach(() => {
  resetApiMock(mockApi);
  // The panel loads one of these on mount; unprimed, it stays in flight.
  mockApi.getAdminClosedTickets.mockReturnValue(pending());
  mockApi.getAdminClosedReports.mockReturnValue(pending());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ModsStatsPanel date range", () => {
  it("defaults to the last 30 days ending on today's UTC date and loads tickets on mount", () => {
    render(<ModsStatsPanel mode="tickets" />);
    expect(screen.getByLabelText("From")).toHaveValue("2026-08-05");
    expect(screen.getByLabelText("To")).toHaveValue("2026-09-04");
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(1);
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledWith({ start: "2026-08-05", end: "2026-09-04" });
    expect(mockApi.getAdminClosedReports).not.toHaveBeenCalled();
  });

  it("sends the bare end date; the server includes the whole end day since Batch 4 (BUG-43)", () => {
    render(<ModsStatsPanel mode="tickets" />);
    const [range] = mockApi.getAdminClosedTickets.mock.calls[0]!;
    expect(range).toEqual({ start: "2026-08-05", end: "2026-09-04" });
  });


  it("derives the defaults from the UTC calendar day (toISOString) after a local setDate", () => {
    vi.setSystemTime(new Date("2026-03-02T12:00:00.000Z"));
    render(<ModsStatsPanel mode="tickets" />);
    expect(screen.getByLabelText("From")).toHaveValue("2026-01-31");
    expect(screen.getByLabelText("To")).toHaveValue("2026-03-02");
  });

  it("loads reports for the reports mode", () => {
    render(<ModsStatsPanel mode="reports" />);
    expect(mockApi.getAdminClosedReports).toHaveBeenCalledWith({ start: "2026-08-05", end: "2026-09-04" });
    expect(mockApi.getAdminClosedTickets).not.toHaveBeenCalled();
    expect(screen.getByText("Closed reports per moderator in the selected period.")).toBeInTheDocument();
  });

  it("shows the tickets hint", () => {
    render(<ModsStatsPanel mode="tickets" />);
    expect(screen.getByText("Closed tickets per moderator in the selected period.")).toBeInTheDocument();
  });

  it("does not reload when the dates change until Apply is pressed", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-06-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-06-30" } });
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(2);
    expect(mockApi.getAdminClosedTickets).toHaveBeenLastCalledWith({ start: "2026-06-01", end: "2026-06-30" });
    expect(await screen.findByText("Mia")).toBeInTheDocument();
  });

  it("sends an inverted range untouched — there is no client-side validation", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-09-10" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-09-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(mockApi.getAdminClosedTickets).toHaveBeenLastCalledWith({ start: "2026-09-10", end: "2026-09-01" });
    expect(await screen.findByText("Mia")).toBeInTheDocument();
  });

  it("submits the form on Enter in a date field", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    fireEvent.submit(screen.getByLabelText("From").closest("form")!);
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Mia")).toBeInTheDocument();
  });

  it("reloads when the mode prop changes", () => {
    const { rerender } = render(<ModsStatsPanel mode="tickets" />);
    rerender(<ModsStatsPanel mode="reports" />);
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(1);
    expect(mockApi.getAdminClosedReports).toHaveBeenCalledTimes(1);
  });
});

describe("ModsStatsPanel states", () => {
  it("shows the loading state and disables Apply while a request runs", async () => {
    const pending = deferred<ModeratorStats>();
    mockApi.getAdminClosedTickets.mockReturnValue(pending.promise);
    render(<ModsStatsPanel mode="tickets" />);
    expect(screen.getByText("Loading…")).toHaveTextContent("Loading…");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    pending.resolve(STATS);
    await screen.findByText("Mia");
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });

  it("shows the empty state for no items", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue({ items: [] });
    render(<ModsStatsPanel mode="tickets" />);
    expect(await screen.findByText("No moderator activity in this period.")).toBeInTheDocument();
  });

  it("treats a non-stats response (no items key) as empty", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue({ tickets: [], status: 200 });
    render(<ModsStatsPanel mode="tickets" />);
    expect(await screen.findByText("No moderator activity in this period.")).toBeInTheDocument();
  });

  it("shows the error state and retries", async () => {
    mockApi.getAdminClosedTickets.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Mia")).toBeInTheDocument();
  });

  it("re-shows the spinner on a subsequent Apply while keeping the form", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValueOnce(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    mockApi.getAdminClosedTickets.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.getByText("Loading…")).toBeInTheDocument());
    expect(screen.queryByText("Mia")).toBeNull();
    expect(screen.getByLabelText("From")).toHaveValue("2026-08-05");
  });
});

describe("ModsStatsPanel table", () => {
  it("sorts moderators by closed total descending and rounds the suspension rate", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual([
      "Noah #4",
      "Ava #5",
      "Mia #3",
    ]);
    expect(rows[0]!.textContent).toContain("12");
    expect(within(rows[0]!).getByText("26%")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("60%")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("0%")).toBeInTheDocument();
  });

  it("renders the six column headers", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Moderator", "Closed", "Bans", "Timeouts", "Ignored", "Suspension rate"]);
  });

  it("renders each moderator's counts in column order", async () => {
    mockApi.getAdminClosedTickets.mockResolvedValue(STATS);
    render(<ModsStatsPanel mode="tickets" />);
    await screen.findByText("Mia");
    const mia = screen.getByRole("row", { name: /Mia/ });
    const cells = within(mia).getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells).toEqual(["Mia #3", "5", "1", "2", "2", "60%"]);
  });
});
