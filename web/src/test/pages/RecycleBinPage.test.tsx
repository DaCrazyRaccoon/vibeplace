import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "@/api";
import type { PixelDeletionBatch, PixelDeletionsResponse } from "@/api/types";
import { withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { tilePixelToLngLat } from "@/game/coords";
import { translate as t } from "@/i18n";
import RecycleBinPage from "@/pages/RecycleBinPage";
import { deferred, pending, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/components/staff/pixel-op-progress", () => ({
  trackPixelOpProgress: vi.fn(),
  withPixelOpProgress: vi.fn(
    async (_label: string, run: (opId: string) => Promise<unknown>, _done: (r: unknown) => string) => {
      try {
        return await run("op-test");
      } catch {
        return null;
      }
    },
  ),
}));

const mockApi = api as unknown as MockApi;
const NOW = new Date("2026-09-04T12:00:00Z");
const PATH = "/moderation/recycle-bin";

function batch(overrides: Partial<PixelDeletionBatch> = {}): PixelDeletionBatch {
  return {
    batchId: "b-1",
    cause: "user-wipe",
    count: 1234,
    deletedBy: 5,
    deletedByName: "modbot",
    deletedAt: "2026-09-01T10:00:00Z",
    expiresAt: "2026-09-30T12:00:00Z",
    owners: [
      { id: 7, name: "griefer", count: 1000 },
      { id: 8, name: null, count: 234 },
    ],
    ownerCount: 4,
    bbox: { minX: 1_024_000, minY: 1_024_000, maxX: 1_024_010, maxY: 1_024_010 },
    ...overrides,
  };
}

function bin(batches: PixelDeletionBatch[], appealDays = 90): PixelDeletionsResponse {
  return { batches, appealDays };
}

function submitFilter(value: string) {
  const input = screen.getByLabelText(t("pixelbin.filter.label"));
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input.closest("form")!);
}

