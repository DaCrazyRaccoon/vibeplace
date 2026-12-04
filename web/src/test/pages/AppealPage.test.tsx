import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type Appeal, type MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import AppealPage from "@/pages/AppealPage";
import {
  emitLive,
  liveHandlerCount,
  makeUser,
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

const NOW = new Date("2026-09-04T12:00:00Z");

function withUser(overrides: Partial<MeProfile> = {}) {
  useAuthStore.setState({ user: makeUser(overrides), status: "authenticated" });
}

function appeal(overrides: Partial<Appeal> = {}): Appeal {
  return {
    id: "ap-1",
    userId: 42,
    userName: "raccoon",
    suspension: "ban",
    suspensionReason: "griefing",
    message: "I did not do it, honestly.",
    status: "pending",
    createdAt: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

function banned() {
  withUser({ banned: true, suspensionReason: "griefing" });
  mockApi.getMyAppealEligibility.mockResolvedValue({ canAppeal: true });
  mockApi.getMyAppeals.mockResolvedValue([]);
}

describe("AppealPage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads these on mount; unprimed, they stay in flight (strict api fake).
    mockApi.getMyAppealEligibility.mockReturnValue(pending());
    mockApi.getMyAppeals.mockReturnValue(pending());
    resetLive();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("gates", () => {
    it("shows the loading state until the session resolves and loads nothing", () => {
      useAuthStore.setState({ status: "loading" });
      renderAt(<AppealPage />, "/appeal");
      expect(screen.getByText(t("appeal.title"))).toBeInTheDocument();
      expect(screen.queryByRole("heading")).not.toBeInTheDocument();
      expect(mockApi.getMyAppealEligibility).not.toHaveBeenCalled();
      expect(mockApi.getMyAppeals).not.toHaveBeenCalled();
    });

    it("asks a signed-out visitor to sign in", () => {
      useAuthStore.setState({ user: null, status: "unauthenticated" });
      renderAt(<AppealPage />, "/appeal");
      expect(screen.getByRole("heading", { name: t("appeal.title") })).toBeInTheDocument();
      expect(screen.getByText(t("appeal.signedOut"))).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.signIn") })).toHaveAttribute("href", "/login");
      expect(mockApi.getMyAppealEligibility).not.toHaveBeenCalled();
    });

    it("shows good standing (and fetches nothing) for an unsuspended player", () => {
      withUser();
      renderAt(<AppealPage />, "/appeal");
      expect(screen.getByRole("heading", { name: t("appeal.goodStanding.title") })).toBeInTheDocument();
      expect(screen.getByText(t("appeal.goodStanding.body"))).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.backToMap") })).toHaveAttribute("href", "/");
      expect(mockApi.getMyAppealEligibility).not.toHaveBeenCalled();
      expect(mockApi.getMyAppeals).not.toHaveBeenCalled();
    });

    it("treats an expired timeout as good standing", () => {
      withUser({ timeoutUntil: "2026-09-03T12:00:00Z" });
      renderAt(<AppealPage />, "/appeal");
      expect(screen.getByRole("heading", { name: t("appeal.goodStanding.title") })).toBeInTheDocument();
    });

    it("still subscribes to the live bus even when not suspended", () => {
      withUser();
      renderAt(<AppealPage />, "/appeal");
      expect(onLiveMock).toHaveBeenCalledWith("notification", expect.any(Function));
      expect(onLiveMock).toHaveBeenCalledWith("suspension", expect.any(Function));
    });
  });

  describe("suspended header", () => {
    it("loads eligibility and history for a banned player and shows the mapped reason", async () => {
      banned();
      renderAt(<AppealPage />, "/appeal");
      expect(mockApi.getMyAppealEligibility).toHaveBeenCalledTimes(1);
      expect(mockApi.getMyAppeals).toHaveBeenCalledTimes(1);
      expect(screen.getByText(t("appeal.suspended.ban"))).toBeInTheDocument();
      expect(
        screen.getByText(t("appeal.suspended.reason", { reason: BAN_REASON_MESSAGES.griefing })),
      ).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: t("appeal.form.submit") })).toBeInTheDocument();
    });

    it("maps a null suspension reason to 'Other'", () => {
      withUser({ banned: true, suspensionReason: null });
      renderAt(<AppealPage />, "/appeal");
      expect(
        screen.getByText(t("appeal.suspended.reason", { reason: BAN_REASON_MESSAGES.other })),
      ).toBeInTheDocument();
    });

    it("maps an unknown suspension reason to 'Other'", () => {
      withUser({ banned: true, suspensionReason: "weird" as MeProfile["suspensionReason"] });
      renderAt(<AppealPage />, "/appeal");
      expect(
        screen.getByText(t("appeal.suspended.reason", { reason: BAN_REASON_MESSAGES.other })),
      ).toBeInTheDocument();
    });

    it("maps a known non-default suspension reason through BAN_REASON_MESSAGES", () => {
      withUser({ banned: true, suspensionReason: "bot" });
      renderAt(<AppealPage />, "/appeal");
      expect(
        screen.getByText(t("appeal.suspended.reason", { reason: BAN_REASON_MESSAGES.bot })),
      ).toBeInTheDocument();
    });

    it("shows the timeout wording with the end date for an active timeout", () => {
      const until = "2026-09-06T12:00:00Z";
      withUser({ timeoutUntil: until, suspensionReason: "bot" });
      renderAt(<AppealPage />, "/appeal");
      expect(
        screen.getByText(t("appeal.suspended.timeout", { until: new Date(until).toLocaleString() })),
      ).toBeInTheDocument();
      expect(mockApi.getMyAppealEligibility).toHaveBeenCalledTimes(1);
    });
  });

  describe("form", () => {
    it("keeps submit disabled below 10 trimmed characters and shows the trimmed counter", async () => {
      banned();
      renderAt(<AppealPage />, "/appeal");
      const textarea = await screen.findByLabelText(t("appeal.form.label"));
      expect(textarea).toHaveAttribute("maxlength", "2000");
      expect(textarea).toHaveAttribute("placeholder", t("appeal.form.placeholder"));
      const submit = screen.getByRole("button", { name: t("appeal.form.submit") });
      expect(submit).toBeDisabled();
      expect(screen.getByText("0/2000")).toBeInTheDocument();
      fireEvent.change(textarea, { target: { value: "   123456789   " } });
      expect(screen.getByText("9/2000")).toBeInTheDocument();
      expect(submit).toBeDisabled();
      fireEvent.change(textarea, { target: { value: "  1234567890  " } });
      expect(screen.getByText("10/2000")).toBeInTheDocument();
      expect(submit).toBeEnabled();
    });

    it("submits the trimmed message, toasts, clears the field and reloads", async () => {
      banned();
      mockApi.submitAppeal.mockResolvedValue(appeal());
      renderAt(<AppealPage />, "/appeal");
      const textarea = await screen.findByLabelText(t("appeal.form.label"));
      fireEvent.change(textarea, { target: { value: "  Please lift my ban, it was a mistake.  " } });
      await userEvent.click(screen.getByRole("button", { name: t("appeal.form.submit") }));
      await waitFor(() =>
        expect(mockApi.submitAppeal).toHaveBeenCalledWith("Please lift my ban, it was a mistake."),
      );
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("appeal.form.submitted")));
      expect(textarea).toHaveValue("");
      await waitFor(() => expect(mockApi.getMyAppeals).toHaveBeenCalledTimes(2));
      expect(mockApi.getMyAppealEligibility).toHaveBeenCalledTimes(2);
    });

    it("toasts the ApiError message when submission fails", async () => {
      banned();
      mockApi.submitAppeal.mockRejectedValue(new ApiError(429, "Cooldown active"));
      renderAt(<AppealPage />, "/appeal");
      const textarea = await screen.findByLabelText(t("appeal.form.label"));
      fireEvent.change(textarea, { target: { value: "Please lift my ban." } });
      await userEvent.click(screen.getByRole("button", { name: t("appeal.form.submit") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Cooldown active"));
      expect(textarea).toHaveValue("Please lift my ban.");
      expect(mockApi.getMyAppeals).toHaveBeenCalledTimes(1);
    });

    it("toasts the generic error title for a non-ApiError failure", async () => {
      banned();
      mockApi.submitAppeal.mockRejectedValue(new Error("boom"));
      renderAt(<AppealPage />, "/appeal");
      const textarea = await screen.findByLabelText(t("appeal.form.label"));
      fireEvent.change(textarea, { target: { value: "Please lift my ban." } });
      await userEvent.click(screen.getByRole("button", { name: t("appeal.form.submit") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
    });

    it("shows the form when the eligibility request fails (eligibility becomes null)", async () => {
      withUser({ banned: true });
      mockApi.getMyAppealEligibility.mockRejectedValue(new Error("down"));
      mockApi.getMyAppeals.mockResolvedValue([]);
      renderAt(<AppealPage />, "/appeal");
      expect(await screen.findByRole("button", { name: t("appeal.form.submit") })).toBeInTheDocument();
    });

    it("shows the server's reason instead of the form when not eligible", async () => {
      withUser({ banned: true });
      mockApi.getMyAppealEligibility.mockResolvedValue({ canAppeal: false, reason: "Rejected 3 days ago." });
      mockApi.getMyAppeals.mockResolvedValue([]);
      renderAt(<AppealPage />, "/appeal");
      expect(await screen.findByText("Rejected 3 days ago.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("appeal.form.submit") })).not.toBeInTheDocument();
    });

    it("falls back to the not-eligible copy when the server gives no reason", async () => {
      withUser({ banned: true });
      mockApi.getMyAppealEligibility.mockResolvedValue({ canAppeal: false });
      mockApi.getMyAppeals.mockResolvedValue([]);
      renderAt(<AppealPage />, "/appeal");
      expect(await screen.findByText(t("appeal.notEligible.body"))).toBeInTheDocument();
    });

    it("B-72: shows a loading state, not the form, until eligibility and history have answered", async () => {
      withUser({ banned: true });
      let answer!: (value: { canAppeal: boolean; reason?: string }) => void;
      mockApi.getMyAppealEligibility.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      mockApi.getMyAppeals.mockResolvedValue([]);
      renderAt(<AppealPage />, "/appeal");
      await waitFor(() => expect(mockApi.getMyAppeals).toHaveBeenCalled());
      expect(screen.queryByRole("button", { name: t("appeal.form.submit") })).not.toBeInTheDocument();
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
      answer({ canAppeal: false, reason: "One appeal per suspension." });
      // The form never appears before the "not eligible" answer.
      expect(await screen.findByText("One appeal per suspension.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("appeal.form.submit") })).not.toBeInTheDocument();
    });

    it("B-72: a timeout that ends while the page is open turns the page into good standing", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(NOW);
      withUser({ timeoutUntil: new Date(NOW.getTime() + 60_000).toISOString(), suspensionReason: "bot" });
      mockApi.getMyAppealEligibility.mockResolvedValue({ canAppeal: true });
      mockApi.getMyAppeals.mockResolvedValue([]);
      renderAt(<AppealPage />, "/appeal");
      // setTimeout is faked, so the Testing Library find/waitFor helpers
      // cannot poll: flush the two resolved requests inside act instead.
      await act(async () => {});
      expect(screen.getByRole("button", { name: t("appeal.form.submit") })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });
      expect(screen.queryByRole("button", { name: t("appeal.form.submit") })).not.toBeInTheDocument();
      expect(screen.getByText(t("appeal.goodStanding.title"))).toBeInTheDocument();
    });

    it("shows the pending card instead of the form while an appeal is pending (even if eligible)", async () => {
      banned();
      mockApi.getMyAppeals.mockResolvedValue([appeal({ status: "pending" })]);
      renderAt(<AppealPage />, "/appeal");
      expect(await screen.findByText(t("appeal.pending.body"))).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("appeal.form.submit") })).not.toBeInTheDocument();
    });
  });

  describe("history", () => {
    it("lists appeals with status badges, message and moderator note", async () => {
      banned();
      mockApi.getMyAppeals.mockResolvedValue([
        appeal({ id: "a1", status: "approved", message: "first", reviewNote: "welcome back" }),
        appeal({ id: "a2", status: "rejected", message: "second" }),
        appeal({ id: "a3", status: "pending", message: "third" }),
      ]);
      renderAt(<AppealPage />, "/appeal");
      expect(await screen.findByRole("heading", { name: t("appeal.history.title") })).toBeInTheDocument();
      expect(screen.getByText(t("appeal.status.approved"))).toBeInTheDocument();
      expect(screen.getByText(t("appeal.status.rejected"))).toBeInTheDocument();
      expect(screen.getByText(t("appeal.status.pending"))).toBeInTheDocument();
      expect(screen.getByText("first")).toHaveClass("whitespace-pre-line");
      expect(screen.getByText(t("appeal.history.note", { note: "welcome back" }))).toBeInTheDocument();
      expect(screen.queryByText(/Moderator note: $/)).not.toBeInTheDocument();
    });

    it("hides the history section when there are no appeals or the request failed", async () => {
      withUser({ banned: true });
      mockApi.getMyAppealEligibility.mockResolvedValue({ canAppeal: true });
      mockApi.getMyAppeals.mockRejectedValue(new Error("down"));
      renderAt(<AppealPage />, "/appeal");
      await screen.findByRole("button", { name: t("appeal.form.submit") });
      expect(screen.queryByText(t("appeal.history.title"))).not.toBeInTheDocument();
    });
  });

  describe("live refresh", () => {
    it("reloads eligibility and history on 'notification' and 'suspension' signals", async () => {
      banned();
      renderAt(<AppealPage />, "/appeal");
      await screen.findByRole("button", { name: t("appeal.form.submit") });
      expect(liveHandlerCount("notification")).toBe(1);
      expect(liveHandlerCount("suspension")).toBe(1);
      emitLive("notification");
      expect(mockApi.getMyAppealEligibility).toHaveBeenCalledTimes(2);
      expect(mockApi.getMyAppeals).toHaveBeenCalledTimes(2);
      emitLive("suspension");
      expect(mockApi.getMyAppeals).toHaveBeenCalledTimes(3);
      // The reloads answer with the same data (no visible change): flush them.
      await act(async () => {});
      expect(screen.getByRole("button", { name: t("appeal.form.submit") })).toBeInTheDocument();
    });

    it("unsubscribes both handlers on unmount", async () => {
      banned();
      const view = renderAt(<AppealPage />, "/appeal");
      await screen.findByRole("button", { name: t("appeal.form.submit") });
      view.unmount();
      expect(liveHandlerCount("notification")).toBe(0);
      expect(liveHandlerCount("suspension")).toBe(0);
    });

    it("flips to good standing without a reload when the store's user is unsuspended", async () => {
      banned();
      renderAt(<AppealPage />, "/appeal");
      await screen.findByRole("button", { name: t("appeal.form.submit") });
      act(() => useAuthStore.setState({ user: makeUser({ banned: false }) }));
      expect(await screen.findByRole("heading", { name: t("appeal.goodStanding.title") })).toBeInTheDocument();
    });

    it("subscribes before the session resolves; the stream itself waits for a signed-in session (lib/live, Batch 4)", () => {
      useAuthStore.setState({ status: "loading" });
      renderAt(<AppealPage />, "/appeal");
      expect(onLiveMock).toHaveBeenCalledTimes(2);
    });

  });
});
