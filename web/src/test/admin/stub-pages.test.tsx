import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import AdminAuditLogsPage from "@/pages/admin/AdminAuditLogsPage";
import AdminBanWavesPage from "@/pages/admin/AdminBanWavesPage";
import AdminModsLeaderboardPage from "@/pages/admin/AdminModsLeaderboardPage";
import AdminModsReportsLeaderboardPage from "@/pages/admin/AdminModsReportsLeaderboardPage";
import { type ApiMock, pending, renderWithRouter, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

const mockApi = api as unknown as ApiMock;

beforeEach(() => {
  resetApiMock(mockApi);
  // The mods pages load one of these on mount; unprimed, it stays in flight.
  mockApi.getAdminClosedTickets.mockReturnValue(pending());
  mockApi.getAdminClosedReports.mockReturnValue(pending());
});

describe("stub admin pages", () => {
  it("AdminAuditLogsPage renders the stub card with its tab title", () => {
    render(<AdminAuditLogsPage />);
    expect(screen.getByText("Audit Logs")).toBeInTheDocument();
    expect(screen.getByText("This section isn't available yet.")).toBeInTheDocument();
    expect(screen.getByText("Check back soon. This area is still being worked on.")).toBeInTheDocument();
  });

  it("AdminBanWavesPage renders the stub card with its tab title", () => {
    render(<AdminBanWavesPage />);
    expect(screen.getByText("Ban Waves")).toBeInTheDocument();
    expect(screen.getByText("This section isn't available yet.")).toBeInTheDocument();
  });

  it("stub pages make no api calls", () => {
    render(
      <MemoryRouter>
        <AdminAuditLogsPage />
        <AdminBanWavesPage />
      </MemoryRouter>,
    );
    expect(mockApi.getAuditLogs).not.toHaveBeenCalled();
    expect(mockApi.getBanWaves).not.toHaveBeenCalled();
  });
});

describe("mods pages", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
  });

  it("AdminModsLeaderboardPage shows the sub-tabs and loads closed tickets", () => {
    renderWithRouter(<AdminModsLeaderboardPage />, "/admin/mods");
    expect(screen.getByRole("link", { name: "Moderator leaderboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).toBeInTheDocument();
    expect(screen.getByText("Closed tickets per moderator in the selected period.")).toBeInTheDocument();
    expect(mockApi.getAdminClosedTickets).toHaveBeenCalledTimes(1);
    expect(mockApi.getAdminClosedReports).not.toHaveBeenCalled();
  });

  it("AdminModsReportsLeaderboardPage shows the sub-tabs and loads closed reports", () => {
    renderWithRouter(<AdminModsReportsLeaderboardPage />, "/admin/mods/reports-leaderboard");
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).toBeInTheDocument();
    expect(screen.getByText("Closed reports per moderator in the selected period.")).toBeInTheDocument();
    expect(mockApi.getAdminClosedReports).toHaveBeenCalledTimes(1);
    expect(mockApi.getAdminClosedTickets).not.toHaveBeenCalled();
  });

  it("the reports page highlights its own sub-tab under a MemoryRouter (Batch 4, F5-18)", () => {
    renderWithRouter(<AdminModsReportsLeaderboardPage />, "/admin/mods/reports-leaderboard");
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).toHaveAttribute("aria-current", "page");
  });

  it("the reports page highlights its own sub-tab when the window location matches", () => {
    window.history.replaceState({}, "", "/admin/mods/reports-leaderboard");
    renderWithRouter(<AdminModsReportsLeaderboardPage />, "/admin/mods/reports-leaderboard");
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
