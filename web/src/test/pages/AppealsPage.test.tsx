import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type Appeal } from "@/api/types";
import { translate as t } from "@/i18n";
import AppealsPage from "@/pages/AppealsPage";
import {
  deferred,
  emitLive,
  liveHandlerCount,
  onLiveMock,
  renderAt,
  resetLive,
  pending,
  resetMockApi,
  type MockApi,
} from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("@/lib/live", async () => {
  const { onLiveMock } = await import("./helpers");
  return { onLive: onLiveMock };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;

function appeal(overrides: Partial<Appeal> = {}): Appeal {
  return {
    id: "ap-1",
    userId: 7,
    userName: "griefer",
    suspension: "ban",
    suspensionReason: "griefing",
    message: "Let me back in.",
    status: "pending",
    createdAt: "2026-09-01T10:00:00Z",
    ticket: {
      id: "tk-1",
      reason: "griefing",
      resolution: "ban",
      moderatorName: "modbot",
      resolvedAt: "2026-08-30T10:00:00Z",
      latitude: 50.5,
      longitude: 4.25,
      zoom: 15,
    },
    ...overrides,
  };
}

describe("AppealsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads the queue on mount; unprimed, it stays in flight (strict api fake).
    mockApi.getAppeals.mockReturnValue(pending());
    resetLive();
  });

  describe("loading", () => {
    it("loads the pending queue on mount and shows the loading state", () => {
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(mockApi.getAppeals).toHaveBeenCalledWith("pending");
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.back") })).toHaveAttribute("href", "/moderation");
      expect(screen.getByRole("heading", { name: t("appeals.title") })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: t("tickets.filter.status") })).toHaveTextContent(
        t("appeals.filter.pending"),
      );
    });

    it("shows the error state with a retry that reloads", async () => {
      mockApi.getAppeals.mockRejectedValueOnce(new Error("down"));
      renderAt(<AppealsPage />, "/moderation/appeals");
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(t("common.error.title"));
      mockApi.getAppeals.mockResolvedValueOnce([]);
      await userEvent.click(within(alert).getByRole("button", { name: t("common.retry") }));
      expect(mockApi.getAppeals).toHaveBeenCalledTimes(2);
      expect(await screen.findByText(t("appeals.empty"))).toBeInTheDocument();
    });

    it("shows the empty state for an empty queue", async () => {
      mockApi.getAppeals.mockResolvedValue([]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(await screen.findByText(t("appeals.empty"))).toBeInTheDocument();
    });
  });

  describe("rows", () => {
    it("renders a pending ban appeal with reason, player, message, ticket and actions", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(await screen.findByText(t("appeals.suspension.ban"))).toBeInTheDocument();
      expect(screen.getByText(BAN_REASON_MESSAGES.griefing, { selector: "span.text-xs" })).toBeInTheDocument();
      expect(screen.getByText("griefer")).toBeInTheDocument();
      expect(screen.getByText("#7")).toBeInTheDocument();
      expect(screen.getByText("Let me back in.")).toHaveClass("whitespace-pre-line");
      expect(screen.getByText(t("appeals.ticket.title"))).toBeInTheDocument();
      expect(screen.getByText(t("appeals.ticket.by", { resolution: "ban", name: "modbot" }))).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.openLocation") })).toHaveAttribute(
        "href",
        "/?lat=50.5&lng=4.25&zoom=15",
      );
      expect(screen.getByLabelText(t("appeals.note.label"))).toHaveAttribute("maxlength", "1000");
      expect(screen.getByRole("button", { name: t("appeals.reject") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("appeals.approve") })).toBeEnabled();
    });

    it("renders a timeout appeal with a warning badge and a raw reason when unmapped", async () => {
      mockApi.getAppeals.mockResolvedValue([
        appeal({ suspension: "timeout", suspensionReason: "custom-reason" as Appeal["suspensionReason"] }),
      ]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(await screen.findByText(t("appeals.suspension.timeout"))).toBeInTheDocument();
      expect(screen.getByText("custom-reason", { selector: "span.text-xs" })).toBeInTheDocument();
    });

    it("omits the reason span when suspensionReason is null", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal({ suspensionReason: null })]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      await screen.findByText("griefer");
      expect(screen.queryByText(BAN_REASON_MESSAGES.griefing, { selector: "span.text-xs" })).not.toBeInTheDocument();
    });

    it("shows the 'no ticket' note and a dash for a missing moderator name", async () => {
      mockApi.getAppeals.mockResolvedValue([
        appeal({ id: "a", ticket: null }),
        appeal({ id: "b", ticket: { ...appeal().ticket!, moderatorName: null, reason: "odd" } }),
      ]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(await screen.findByText(t("appeals.ticket.none"))).toBeInTheDocument();
      expect(screen.getByText(t("appeals.ticket.by", { resolution: "ban", name: "-" }))).toBeInTheDocument();
      expect(screen.getByText("odd")).toBeInTheDocument();
    });

    it("renders a resolved appeal with the localised status once, the reviewer and note instead of actions (B-71)", async () => {
      mockApi.getAppeals.mockResolvedValue([
        appeal({ status: "approved", reviewedByName: "modbot", reviewNote: "ok then" }),
      ]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      const badge = await screen.findByText(t("appeal.status.approved"));
      expect(badge).toBeInTheDocument();
      const line = badge.closest("p")!;
      expect(line).toHaveTextContent(`${t("appeal.status.approved")} ${t("appeals.reviewed", { name: "modbot" })} · ok then`);
      // The raw decision value is not repeated (audit B-71: "approved … approved by modbot").
      expect(line.textContent).not.toMatch(/approved/);
      expect(screen.getByText(/· ok then/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("appeals.approve") })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(t("appeals.note.label"))).not.toBeInTheDocument();
    });

    it("renders a rejected appeal without reviewer or note", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal({ status: "rejected" })]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      const badge = await screen.findByText(t("appeal.status.rejected"));
      expect(badge.closest("p")?.textContent?.trim()).toBe(t("appeal.status.rejected"));
    });

    it("B-67: says the list is capped when the server's 100-appeal limit is reached", async () => {
      const many = Array.from({ length: 100 }, (_, i) => appeal({ id: `ap-${i}`, status: "rejected" }));
      mockApi.getAppeals.mockResolvedValue(many);
      renderAt(<AppealsPage />, "/moderation/appeals");
      expect(await screen.findByText(t("appeals.capped.pending", { count: 100 }))).toBeInTheDocument();
    });

    it("B-67: shows no cap note below the limit", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      await screen.findByText("griefer");
      expect(screen.queryByText(t("appeals.capped.pending", { count: 1 }))).not.toBeInTheDocument();
    });
  });

  describe("resolution", () => {
    async function openDialog(action: "approve" | "reject") {
      renderAt(<AppealsPage />, "/moderation/appeals");
      const button = await screen.findByRole("button", {
        name: t(action === "approve" ? "appeals.approve" : "appeals.reject"),
      });
      await userEvent.click(button);
      return screen.findByRole("alertdialog");
    }

    it("approves with an undefined note when the note field is blank", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      mockApi.resolveAppeal.mockResolvedValue(appeal({ status: "approved" }));
      const dialog = await openDialog("approve");
      expect(dialog).toHaveTextContent(t("appeals.approve.confirm.title", { name: "griefer" }));
      expect(dialog).toHaveTextContent(t("appeals.approve.confirm.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.approve") }));
      await waitFor(() => expect(mockApi.resolveAppeal).toHaveBeenCalledWith("ap-1", "approved", undefined));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("appeals.resolved")));
      await waitFor(() => expect(mockApi.getAppeals).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });

    it("sends the trimmed note and treats a whitespace-only note as undefined", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      mockApi.resolveAppeal.mockResolvedValue(appeal({ status: "rejected" }));
      renderAt(<AppealsPage />, "/moderation/appeals");
      const note = await screen.findByLabelText(t("appeals.note.label"));
      fireEvent.change(note, { target: { value: "   " } });
      await userEvent.click(screen.getByRole("button", { name: t("appeals.reject") }));
      let dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.reject") }));
      await waitFor(() => expect(mockApi.resolveAppeal).toHaveBeenCalledWith("ap-1", "rejected", undefined));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

      mockApi.getAppeals.mockResolvedValue([appeal()]);
      const note2 = await screen.findByLabelText(t("appeals.note.label"));
      fireEvent.change(note2, { target: { value: "  be nicer  " } });
      await userEvent.click(screen.getByRole("button", { name: t("appeals.reject") }));
      dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("appeals.reject.confirm.title", { name: "griefer" }));
      expect(dialog).toHaveTextContent(t("appeals.reject.confirm.body"));
      // B-50: a rejection is final for the suspension — no "90-day cooldown" promise.
      expect(dialog).toHaveTextContent("This decision is final for this suspension.");
      expect(dialog).not.toHaveTextContent(/90-day|cooldown/);
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.reject") }));
      await waitFor(() => expect(mockApi.resolveAppeal).toHaveBeenLastCalledWith("ap-1", "rejected", "be nicer"));
    });

    it("keeps review notes per appeal: resolving the other appeal sends no note", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal({ id: "ap-1", userName: "one" }), appeal({ id: "ap-2", userName: "two" })]);
      mockApi.resolveAppeal.mockResolvedValue(appeal({ id: "ap-2", status: "approved" }));
      renderAt(<AppealsPage />, "/moderation/appeals");
      const notes = await screen.findAllByLabelText(t("appeals.note.label"));
      expect(notes).toHaveLength(2);
      fireEvent.change(notes[0], { target: { value: "first note" } });
      expect(notes[0]).toHaveValue("first note");
      expect(notes[1]).toHaveValue("");
      await userEvent.click(screen.getAllByRole("button", { name: t("appeals.approve") })[1]);
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("appeals.approve.confirm.title", { name: "two" }));
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.approve") }));
      await waitFor(() => expect(mockApi.resolveAppeal).toHaveBeenCalledWith("ap-2", "approved", undefined));
    });

    it("toasts the ApiError message and keeps the dialog open on failure", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      mockApi.resolveAppeal.mockRejectedValue(new ApiError(409, "Already resolved"));
      const dialog = await openDialog("approve");
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.approve") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Already resolved"));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(mockApi.getAppeals).toHaveBeenCalledTimes(1);
    });

    it("toasts the generic error title for a non-ApiError failure", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      mockApi.resolveAppeal.mockRejectedValue(new Error("boom"));
      const dialog = await openDialog("reject");
      await userEvent.click(within(dialog).getByRole("button", { name: t("appeals.reject") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
    });

    it("cancelling the dialog makes no request", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      const dialog = await openDialog("approve");
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(mockApi.resolveAppeal).not.toHaveBeenCalled();
    });
  });

  describe("filter and live refresh", () => {
    it("reloads with the chosen status when the filter changes", async () => {
      mockApi.getAppeals.mockResolvedValue([]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      await screen.findByText(t("appeals.empty"));
      const trigger = screen.getByRole("combobox", { name: t("tickets.filter.status") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const option = await screen.findByRole("option", { name: t("appeals.filter.rejected") });
      fireEvent.click(option);
      await waitFor(() => expect(mockApi.getAppeals).toHaveBeenLastCalledWith("rejected"));
      expect(mockApi.getAppeals).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(trigger).toHaveTextContent(t("appeals.filter.rejected")));
    });

    it("re-subscribes to 'appeal' with the current loader and reloads on a signal", async () => {
      mockApi.getAppeals.mockResolvedValue([appeal()]);
      renderAt(<AppealsPage />, "/moderation/appeals");
      await screen.findByText("griefer");
      expect(onLiveMock).toHaveBeenCalledWith("appeal", expect.any(Function));
      expect(liveHandlerCount("appeal")).toBe(1);
      vi.useFakeTimers();
      try {
        // A burst of signals refetches once (audit R-69).
        act(() => {
          emitLive("appeal");
          emitLive("appeal");
        });
        expect(mockApi.getAppeals).toHaveBeenCalledTimes(1);
        act(() => {
          vi.advanceTimersByTime(250);
        });
        expect(mockApi.getAppeals).toHaveBeenCalledTimes(2);
        // The list stays on screen while the refetch is in flight (Batch 4, BUG-40).
        expect(screen.queryByText(t("common.loading"))).not.toBeInTheDocument();
        expect(screen.getByText("griefer")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores a stale response for the previous filter (Batch 4, BUG-40)", async () => {
      const slowPending = deferred<Appeal[]>();
      const fastRejected = deferred<Appeal[]>();
      mockApi.getAppeals.mockReturnValueOnce(slowPending.promise).mockReturnValueOnce(fastRejected.promise);
      renderAt(<AppealsPage />, "/moderation/appeals");
      const trigger = screen.getByRole("combobox", { name: t("tickets.filter.status") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: t("appeals.filter.rejected") }));
      await waitFor(() => expect(mockApi.getAppeals).toHaveBeenLastCalledWith("rejected"));
      fastRejected.resolve([appeal({ id: "r", status: "rejected", userName: "fresh-user" })]);
      expect(await screen.findByText("fresh-user")).toBeInTheDocument();
      slowPending.resolve([appeal({ id: "p", status: "pending", userName: "stale-user" })]);
      await act(async () => {});
      // The stale answer for the previous filter is ignored (Batch 4, BUG-40).
      expect(screen.getByText("fresh-user")).toBeInTheDocument();
      expect(screen.queryByText("stale-user")).not.toBeInTheDocument();
      expect(trigger).toHaveTextContent(t("appeals.filter.rejected"));
    });


    it("unsubscribes on unmount", async () => {
      mockApi.getAppeals.mockResolvedValue([]);
      const view = renderAt(<AppealsPage />, "/moderation/appeals");
      await screen.findByText(t("appeals.empty"));
      view.unmount();
      expect(liveHandlerCount("appeal")).toBe(0);
    });
  });
});
