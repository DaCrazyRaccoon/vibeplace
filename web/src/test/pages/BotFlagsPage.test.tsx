import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { BotFlag, BotFlagList } from "@/api/types";
import { translate as t } from "@/i18n";
import BotFlagsPage from "@/pages/BotFlagsPage";
import { emitLive, liveHandlerCount, pending, renderAt, resetLive, resetMockApi, type MockApi } from "./helpers";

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

function flag(overrides: Partial<BotFlag> = {}): BotFlag {
  return {
    id: 11,
    kind: "cadence",
    status: "open",
    hits: 3,
    details: { requests: 90, windowSeconds: 120, medianGapMs: 1100, sameSizeShare: 0.95, commonSize: 20 },
    partners: [],
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:05:00Z",
    resolvedBy: null,
    resolvedAt: null,
    note: null,
    user: { id: 42, name: "rowscanner", pixelsPainted: 5000, createdAt: "2026-11-30T09:00:00Z" },
    ...overrides,
  };
}

function list(flags: BotFlag[], total = flags.length): BotFlagList {
  return { total, page: 1, limit: 20, flags };
}

describe("BotFlagsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    mockApi.getBotFlags.mockReturnValue(pending());
    mockApi.getBotFlagCount.mockResolvedValue({ open: 1, enabled: true });
    resetLive();
  });

  it("loads the open flags and explains what each check saw", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([flag()]));
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    expect(mockApi.getBotFlags).toHaveBeenCalledWith("open", 1);
    const card = await screen.findByTestId("bot-flag");
    expect(within(card).getByText("rowscanner")).toBeInTheDocument();
    expect(within(card).getByText(t("antibot.flags.kind.cadence"))).toBeInTheDocument();
    expect(card).toHaveTextContent("90 paints in 120 s");
    // The row is short; the full sentence is its tooltip.
    expect(within(card).getByTitle(/95% the same size \(20 px\)/)).toHaveTextContent("90 paints in 120 s, one every");
    expect(screen.queryByText(t("antibot.flags.off"))).not.toBeInTheDocument();
  });

  it("links to where the flagged account last painted, and has no link without a pixel", async () => {
    mockApi.getBotFlags.mockResolvedValue(
      list([
        flag({ location: { tileX: 1024, tileY: 1024, x: 12, y: 34, latitude: 45.50169, longitude: -73.56726 } }),
        flag({ id: 12, user: { id: 43, name: "nopixels" }, location: null }),
      ]),
    );
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    const cards = await screen.findAllByTestId("bot-flag");
    const link = within(cards[0]!).getByRole("link", { name: t("antibot.flags.location") });
    expect(link.getAttribute("href")).toMatch(/^\/\?lat=45\.50169&lng=-73\.56726&zoom=\d+$/);
    expect(within(cards[1]!).queryByTestId("bot-flag-location")).toBeNull();
  });

  it("frames the flags of linked accounts together and leaves a lone flag alone", async () => {
    mockApi.getBotFlags.mockResolvedValue(
      list([
        flag({ id: 1, kind: "ring", user: { id: 50, name: "ringa" }, partners: [{ id: 51, name: "ringb" }] }),
        flag({ id: 2, user: { id: 70, name: "loner" } }),
        flag({ id: 3, kind: "probe", details: { probesToday: 6 }, user: { id: 51, name: "ringb" } }),
      ]),
    );
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    const group = await screen.findByTestId("bot-flag-group");
    expect(group).toHaveAccessibleName("2 linked accounts");
    expect(within(group).getAllByTestId("bot-flag")).toHaveLength(2);
    expect(within(group).queryByText("loner")).toBeNull();
    expect(screen.getAllByTestId("bot-flag")).toHaveLength(3);
    expect(screen.getAllByTestId("bot-flag-group")).toHaveLength(1);
  });

  it("lists the linked accounts of a ring flag", async () => {
    mockApi.getBotFlags.mockResolvedValue(
      list([flag({ kind: "ring", details: { handoffs: 12 }, partners: [{ id: 43, name: "alt1" }, null, { id: 44, name: "alt2" }] })]),
    );
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    const card = await screen.findByTestId("bot-flag");
    expect(card).toHaveTextContent("12 handoffs in 24 h");
    expect(card).toHaveTextContent("alt1 (#43), alt2 (#44)");
  });

  it("says when the server has the checks turned off", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([]));
    mockApi.getBotFlagCount.mockResolvedValue({ open: 0, enabled: false });
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    expect(await screen.findByText(t("antibot.flags.off"))).toBeInTheDocument();
    expect(screen.getByText(t("antibot.flags.empty"))).toBeInTheDocument();
  });

  it("clears a flag with the typed note, then reloads the list", async () => {
    mockApi.getBotFlags.mockResolvedValueOnce(list([flag()])).mockResolvedValueOnce(list([]));
    mockApi.resolveBotFlag.mockResolvedValue({ success: true });
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await screen.findByTestId("bot-flag");
    // The note field opens from its button, so a row stays short.
    expect(screen.queryByRole("textbox", { name: t("antibot.flags.note") })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: t("antibot.flags.note") }));
    await userEvent.type(screen.getByRole("textbox", { name: t("antibot.flags.note") }), "  school network  ");
    await userEvent.click(screen.getByRole("button", { name: t("antibot.flags.clear") }));
    await waitFor(() => expect(mockApi.resolveBotFlag).toHaveBeenCalledWith(11, "cleared", "school network", false));
    expect(await screen.findByText(t("antibot.flags.empty"))).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(t("antibot.flags.cleared"));
  });

  it("dismisses with an automatic staff note", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([flag()]));
    mockApi.resolveBotFlag.mockResolvedValue({ success: true });
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await userEvent.click(await screen.findByRole("button", { name: t("antibot.flags.clearRecord") }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("antibot.flags.clearedRecord")));
    expect(mockApi.resolveBotFlag).toHaveBeenCalledWith(11, "cleared", undefined, true);
  });

  it("times the account out after a yes", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([flag()]));
    mockApi.resolveBotFlag.mockResolvedValue({ success: true });
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await userEvent.click(await screen.findByRole("button", { name: t("antibot.flags.timeout") }));
    expect(mockApi.resolveBotFlag).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(t("antibot.flags.timeout.title", { name: "rowscanner" }));
    await userEvent.click(within(dialog).getByRole("button", { name: t("antibot.flags.timeout") }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("antibot.flags.timedOut")));
    expect(mockApi.resolveBotFlag).toHaveBeenCalledWith(11, "timeout", undefined, false);
  });

  it("marks a flag handled without a note and shows the server's error when it fails", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([flag()]));
    mockApi.resolveBotFlag.mockRejectedValue(new ApiError(409, "This flag is already resolved."));
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await screen.findByTestId("bot-flag");
    await userEvent.click(screen.getByRole("button", { name: t("antibot.flags.action") }));
    // Confirming bans the account, so it asks first.
    expect(mockApi.resolveBotFlag).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(t("antibot.flags.confirm.body"));
    await userEvent.click(within(dialog).getByRole("button", { name: t("antibot.flags.confirm.yes") }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This flag is already resolved."));
    expect(mockApi.resolveBotFlag).toHaveBeenCalledWith(11, "actioned", undefined, false);
    expect(screen.getByRole("button", { name: t("antibot.flags.action") })).toBeEnabled();
  });

  it("shows who resolved a closed flag instead of the buttons", async () => {
    mockApi.getBotFlags.mockResolvedValue(
      list([flag({ status: "cleared", resolvedBy: { id: 1, name: "modbot" }, resolvedAt: "2026-12-01T11:00:00Z", note: "human" })]),
    );
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    const card = await screen.findByTestId("bot-flag");
    expect(card).toHaveTextContent("Dismissed by modbot");
    expect(card).toHaveTextContent("“human”");
    expect(within(card).queryByRole("button", { name: t("antibot.flags.clear") })).not.toBeInTheDocument();
  });

  it("refetches when a new flag arrives on the live stream", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([]));
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await screen.findByText(t("antibot.flags.empty"));
    expect(liveHandlerCount("botflag")).toBe(1);
    mockApi.getBotFlags.mockReturnValue(pending());
    vi.useFakeTimers();
    try {
      // A burst of signals refetches once.
      act(() => {
        emitLive("botflag");
        emitLive("botflag");
      });
      expect(mockApi.getBotFlags).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(mockApi.getBotFlags).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the error state with a retry when the list fails", async () => {
    mockApi.getBotFlags.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(list([]));
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await userEvent.click(await screen.findByRole("button", { name: t("common.retry") }));
    expect(await screen.findByText(t("antibot.flags.empty"))).toBeInTheDocument();
  });

  it("bans every account of a group in one go, one flag per account", async () => {
    mockApi.getBotFlags.mockResolvedValue(
      list([
        flag({ id: 21, kind: "ring", user: { id: 51, name: "alpha" }, partners: [{ id: 52, name: "beta" }] }),
        flag({ id: 22, kind: "ring", user: { id: 52, name: "beta" }, partners: [{ id: 51, name: "alpha" }] }),
        flag({ id: 23, kind: "probe", user: { id: 51, name: "alpha" }, partners: [] }),
      ]),
    );
    mockApi.resolveBotFlag.mockResolvedValue({ success: true });
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    const group = await screen.findByTestId("bot-flag-group");
    await userEvent.click(within(group).getByRole("button", { name: t("antibot.flags.banAll") }));
    expect(mockApi.resolveBotFlag).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(t("antibot.flags.banAll.title", { count: 2 }));
    expect(dialog).toHaveTextContent("alpha, beta");
    await userEvent.click(within(dialog).getByRole("button", { name: t("antibot.flags.banAll.yes") }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("antibot.flags.banAll.done", { count: 2 })));
    expect(mockApi.resolveBotFlag.mock.calls.map((call) => call[0])).toEqual([21, 22]);
  });

  it("has no Ban all on a lone flag", async () => {
    mockApi.getBotFlags.mockResolvedValue(list([flag()]));
    renderAt(<BotFlagsPage />, "/moderation/bot-flags");
    await screen.findByTestId("bot-flag");
    expect(screen.queryByRole("button", { name: t("antibot.flags.banAll") })).not.toBeInTheDocument();
  });
});
