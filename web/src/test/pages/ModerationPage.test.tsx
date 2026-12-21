import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type ModeratorTicket, type TicketReport } from "@/api/types";
import { trackPixelOpProgress, withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { translate as t } from "@/i18n";
import ModerationPage from "@/pages/ModerationPage";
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

vi.mock("@/components/staff/UserProfileModeration", async () => {
  const { useState } = await import("react");
  return {
    UserProfileModeration: ({ userId }: { userId: number }) => {
      // The first id this instance saw: a new id must mount a new panel (audit B-39).
      const [mountedFor] = useState(userId);
      return (
        <div data-testid="profile-moderation" data-mounted-for={mountedFor}>
          profile:{userId}
        </div>
      );
    },
  };
});

const mockApi = api as unknown as MockApi;

function report(overrides: Partial<TicketReport> = {}): TicketReport {
  return {
    id: "r-1",
    reportedLatitude: 50.5,
    reportedLongitude: 4.25,
    zoom: 15,
    reason: "griefing",
    notes: "Drew over the flag",
    imageUrl: "",
    createdAt: "2026-09-01T10:00:00Z",
    userId: 9,
    author: { userId: 9, name: "reporter", record: { right: 4, closed: 5 } },
    messageCount: 0,
    waiting: false,
    claimedBy: null,
    ...overrides,
  };
}

function ticket(overrides: Partial<ModeratorTicket> = {}): ModeratorTicket {
  return {
    id: "tk-1",
    author: {
      userId: 9,
      name: "reporter",
      discord: null,
      country: "BE",
      banned: false,
      role: "user",
      reportedCount: 0,
    },
    reportedUser: {
      userId: 7,
      name: "griefer",
      discord: null,
      country: "BE",
      banned: false,
      role: "user",
      reportedCount: 3,
    },
    createdAt: "2026-09-01T10:00:00Z",
    reports: [report()],
    nearby: 0,
    messageCount: 0,
    waiting: false,
    claimedBy: null,
    ...overrides,
  };
}

function ticketsPage(tickets: ModeratorTicket[], totalPages = 1) {
  return { tickets, pagination: { page: 1, limit: 10, total: tickets.length, totalPages }, status: 200 as const };
}

function statsOk() {
  mockApi.getModeratorOpenTicketsCount.mockResolvedValue({ tickets: 4 });
  mockApi.getModeratorSevereOpenTicketsCount.mockResolvedValue({ tickets: 1 });
  mockApi.countMyModeratorTickets.mockResolvedValue(2);
  mockApi.getPendingAppealCount.mockResolvedValue({ count: 0 });
  mockApi.getRelatedReports.mockResolvedValue({ player: [], place: [] });
  mockApi.getDiscordTicketCount.mockResolvedValue({ enabled: false, open: 0 });
}

describe("ModerationPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads these on mount; unprimed, they stay in flight (strict api fake).
    mockApi.getModeratorOpenTicketsCount.mockReturnValue(pending());
    mockApi.getModeratorSevereOpenTicketsCount.mockReturnValue(pending());
    mockApi.countMyModeratorTickets.mockReturnValue(pending());
    mockApi.getPendingAppealCount.mockReturnValue(pending());
    mockApi.getModeratorTickets.mockReturnValue(pending());
    mockApi.getBotFlagCount.mockReturnValue(pending());
    mockApi.getRestoreRequestCount.mockReturnValue(pending());
    resetLive();
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    mockApi.getDiscordTicketCount.mockResolvedValue({ enabled: false, open: 0 });
  });

  describe("initial load", () => {
    it("requests the four stats and the first ticket page, subscribing to ticket and appeal signals", () => {
      renderAt(<ModerationPage />, "/moderation");
      expect(mockApi.getModeratorOpenTicketsCount).toHaveBeenCalledTimes(1);
      expect(mockApi.getModeratorSevereOpenTicketsCount).toHaveBeenCalledTimes(1);
      expect(mockApi.countMyModeratorTickets).toHaveBeenCalledTimes(1);
      expect(mockApi.getPendingAppealCount).toHaveBeenCalledTimes(1);
      expect(mockApi.getModeratorTickets).toHaveBeenCalledWith(1, 10);
      expect(onLiveMock).toHaveBeenCalledWith("ticket", expect.any(Function));
      expect(onLiveMock).toHaveBeenCalledWith("appeal", expect.any(Function));
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
    });

    it("renders the navigation links and dash placeholders for unloaded stats", () => {
      renderAt(<ModerationPage />, "/moderation");
      expect(screen.getByRole("heading", { name: t("moderation.title") })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("moderation.allTickets") })).toHaveAttribute("href", "/moderation/tickets");
      expect(screen.getByRole("link", { name: t("moderation.recycleBin") })).toHaveAttribute("href", "/moderation/recycle-bin");
      expect(screen.getByRole("link", { name: t("appeals.nav") })).toHaveAttribute("href", "/moderation/appeals");
      expect(screen.getAllByText("-")).toHaveLength(3);
      expect(screen.getByText(t("moderation.stats.open"))).toBeInTheDocument();
      expect(screen.getByText(t("moderation.stats.severe"))).toBeInTheDocument();
      expect(screen.getByText(t("moderation.stats.mine"))).toBeInTheDocument();
    });

    it("fills the stat tiles as each request resolves and swallows failures", async () => {
      mockApi.getModeratorOpenTicketsCount.mockResolvedValue({ tickets: 12 });
      mockApi.getModeratorSevereOpenTicketsCount.mockRejectedValue(new Error("down"));
      mockApi.countMyModeratorTickets.mockResolvedValue(3);
      mockApi.getPendingAppealCount.mockResolvedValue({ count: 0 });
      renderAt(<ModerationPage />, "/moderation");
      expect(await screen.findByText("12")).toBeInTheDocument();
      expect(await screen.findByText("3")).toBeInTheDocument();
      expect(screen.getAllByText("-")).toHaveLength(1);
    });

    it("shows a pending-appeals badge only when the count is positive, capping at 9+", async () => {
      statsOk();
      mockApi.getPendingAppealCount.mockResolvedValue({ count: 0 });
      const view = renderAt(<ModerationPage />, "/moderation");
      // The open-ticket count: on its tile and on the All tickets button.
      await waitFor(() => expect(screen.getByTestId("tickets-badge")).toHaveTextContent("4"));
      expect(within(screen.getByRole("link", { name: t("appeals.nav") })).queryByText(/\d/)).toBeNull();
      view.unmount();

      mockApi.getPendingAppealCount.mockResolvedValue({ count: 5 });
      const view2 = renderAt(<ModerationPage />, "/moderation");
      expect(await within(await screen.findByRole("link", { name: /Appeals/ })).findByText("5")).toBeInTheDocument();
      view2.unmount();

      mockApi.getPendingAppealCount.mockResolvedValue({ count: 10 });
      renderAt(<ModerationPage />, "/moderation");
      expect(await within(await screen.findByRole("link", { name: /Appeals/ })).findByText("9+")).toBeInTheDocument();
    });

    it("shows the error state with a retry that refetches the current page", async () => {
      mockApi.getModeratorTickets.mockRejectedValueOnce(new Error("down"));
      renderAt(<ModerationPage />, "/moderation");
      const alert = await screen.findByRole("alert");
      mockApi.getModeratorTickets.mockResolvedValueOnce(ticketsPage([]));
      await userEvent.click(within(alert).getByRole("button", { name: t("common.retry") }));
      expect(mockApi.getModeratorTickets).toHaveBeenLastCalledWith(1, 10);
      expect(await screen.findByText(t("moderation.empty"))).toBeInTheDocument();
    });
  });

  describe("ticket cards", () => {
    it("renders reported user, author, report count, reason, map link, notes and evidence", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(
        ticketsPage([ticket({ reports: [report({ imageUrl: "data:image/png;base64,AAA" })] })]),
      );
      renderAt(<ModerationPage />, "/moderation");
      expect(await screen.findByText("griefer")).toBeInTheDocument();
      expect(screen.getByText("#7")).toBeInTheDocument();
      expect(screen.getByText("reporter")).toBeInTheDocument();
      expect(screen.getByText("#9")).toBeInTheDocument();
      expect(screen.getByText(t("moderation.ticket.reportCount", { count: 1 }))).toBeInTheDocument();
      expect(screen.getByText(BAN_REASON_MESSAGES.griefing)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("moderation.ticket.viewOnMap") })).toHaveAttribute(
        "href",
        "/?lat=50.5&lng=4.25&zoom=15",
      );
      expect(screen.getByText("Drew over the flag")).toHaveClass("whitespace-pre-wrap");
      expect(screen.getByRole("img", { name: t("moderation.ticket.evidence") })).toHaveAttribute(
        "src",
        "data:image/png;base64,AAA",
      );
      expect(screen.getByRole("button", { name: t("moderation.wipe") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("moderation.resolve.ignore") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("moderation.resolve.timeout") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("moderation.resolve.ban") })).toBeEnabled();
    });

    it("falls back to zoom 14 in the map link when the report zoom is 0", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket({ reports: [report({ zoom: 0 })] })]));
      renderAt(<ModerationPage />, "/moderation");
      expect(await screen.findByRole("link", { name: t("moderation.ticket.viewOnMap") })).toHaveAttribute(
        "href",
        "/?lat=50.5&lng=4.25&zoom=14",
      );
    });

    it("shows the message of a chat report with its alliance and the reporter's note, and no map link", async () => {
      const chat = { messageId: 41, allianceId: 4, allianceName: "Night Owls", body: "rude words", notes: "again" };
      mockApi.getModeratorTickets.mockResolvedValue(
        ticketsPage([ticket({ reports: [report({ notes: "Alliance chat #41 in alliance #4", imageUrl: "", chat })] })]),
      );
      renderAt(<ModerationPage />, "/moderation");
      const quote = await screen.findByTestId("chat-report");
      expect(quote).toHaveTextContent("rude words");
      expect(quote).toHaveTextContent("Reporter's note: again");
      expect(within(quote).getByRole("link", { name: "Message #41 in Night Owls (alliance #4)" })).toHaveAttribute("href", "/alliance/4");
      // The raw notes are what the quote was read from: not shown twice.
      expect(screen.queryByText("Alliance chat #41 in alliance #4")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: t("moderation.ticket.viewOnMap") })).not.toBeInTheDocument();
    });

    it("hides notes and evidence when empty and shows the raw reason when unmapped", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(
        ticketsPage([
          ticket({ reports: [report({ notes: "", imageUrl: "", reason: "custom" as TicketReport["reason"] })] }),
        ]),
      );
      renderAt(<ModerationPage />, "/moderation");
      expect(await screen.findByText("custom")).toBeInTheDocument();
      expect(screen.queryByRole("img", { name: t("moderation.ticket.evidence") })).not.toBeInTheDocument();
      expect(screen.queryByText("Drew over the flag")).not.toBeInTheDocument();
    });

    it("shows 'Deleted user' placeholders and hides the wipe button without a reported user", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket({ reportedUser: null, author: null })]));
      renderAt(<ModerationPage />, "/moderation");
      expect(await screen.findAllByText(t("moderation.ticket.deletedUser"))).toHaveLength(2);
      expect(screen.queryByRole("button", { name: t("moderation.wipe") })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("moderation.resolve.ignore") })).toBeEnabled();
    });

    it("shows the pager only for multiple pages and requests the chosen page", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()], 3));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      // The Pager overrides the primitive's aria-label="pagination" with the page copy.
      const nav = screen.getByRole("navigation", { name: t("common.page", { page: 1, total: 3 }) });
      await userEvent.click(within(nav).getByText("2"));
      await waitFor(() => expect(mockApi.getModeratorTickets).toHaveBeenLastCalledWith(2, 10));
    });

    it("clamps totalPages to at least 1 and hides the pager", async () => {
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()], 0));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    });
  });

  describe("resolutions", () => {
    async function mountWithTicket(overrides: Partial<ModeratorTicket> = {}) {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket(overrides)]));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByRole("button", { name: t("moderation.resolve.ignore") });
    }

    it("closes the player's other reports too, and those at the place only when ticked", async () => {
      await mountWithTicket({ nearby: 1, reports: [report({ id: "tk-1" }), report({ id: "tk-2", author: { userId: 12, name: "second", record: { right: 0, closed: 0 } } })] });
      expect(screen.getByText("2 players")).toBeInTheDocument();
      expect(screen.getByText("1 more at this place")).toBeInTheDocument();
      expect(screen.getByText("4 of 5 reports right")).toBeInTheDocument();
      const other = { reason: "griefing", createdAt: "2026-09-01T10:00:00Z", author: { userId: 12, name: "second" } };
      mockApi.getRelatedReports.mockResolvedValue({
        player: [{ ...other, id: "tk-2", reportedUser: { userId: 7, name: "griefer" } }],
        place: [{ ...other, id: "tk-3", reportedUser: { userId: 8, name: "helper" } }],
      });
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(await within(dialog).findByRole("checkbox", { name: /Griefing/, checked: true })).toBeInTheDocument();
      expect(within(dialog).getByText("Also close: other players at this place")).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole("checkbox", { name: /helper/, checked: false }));
      await userEvent.click(within(dialog).getByRole("button", { name: "Ignore 3 reports" }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith({ ticketId: "tk-1", status: "ignore", alsoClose: ["tk-2", "tk-3"] }),
      );
    });

    it("ignore: confirms with the ignore copy and posts only ticketId + status", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ignore.title"));
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ignore.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith({ ticketId: "tk-1", status: "ignore" }),
      );
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("moderation.resolve.success")));
      await waitFor(() => expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(2));
      expect(mockApi.getModeratorTickets).toHaveBeenLastCalledWith(1, 10);
      expect(mockApi.getModeratorOpenTicketsCount).toHaveBeenCalledTimes(2);
      expect(trackPixelOpProgress).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });

    it("timeout: names the reported user in a destructive dialog", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.timeout") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.timeout.title", { name: "griefer" }));
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.timeout.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith({ ticketId: "tk-1", status: "timeout" }),
      );
    });

    it("timeout: uses the 'Deleted user' label when the reported user is gone", async () => {
      await mountWithTicket({ reportedUser: null });
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.timeout") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(
        t("moderation.resolve.confirm.timeout.title", { name: t("moderation.ticket.deletedUser") }),
      );
    });

    it("ban: uses the 'Deleted user' label when the reported user is gone", async () => {
      await mountWithTicket({ reportedUser: null });
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(
        t("moderation.resolve.confirm.ban.title", { name: t("moderation.ticket.deletedUser") }),
      );
    });

    it("ban: opens the reason picker (default griefing) and posts assignedReason + a fresh opId, then tracks the wipe", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ban.title", { name: "griefer" }));
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ban.body"));
      expect(within(dialog).getByRole("combobox", { name: t("moderation.resolve.banReason") })).toHaveTextContent(
        BAN_REASON_MESSAGES.griefing,
      );
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith({
          ticketId: "tk-1",
          status: "ban",
          assignedReason: "griefing",
          opId: "00000000-0000-4000-8000-000000000001",
        }),
      );
      await waitFor(() =>
        expect(trackPixelOpProgress).toHaveBeenCalledWith(
          t("pixelops.wipe.label"),
          "00000000-0000-4000-8000-000000000001",
          t("pixelops.wipe.banDone"),
        ),
      );
    });

    it("ban: picking another reason sends it", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      const trigger = within(dialog).getByRole("combobox", { name: t("moderation.resolve.banReason") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: BAN_REASON_MESSAGES.doxxing }));
      await waitFor(() => expect(trigger).toHaveTextContent(BAN_REASON_MESSAGES.doxxing));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith(
          expect.objectContaining({ status: "ban", assignedReason: "doxxing" }),
        ),
      );
    });

    it("ban: the reason list excludes the automated ip-list reason", async () => {
      await mountWithTicket();
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      const trigger = within(dialog).getByRole("combobox", { name: t("moderation.resolve.banReason") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const options = await screen.findAllByRole("option");
      expect(options.map((o) => o.textContent)).toEqual([
        BAN_REASON_MESSAGES.griefing,
        BAN_REASON_MESSAGES["inappropriate-content"],
        BAN_REASON_MESSAGES["hate-speech"],
        BAN_REASON_MESSAGES.doxxing,
        BAN_REASON_MESSAGES.bot,
        BAN_REASON_MESSAGES["multi-accounting"],
        BAN_REASON_MESSAGES.copyright,
        BAN_REASON_MESSAGES.other,
      ]);
    });

    it("toasts the ApiError message and keeps the dialog open on failure", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockRejectedValue(new ApiError(409, "Already closed"));
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Already closed"));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(1);
    });

    it("toasts the resolve.error copy for a non-ApiError failure", async () => {
      await mountWithTicket();
      mockApi.setTicketStatus.mockRejectedValue(new Error("boom"));
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("moderation.resolve.error")));
    });

    it("cancelling closes the dialog without a request", async () => {
      await mountWithTicket();
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(mockApi.setTicketStatus).not.toHaveBeenCalled();
    });

    it("after resolving the last ticket on page 2 it steps back to page 1 (Batch 4, BUG-48)", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()], 2));
      mockApi.setTicketStatus.mockResolvedValue({});
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      await userEvent.click(within(screen.getByRole("navigation")).getByText("2"));
      await waitFor(() => expect(mockApi.getModeratorTickets).toHaveBeenLastCalledWith(2, 10));
      await screen.findByText("griefer");
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([], 1));
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      // Page 2 came back empty: the page steps back to the last one (Batch 4, BUG-48).
      await waitFor(() => expect(mockApi.getModeratorTickets).toHaveBeenLastCalledWith(1, 10));
      expect(await screen.findByText(t("moderation.empty"))).toBeInTheDocument();
    });

  });

  describe("pixel wipe", () => {
    it("confirms, closes the dialog immediately and runs the wipe through the progress helper", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()]));
      mockApi.wipeUserPixels.mockResolvedValue({ deleted: 250, batchId: "b-1", tiles: 2 });
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      await userEvent.click(screen.getByRole("button", { name: t("moderation.wipe") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.wipe.confirm.title", { name: "griefer" }));
      expect(dialog).toHaveTextContent(t("moderation.wipe.confirm.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("moderation.wipe") }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await waitFor(() => expect(mockApi.wipeUserPixels).toHaveBeenCalledWith(7, "op-test"));
      const [label, , done] = vi.mocked(withPixelOpProgress).mock.calls[0];
      expect(label).toBe(t("pixelops.wipe.label"));
      expect(done({ deleted: 250, batchId: "b-1", tiles: 2 })).toBe(t("moderation.wipe.success", { count: 250 }));
      // The wipe does not refetch the queue or stats.
      expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(1);
    });
  });

  describe("profile lookup", () => {
    it("mounts the profile panel for a positive integer id and unmounts it for invalid input", async () => {
      renderAt(<ModerationPage />, "/moderation");
      const input = screen.getByLabelText(t("common.userId"));
      const form = input.closest("form")!;
      fireEvent.change(input, { target: { value: "42" } });
      fireEvent.submit(form);
      expect(await screen.findByTestId("profile-moderation")).toHaveTextContent("profile:42");
      fireEvent.change(input, { target: { value: "abc" } });
      fireEvent.submit(form);
      await waitFor(() => expect(screen.queryByTestId("profile-moderation")).not.toBeInTheDocument());
      fireEvent.change(input, { target: { value: "0" } });
      fireEvent.submit(form);
      expect(screen.queryByTestId("profile-moderation")).not.toBeInTheDocument();
      fireEvent.change(input, { target: { value: "-3" } });
      fireEvent.submit(form);
      expect(screen.queryByTestId("profile-moderation")).not.toBeInTheDocument();
      fireEvent.change(input, { target: { value: "12abc" } });
      fireEvent.submit(form);
      // T-7 (fixed in Batch 7): "12abc" is invalid input, not user 12.
      expect(screen.queryByTestId("profile-moderation")).not.toBeInTheDocument();
      fireEvent.change(input, { target: { value: " 12 " } });
      fireEvent.submit(form);
      expect(await screen.findByTestId("profile-moderation")).toHaveTextContent("profile:12");
    });

    it("B-39: a new user id mounts a new panel, so it never shows user A while acting on user B", async () => {
      renderAt(<ModerationPage />, "/moderation");
      const input = screen.getByLabelText(t("common.userId"));
      const form = input.closest("form")!;
      fireEvent.change(input, { target: { value: "42" } });
      fireEvent.submit(form);
      expect(await screen.findByTestId("profile-moderation")).toHaveAttribute("data-mounted-for", "42");
      fireEvent.change(input, { target: { value: "43" } });
      fireEvent.submit(form);
      await waitFor(() => expect(screen.getByTestId("profile-moderation")).toHaveTextContent("profile:43"));
      expect(screen.getByTestId("profile-moderation")).toHaveAttribute("data-mounted-for", "43");
    });

    it("B-72: a running ticket action does not disable the profile lookup", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()]));
      mockApi.setTicketStatus.mockReturnValue(pending());
      renderAt(<ModerationPage />, "/moderation");
      await userEvent.click(await screen.findByRole("button", { name: t("moderation.resolve.ignore") }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(mockApi.setTicketStatus).toHaveBeenCalled());
      expect(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Ignore" })).toBeDisabled();
      // The open dialog hides the page from the accessibility tree.
      expect(screen.getByRole("button", { name: t("common.lookUp"), hidden: true })).toBeEnabled();
    });
  });

  describe("live refresh", () => {
    it("a 'ticket' signal refetches the ticket counters and the current page in place, debounced (Batch 4, P24/BUG-40)", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()]));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      expect(liveHandlerCount("ticket")).toBe(1);
      vi.useFakeTimers();
      try {
        act(() => {
          emitLive("ticket");
          emitLive("ticket");
        });
        expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(1);
        act(() => {
          vi.advanceTimersByTime(250);
        });
        expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(2);
        expect(mockApi.getModeratorOpenTicketsCount).toHaveBeenCalledTimes(2);
        expect(mockApi.getModeratorSevereOpenTicketsCount).toHaveBeenCalledTimes(2);
        expect(mockApi.countMyModeratorTickets).toHaveBeenCalledTimes(2);
        // The appeal counter is not a ticket counter.
        expect(mockApi.getPendingAppealCount).toHaveBeenCalledTimes(1);
        // The queue stays on screen during the refetch.
        expect(screen.queryByText(t("common.loading"))).not.toBeInTheDocument();
        expect(screen.getByText("griefer")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
      // The refetch answers with the same data (no visible change): flush it.
      await act(async () => {});
      expect(screen.getByText("griefer")).toBeInTheDocument();
    });

    it("an 'appeal' signal refetches only the appeal counter (Batch 4, P24)", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValue(ticketsPage([ticket()]));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      vi.useFakeTimers();
      try {
        act(() => emitLive("appeal"));
        act(() => {
          vi.advanceTimersByTime(250);
        });
        expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(1);
        expect(mockApi.getPendingAppealCount).toHaveBeenCalledTimes(2);
        expect(mockApi.getModeratorOpenTicketsCount).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
      // The refetch answers with the same count (no visible change): flush it.
      await act(async () => {});
    });

    it("ignores a stale queue answer once a newer one arrived (Batch 4, BUG-40)", async () => {
      statsOk();
      mockApi.getModeratorTickets.mockResolvedValueOnce(ticketsPage([ticket()]));
      renderAt(<ModerationPage />, "/moderation");
      await screen.findByText("griefer");
      const older = deferred<ReturnType<typeof ticketsPage>>();
      const newer = deferred<ReturnType<typeof ticketsPage>>();
      mockApi.getModeratorTickets.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      vi.useFakeTimers();
      try {
        act(() => emitLive("ticket"));
        act(() => {
          vi.advanceTimersByTime(250);
        });
        act(() => emitLive("ticket"));
        act(() => {
          vi.advanceTimersByTime(250);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(mockApi.getModeratorTickets).toHaveBeenCalledTimes(3);
      const reported = ticket().reportedUser!;
      newer.resolve(ticketsPage([ticket({ id: "n", reportedUser: { ...reported, name: "newest" } })]));
      expect(await screen.findByText("newest")).toBeInTheDocument();
      older.resolve(ticketsPage([ticket({ id: "o", reportedUser: { ...reported, name: "stale" } })]));
      await act(async () => {});
      expect(screen.getByText("newest")).toBeInTheDocument();
      expect(screen.queryByText("stale")).not.toBeInTheDocument();
    });


    it("unsubscribes both handlers on unmount", async () => {
      const view = renderAt(<ModerationPage />, "/moderation");
      view.unmount();
      expect(liveHandlerCount("ticket")).toBe(0);
      expect(liveHandlerCount("appeal")).toBe(0);
    });
  });
});
