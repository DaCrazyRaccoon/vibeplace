import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "@/api";
import type { RestoreRequest } from "@/api/types";
import { translate as t } from "@/i18n";
import RestoreRequestsPage from "@/pages/RestoreRequestsPage";
import { renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;

function request(overrides: Partial<RestoreRequest> = {}): RestoreRequest {
  return {
    id: 4,
    userId: 7,
    userName: "Ann",
    x0: 1_000_010,
    y0: 1_000_020,
    x1: 1_000_019,
    y1: 1_000_029,
    snapshotId: "20261220-0000",
    notes: "Our flag was griefed",
    status: "open",
    resolvedBy: null,
    resolvedByName: null,
    resolvedAt: null,
    restored: null,
    createdAt: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

describe("RestoreRequestsPage", () => {
  beforeEach(() => {
    resetMockApi(mockApi);
    mockApi.restoreRequestImageUrl.mockReturnValue("/img.png");
  });

  it("checks what a restore changes, then restores with that count", async () => {
    mockApi.getRestoreRequests.mockResolvedValue({ requests: [request()] });
    mockApi.previewRestoreRequest.mockResolvedValue({ total: 100, wrong: 30, missing: 2, toRestore: 32, kept: 0, cap: 250_000, overCap: false });
    mockApi.runRestoreRequest.mockResolvedValue({ restored: 32, replaced: 30, kept: 0, batchId: "b" });
    renderAt(<RestoreRequestsPage />, "/moderation/restore-requests");

    const card = await screen.findByTestId("restore-request");
    expect(within(card).getByText("Our flag was griefed")).toBeInTheDocument();
    expect(within(card).getByText(/10 × 10 area/)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: t("restoreRequests.restore") }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(t("restoreRequests.confirm.body", { count: 32 }))).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: t("restoreRequests.restore") }));
    await waitFor(() => expect(mockApi.runRestoreRequest).toHaveBeenCalledWith(4, 32));
  });

  it("leaves a request as it is after a confirmation", async () => {
    mockApi.getRestoreRequests.mockResolvedValue({ requests: [request()] });
    mockApi.dismissRestoreRequest.mockResolvedValue({ success: true });
    renderAt(<RestoreRequestsPage />, "/moderation/restore-requests");
    const card = await screen.findByTestId("restore-request");
    await userEvent.click(within(card).getByRole("button", { name: t("restoreRequests.dismiss") }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: t("restoreRequests.dismiss") }));
    await waitFor(() => expect(mockApi.dismissRestoreRequest).toHaveBeenCalledWith(4));
  });

  it("shows who handled a closed request", async () => {
    mockApi.getRestoreRequests.mockResolvedValue({ requests: [request({ status: "restored", resolvedByName: "Mod", restored: 32 })] });
    renderAt(<RestoreRequestsPage />, "/moderation/restore-requests");
    expect(await screen.findByText(t("restoreRequests.restoredBy", { name: "Mod", count: 32 }))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("restoreRequests.restore") })).toBeNull();
  });
});