describe("RecycleBinPage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads the bin on mount; unprimed, it stays in flight (strict api fake).
    mockApi.getPixelDeletions.mockReturnValue(pending());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("loading", () => {
    it("fetches the whole bin on mount and shows the loading state with the default 90-day note", () => {
      renderAt(<RecycleBinPage />, PATH);
      expect(mockApi.getPixelDeletions).toHaveBeenCalledWith(undefined);
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: t("pixelbin.title") })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.back") })).toHaveAttribute("href", "/moderation");
      expect(screen.getByText(t("pixelbin.description", { days: 90 }))).toBeInTheDocument();
      expect(screen.getByLabelText(t("pixelbin.filter.label"))).toHaveAttribute("placeholder", t("pixelbin.filter.placeholder"));
      expect(screen.queryByRole("button", { name: t("pixelbin.filter.clear") })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("pixelbin.restoreAll") })).not.toBeInTheDocument();
    });

    it("uses the server's appeal window in the note once loaded", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([], 30));
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(t("pixelbin.description", { days: 30 }))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.empty"))).toBeInTheDocument();
    });

    it("shows the error state and retries with the current filter", async () => {
      mockApi.getPixelDeletions.mockRejectedValueOnce(new Error("down"));
      renderAt(<RecycleBinPage />, PATH);
      const alert = await screen.findByRole("alert");
      mockApi.getPixelDeletions.mockResolvedValueOnce(bin([]));
      await userEvent.click(within(alert).getByRole("button", { name: t("common.retry") }));
      expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(undefined);
      await screen.findByText(t("pixelbin.empty"));
    });
  });

  describe("batch rows", () => {
    it("renders cause, count, owners (+extra), deleter, countdown and a restore button", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(t("pixelbin.batches.title", { count: 1 }))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.cause.user-wipe"))).toBeInTheDocument();
      expect(screen.getByText(t("common.pixelCount", { count: (1234).toLocaleString() }))).toBeInTheDocument();
      expect(screen.getByText(`${t("pixelbin.owners", { names: "griefer, #8" })} +2`)).toBeInTheDocument();
      expect(screen.getByText(new RegExp(t("pixelbin.deletedBy", { name: "modbot" })))).toBeInTheDocument();
      const left = screen.getByText(t("common.daysLeft", { days: 26 }));
      expect(left).toHaveClass("text-text-muted");
      expect(screen.getByRole("button", { name: t("pixelbin.restore") })).toBeEnabled();
      // user-wipe batches get no preview image or map link
      expect(screen.queryByRole("img", { name: t("pixelbin.preview.alt") })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: t("common.openLocation") })).not.toBeInTheDocument();
    });

    it("maps every known cause and passes unknown causes through; bans use the danger badge", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(
        bin([
          batch({ batchId: "a", cause: "area-wipe" }),
          batch({ batchId: "b", cause: "ban", deletedBy: 0, deletedByName: null }),
          batch({ batchId: "c", cause: "erase" }),
          batch({ batchId: "d", cause: "mystery" }),
        ]),
      );
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(t("pixelbin.cause.area-wipe"))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.cause.ban"))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.cause.erase"))).toBeInTheDocument();
      expect(screen.getByText("mystery")).toBeInTheDocument();
      // Anchored: "Ban (automatic)" also contains the word.
      expect(screen.getByText(new RegExp(`^${t("pixelbin.deletedBySystem")} · `))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.batches.title", { count: 4 }))).toBeInTheDocument();
    });

    it("falls back to #id for a deleter without a name and omits owners when the list is empty", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(
        bin([batch({ deletedBy: 5, deletedByName: null, owners: [], ownerCount: undefined })]),
      );
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(new RegExp(t("pixelbin.deletedBy", { name: "#5" })))).toBeInTheDocument();
      expect(screen.queryByText(/pixels by/)).not.toBeInTheDocument();
    });

    it("shows no '+extra' suffix when ownerCount is absent or equals the listed owners", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(
        bin([batch({ batchId: "a", ownerCount: undefined }), batch({ batchId: "b", ownerCount: 2 })]),
      );
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findAllByText(t("pixelbin.owners", { names: "griefer, #8" }))).toHaveLength(2);
      expect(screen.queryByText(/\+\d/)).not.toBeInTheDocument();
    });

    it("turns the countdown red at 5 days or fewer and clamps negative values to 0", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(
        bin([
          batch({ batchId: "a", expiresAt: "2026-09-08T12:00:00Z" }),
          batch({ batchId: "b", expiresAt: "2026-09-01T12:00:00Z" }),
        ]),
      );
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(t("common.daysLeft", { days: 4 }))).toHaveClass("text-danger");
      expect(screen.getByText(t("common.daysLeft", { days: 0 }))).toHaveClass("text-danger");
    });

    it("shows a preview image and an open-location link (bbox centre) for area batches", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch({ cause: "erase", batchId: "b 1/2" })]));
      // The URL comes from the api client (Batch 4, BUG-49), never a hard-coded path.
      mockApi.batchPreviewUrl.mockImplementation((id: string) => `https://api.example.test/moderator/pixels/batch-preview?batchId=${encodeURIComponent(id)}`);
      renderAt(<RecycleBinPage />, PATH);
      const img = await screen.findByRole("img", { name: t("pixelbin.preview.alt") });
      expect(mockApi.batchPreviewUrl).toHaveBeenCalledWith("b 1/2");
      expect(img).toHaveAttribute("src", `https://api.example.test/moderator/pixels/batch-preview?batchId=${encodeURIComponent("b 1/2")}`);
      expect(img).toHaveAttribute("loading", "lazy");
      const centre = tilePixelToLngLat(1024, 1024, 5, 5);
      expect(screen.getByRole("link", { name: t("common.openLocation") })).toHaveAttribute(
        "href",
        `/?lat=${centre.lat}&lng=${centre.lng}&zoom=14`,
      );
      expect(screen.getByRole("link", { name: t("common.openLocation") })).toHaveAttribute("target", "_blank");
    });


    it("hides the preview image after a load error and omits the link without a bbox", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch({ cause: "area-wipe", bbox: null })]));
      renderAt(<RecycleBinPage />, PATH);
      const img = await screen.findByRole("img", { name: t("pixelbin.preview.alt") });
      expect(screen.queryByRole("link", { name: t("common.openLocation") })).not.toBeInTheDocument();
      fireEvent.error(img);
      expect((img as HTMLImageElement).style.display).toBe("none");
    });
  });

  describe("user filter", () => {
    it("refetches for a positive integer id and shows the clear / restore-all buttons", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter("7");
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(7));
      expect(await screen.findByRole("button", { name: t("pixelbin.filter.clear") })).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: t("pixelbin.restoreAll") })).toBeEnabled();
    });

    it("disables restore-all while the filtered bin is empty", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([]));
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.empty"));
      submitFilter("7");
      expect(await screen.findByRole("button", { name: t("pixelbin.restoreAll") })).toBeDisabled();
    });

    it("clearing resets the input and refetches the whole bin", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter("7");
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.filter.clear") }));
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(undefined));
      expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(3);
      expect(screen.getByLabelText(t("pixelbin.filter.label"))).toHaveValue("");
      expect(screen.queryByRole("button", { name: t("pixelbin.filter.clear") })).not.toBeInTheDocument();
    });

    it.each(["abc", "0", "-4", ""])("ignores the invalid id %j (filter stays unset, no refetch)", async (raw) => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter(raw);
      expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: t("pixelbin.filter.clear") })).not.toBeInTheDocument();
    });

    it("T-7 (fixed in Batch 7): ignores mixed input such as '12abc' like any other invalid id", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter("12abc");
      expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: t("pixelbin.filter.clear") })).not.toBeInTheDocument();
    });

    it("B-39: 'Restore all' stays disabled while the new filter loads (the list still shows the old filter)", async () => {
      const userSeven = deferred<PixelDeletionsResponse>();
      mockApi.getPixelDeletions
        .mockResolvedValueOnce(bin([batch()]))
        .mockResolvedValueOnce(bin([batch({ batchId: "seven" })]))
        .mockReturnValueOnce(userSeven.promise);
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter("5");
      expect(await screen.findByRole("button", { name: t("pixelbin.restoreAll") })).toBeEnabled();
      submitFilter("7");
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(7));
      expect(screen.getByRole("button", { name: t("pixelbin.restoreAll") })).toBeDisabled();
      userSeven.resolve(bin([batch({ batchId: "b-7" })]));
      await waitFor(() => expect(screen.getByRole("button", { name: t("pixelbin.restoreAll") })).toBeEnabled());
    });

    it("B-67: says the list shows only the newest batches when the server cap (50) is reached", async () => {
      const full = Array.from({ length: 50 }, (_, i) => batch({ batchId: `b-${i}` }));
      mockApi.getPixelDeletions.mockResolvedValueOnce(bin(full)).mockResolvedValue(bin(full.slice(0, 49)));
      renderAt(<RecycleBinPage />, PATH);
      expect(await screen.findByText(t("common.showingNewest", { count: 50 }))).toBeInTheDocument();
      submitFilter("7");
      await waitFor(() => expect(screen.getByText(t("pixelbin.batches.title", { count: 49 }))).toBeInTheDocument());
      expect(screen.queryByText(t("common.showingNewest", { count: 49 }))).not.toBeInTheDocument();
    });

    it("ignores a stale unfiltered response once the filtered one arrived (Batch 4, BUG-40)", async () => {
      const slowAll = deferred<PixelDeletionsResponse>();
      const fastUser = deferred<PixelDeletionsResponse>();
      mockApi.getPixelDeletions.mockReturnValueOnce(slowAll.promise).mockReturnValueOnce(fastUser.promise);
      renderAt(<RecycleBinPage />, PATH);
      submitFilter("7");
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(7));
      fastUser.resolve(bin([batch({ batchId: "u", cause: "ban" })]));
      expect(await screen.findByText(t("pixelbin.batches.title", { count: 1 }))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.cause.ban"))).toBeInTheDocument();
      slowAll.resolve(bin([batch({ batchId: "a1", cause: "erase" }), batch({ batchId: "a2", cause: "area-wipe" })]));
      await act(async () => {});
      // The stale unfiltered answer is ignored (Batch 4, BUG-40).
      expect(screen.getByText(t("pixelbin.batches.title", { count: 1 }))).toBeInTheDocument();
      expect(screen.getByText(t("pixelbin.cause.ban"))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("pixelbin.filter.clear") })).toBeInTheDocument();
    });

  });

  describe("restore actions", () => {
    it("restores one batch through the progress helper and reloads with the current filter", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      mockApi.restorePixelBatch.mockResolvedValue({ restored: 10, skipped: 2, tiles: 1 });
      renderAt(<RecycleBinPage />, PATH);
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restore") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("pixelbin.restore.confirm.title"));
      expect(dialog).toHaveTextContent(t("pixelbin.restore.confirm.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("pixelbin.restore") }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await waitFor(() => expect(mockApi.restorePixelBatch).toHaveBeenCalledWith("b-1", "op-test"));
      const [label, , done] = vi.mocked(withPixelOpProgress).mock.calls[0];
      expect(label).toBe(t("pixelops.restore.label"));
      expect(done({ restored: 10, skipped: 2, tiles: 1 })).toBe(t("pixelbin.restore.success", { count: 10, skipped: 2 }));
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
      expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(undefined);
      expect(mockApi.restoreUserPixels).not.toHaveBeenCalled();
    });

    it("restores all of a filtered user's pixels and reloads that user's bin", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      mockApi.restoreUserPixels.mockResolvedValue({ restored: 3, skipped: 0, tiles: 1 });
      renderAt(<RecycleBinPage />, PATH);
      await screen.findByText(t("pixelbin.cause.user-wipe"));
      submitFilter("7");
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restoreAll") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("pixelbin.restoreAll.confirm.title"));
      expect(dialog).toHaveTextContent(t("pixelbin.restoreAll.confirm.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("pixelbin.restore") }));
      await waitFor(() => expect(mockApi.restoreUserPixels).toHaveBeenCalledWith(7, "op-test"));
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(3));
      expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(7);
      expect(mockApi.restorePixelBatch).not.toHaveBeenCalled();
    });

    it("B-39: a restore that ends after a filter change reloads the CURRENT filter, not the old one", async () => {
      const restore = deferred<{ restored: number; skipped: number; tiles: number }>();
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      mockApi.restorePixelBatch.mockReturnValue(restore.promise);
      renderAt(<RecycleBinPage />, PATH);
      submitFilter("7");
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(7));
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restore") }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t("pixelbin.restore") }));
      await waitFor(() => expect(mockApi.restorePixelBatch).toHaveBeenCalled());
      submitFilter("9");
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(9));
      const calls = mockApi.getPixelDeletions.mock.calls.length;
      restore.resolve({ restored: 1, skipped: 0, tiles: 1 });
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(calls + 1));
      expect(mockApi.getPixelDeletions).toHaveBeenLastCalledWith(9);
    });

    it("reloads even when the restore fails (the helper swallows errors)", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      mockApi.restorePixelBatch.mockRejectedValue(new Error("boom"));
      renderAt(<RecycleBinPage />, PATH);
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: t("pixelbin.restore") }));
      await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
    });

    it("cancelling the dialog makes no request", async () => {
      mockApi.getPixelDeletions.mockResolvedValue(bin([batch()]));
      renderAt(<RecycleBinPage />, PATH);
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(withPixelOpProgress).not.toHaveBeenCalled();
      expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(1);
    });
  });
});
