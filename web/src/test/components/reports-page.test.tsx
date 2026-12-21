/** /reports: the player's own reports with a status each. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import ReportsPage from "@/pages/ReportsPage";
import { ApiError, type MyReport } from "@/api";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";
import { emitLive, resetLiveMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());

const report = (overrides: Partial<MyReport>): MyReport => ({
  id: "t1",
  createdAt: "2026-09-01T10:00:00.000Z",
  reportedUserId: 4,
  reportedName: "griefer",
  reason: "griefing",
  status: "review",
  messages: [],
  canAnswer: false,
  ...overrides,
});

const page = (reports: MyReport[], total = reports.length) => ({ reports, page: 1, pageSize: 20, total });

function open() {
  return render(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetLiveMock();
  signIn(makeUser({ id: 2 }));
});

describe("ReportsPage", () => {
  it("lists each report with the player, the reason, a local time and a status badge", async () => {
    apiMock.getMyReports.mockResolvedValue(
      page([
        report({ id: "a", status: "review" }),
        report({ id: "b", reportedUserId: 8, reportedName: "Bot Farm 1", reason: "bot", status: "action" }),
        report({ id: "c", reportedUserId: 9, reportedName: "Bot Farm 2", reason: "made-up", status: "none" }),
      ]),
    );
    open();
    expect(await screen.findByText("In review")).toBeInTheDocument();
    expect(screen.getByText("Action taken")).toBeInTheDocument();
    expect(screen.getByText("No action")).toBeInTheDocument();
    expect(apiMock.getMyReports).toHaveBeenCalledWith(1);
    expect(screen.getByRole("link", { name: "Bot Farm 1" })).toHaveAttribute("href", "/u/8");
    // An unknown reason reads "Other", never the raw code.
    expect(screen.getByText("Other")).toBeInTheDocument();
    expect(screen.queryByText("made-up")).toBeNull();
    const times = document.querySelectorAll("time");
    expect(times).toHaveLength(3);
    expect(times[0]).toHaveAttribute("datetime", "2026-09-01T10:00:00.000Z");
    expect(times[0]!.textContent).toMatch(/2026/);
  });

  it("shows the empty state", async () => {
    apiMock.getMyReports.mockResolvedValue(page([]));
    open();
    expect(await screen.findByText("No reports yet")).toBeInTheDocument();
  });

  it("a failed load offers a retry", async () => {
    apiMock.getMyReports.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getMyReports.mockResolvedValue(page([report({})]));
    open();
    expect(await screen.findByText("Couldn't load your reports.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("In review")).toBeInTheDocument();
  });

  it("pages through more than twenty and reloads on a notification", async () => {
    apiMock.getMyReports.mockResolvedValue(page([report({})], 45));
    open();
    await screen.findByText("In review");
    await userEvent.click(screen.getByText("2"));
    await waitFor(() => expect(apiMock.getMyReports).toHaveBeenLastCalledWith(2));
    apiMock.getMyReports.mockResolvedValue(page([report({ status: "action" })], 45));
    emitLive("notification");
    expect(await screen.findByText("Action taken")).toBeInTheDocument();
  });
});
