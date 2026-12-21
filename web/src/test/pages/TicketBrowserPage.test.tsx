import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type BrowseTicket, type BrowseTicketsResponse } from "@/api/types";
import { trackPixelOpProgress, withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { translate as t } from "@/i18n";
import TicketBrowserPage from "@/pages/TicketBrowserPage";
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

const mockApi = api as unknown as MockApi;
const NOW = new Date("2026-09-04T12:00:00Z");
const PATH = "/moderation/tickets";

function ticket(overrides: Partial<BrowseTicket> = {}): BrowseTicket {
  return {
    id: "bt-1",
    reason: "griefing",
    notes: "Drew over the flag",
    severe: false,
    resolution: null,
    createdAt: "2026-09-01T10:00:00Z",
    resolvedAt: null,
    latitude: 50.5,
    longitude: 4.25,
    zoom: 15,
    author: { userId: 9, name: "reporter", record: { right: 4, closed: 5 } },
    reportedUser: { userId: 7, name: "griefer", banned: false, timedOut: false },
    moderator: null,
    pixelsErased: 0,
    related: { player: 0, place: 0 },
    messageCount: 0,
    waiting: false,
    claimedBy: null,
    appealExpiresAt: null,
    ...overrides,
  };
}

function page(tickets: BrowseTicket[], extra: Partial<BrowseTicketsResponse["pagination"]> = {}): BrowseTicketsResponse {
  return {
    tickets,
    pagination: { page: 1, limit: 15, total: tickets.length, totalPages: 1, ...extra },
    status: 200,
  };
}

describe("TicketBrowserPage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads tickets on mount; unprimed, the request stays in flight (strict api fake).
    mockApi.browseTickets.mockReturnValue(pending());
    mockApi.getRelatedReports.mockResolvedValue({ player: [], place: [] });
    resetLive();
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000002");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("filters from the URL", () => {
    it("loads all tickets, page 1, limit 15 by default and subscribes to 'ticket'", () => {
      renderAt(<TicketBrowserPage />, PATH);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "open", page: 1, limit: 15 });
      expect(onLiveMock).toHaveBeenCalledWith("ticket", expect.any(Function));
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: t("tickets.title") })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("common.back") })).toHaveAttribute("href", "/moderation");
      expect(screen.getByRole("combobox", { name: t("tickets.filter.status") })).toHaveTextContent(t("tickets.status.open"));
      expect(screen.getByRole("combobox", { name: t("common.reason") })).toHaveTextContent(t("tickets.reason.all"));
    });

    it("passes status, reason and page from the query string", () => {
      renderAt(<TicketBrowserPage />, `${PATH}?status=open&reason=griefing&page=2`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "open", page: 2, limit: 15, reason: "griefing" });
      expect(screen.getByRole("combobox", { name: t("tickets.filter.status") })).toHaveTextContent(t("tickets.status.open"));
      expect(screen.getByRole("combobox", { name: t("common.reason") })).toHaveTextContent(BAN_REASON_MESSAGES.griefing);
    });

    it.each([
      ["abc", 1],
      ["0", 1],
      ["-2", 1],
      ["3.9", 3],
      ["", 1],
    ])("normalises ?page=%s to %d", (raw, expected) => {
      renderAt(<TicketBrowserPage />, `${PATH}?page=${raw}`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith(expect.objectContaining({ page: expected }));
    });

    it("falls back to open for an unknown ?status= value (Batch 4, BUG-50)", () => {
      renderAt(<TicketBrowserPage />, `${PATH}?status=bogus`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "open", page: 1, limit: 15 });
    });


    it("omits the reason filter when ?reason= is empty", () => {
      renderAt(<TicketBrowserPage />, `${PATH}?reason=`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "open", page: 1, limit: 15 });
    });

    it("B-72: treats an unknown ?reason= as 'all' (never sent to the API, no empty select)", () => {
      renderAt(<TicketBrowserPage />, `${PATH}?reason=bogus`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "open", page: 1, limit: 15 });
      expect(screen.getByRole("combobox", { name: t("common.reason") })).toHaveTextContent(t("tickets.reason.all"));
    });
  });

  describe("reopening and links from a profile", () => {
    it("reopens a closed ticket after a confirm that says what stays", async () => {
      mockApi.browseTickets.mockResolvedValue(page([ticket({ resolution: "ban" })]));
      mockApi.reopenTicket.mockResolvedValue({ success: true });
      renderAt(<TicketBrowserPage />, `${PATH}?status=closed`);
      await userEvent.click(await screen.findByRole("button", { name: "Reopen" }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("A ban or timeout stays in place.");
      await userEvent.click(within(dialog).getByRole("button", { name: "Reopen" }));
      await waitFor(() => expect(mockApi.reopenTicket).toHaveBeenCalledWith("bt-1"));
    });

    it("shows one player's reports and a way back to all", async () => {
      renderAt(<TicketBrowserPage />, `${PATH}?status=all&reported=7`);
      expect(mockApi.browseTickets).toHaveBeenCalledWith({ status: "all", page: 1, limit: 15, reportedUserId: 7 });
      expect(await screen.findByText("Reports about #7")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Show all tickets" })).toHaveAttribute("href", PATH);
    });
  });

  describe("empty page past the end (audit B-40)", () => {
    it("steps back one page when resolving the last ticket empties the last page", async () => {
      mockApi.browseTickets
        .mockResolvedValueOnce(page([ticket()], { page: 3, totalPages: 3, total: 31 }))
        .mockResolvedValueOnce(page([], { page: 3, totalPages: 2, total: 30 }))
        .mockResolvedValue(
          page([ticket({ id: "p2", reportedUser: { userId: 8, name: "earlier", banned: false, timedOut: false } })], {
            page: 2,
            totalPages: 2,
            total: 30,
          }),
        );
      mockApi.setTicketStatus.mockResolvedValue({});
      renderAt(<TicketBrowserPage />, `${PATH}?status=open&page=3`);
      await screen.findByText("griefer #7");
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?status=open&page=2`));
      expect(await screen.findByText("earlier #8")).toBeInTheDocument();
      expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "open", page: 2, limit: 15 });
      expect(screen.queryByText(t("tickets.empty"))).not.toBeInTheDocument();
    });

    it("a deep link far past the end lands on the last page", async () => {
      mockApi.browseTickets
        .mockResolvedValueOnce(page([], { page: 50, totalPages: 3, total: 40 }))
        .mockResolvedValue(page([ticket()], { page: 3, totalPages: 3, total: 40 }));
      renderAt(<TicketBrowserPage />, `${PATH}?page=50`);
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?page=3`));
      expect(await screen.findByText("griefer #7")).toBeInTheDocument();
      expect(screen.getByRole("navigation", { name: t("common.page", { page: 3, total: 3 }) })).toBeInTheDocument();
    });

    it("drops the page param when stepping back to page 1", async () => {
      mockApi.browseTickets
        .mockResolvedValueOnce(page([], { page: 2, totalPages: 0, total: 0 }))
        .mockResolvedValue(page([]));
      renderAt(<TicketBrowserPage />, `${PATH}?status=open&page=2`);
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?status=open`));
      expect(await screen.findByText(t("tickets.empty"))).toBeInTheDocument();
    });
  });

  describe("states", () => {
    it("shows the total once loaded", async () => {
      mockApi.browseTickets.mockResolvedValue(page([ticket()], { total: 37 }));
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t("tickets.total", { count: 37 }))).toBeInTheDocument();
    });

    it("shows the empty state", async () => {
      mockApi.browseTickets.mockResolvedValue(page([]));
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t("tickets.empty"))).toBeInTheDocument();
    });

    it("shows the error state and retries with the same filters", async () => {
      mockApi.browseTickets.mockRejectedValueOnce(new Error("down"));
      renderAt(<TicketBrowserPage />, `${PATH}?status=closed`);
      const alert = await screen.findByRole("alert");
      mockApi.browseTickets.mockResolvedValueOnce(page([]));
      await userEvent.click(within(alert).getByRole("button", { name: t("common.retry") }));
      expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "closed", page: 1, limit: 15 });
      await screen.findByText(t("tickets.empty"));
    });
  });

  describe("rows", () => {
    it("shows the message of a chat report instead of its raw notes and map link", async () => {
      const chat = { messageId: 41, allianceId: 4, allianceName: "Night Owls", body: "rude words", notes: "" };
      mockApi.browseTickets.mockResolvedValue(page([ticket({ notes: "Alliance chat #41 in alliance #4", chat })]));
      renderAt(<TicketBrowserPage />, PATH);
      const quote = await screen.findByTestId("chat-report");
      expect(quote).toHaveTextContent("rude words");
      expect(quote).not.toHaveTextContent("Reporter's note");
      expect(screen.queryByText("Alliance chat #41 in alliance #4")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: t("moderation.ticket.viewOnMap") })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("moderation.resolve.ignore") })).toBeEnabled();
    });

    it("renders an open ticket with reason, people, map link, notes and inline resolve buttons", async () => {
      mockApi.browseTickets.mockResolvedValue(page([ticket()]));
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t("tickets.status.open"), { selector: "span" })).toBeInTheDocument();
      expect(screen.getByText(BAN_REASON_MESSAGES.griefing)).toBeInTheDocument();
      expect(screen.getByText("griefer #7")).toBeInTheDocument();
      expect(screen.getByText(`${t("tickets.by")} reporter`)).toBeInTheDocument();
      expect(screen.queryByText(/resolved by/)).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: t("moderation.ticket.viewOnMap") })).toHaveAttribute(
        "href",
        "/?lat=50.5&lng=4.25&zoom=15",
      );
      expect(screen.getByText("Drew over the flag")).toHaveClass("whitespace-pre-wrap");
      expect(screen.getByRole("button", { name: t("moderation.resolve.ignore") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("moderation.resolve.timeout") })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("moderation.resolve.ban") })).toBeEnabled();
      expect(screen.queryByText(t("tickets.severe"))).not.toBeInTheDocument();
      expect(screen.queryByText(/px erased/)).not.toBeInTheDocument();
    });

    it.each([
      ["ignore", "tickets.resolution.ignore"],
      ["timeout", "tickets.resolution.timeout"],
      ["ban", "tickets.resolution.ban"],
    ] as const)("renders a closed %s ticket with its resolution badge and no resolve buttons", async (resolution, key) => {
      mockApi.browseTickets.mockResolvedValue(
        page([ticket({ resolution, resolvedAt: "2026-09-02T10:00:00Z", moderator: { userId: 1, name: "modbot" } })]),
      );
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t(key))).toBeInTheDocument();
      expect(screen.getByText(t("tickets.resolvedBy", { name: "modbot" }))).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("moderation.resolve.ignore") })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("moderation.resolve.ban") })).not.toBeInTheDocument();
    });

    it("shows severe, banned and timed-out badges, falling back to zoom 14 and a raw reason", async () => {
      mockApi.browseTickets.mockResolvedValue(
        page([
          ticket({ id: "a", severe: true, zoom: 0, reason: "custom", reportedUser: { userId: 7, name: "g", banned: true, timedOut: true } }),
          ticket({ id: "b", notes: "", reportedUser: { userId: 8, name: "h", banned: false, timedOut: true } }),
        ]),
      );
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t("tickets.severe"))).toBeInTheDocument();
      expect(screen.getByText("custom")).toBeInTheDocument();
      expect(screen.getByText(t("tickets.user.banned"))).toBeInTheDocument();
      expect(screen.getAllByText(t("tickets.user.timedOut"))).toHaveLength(1);
      expect(screen.getAllByRole("link", { name: t("moderation.ticket.viewOnMap") })[0]).toHaveAttribute(
        "href",
        "/?lat=50.5&lng=4.25&zoom=14",
      );
      expect(screen.getAllByText("Drew over the flag")).toHaveLength(1);
    });

    it("shows the erased-pixels block with the appeal countdown only when pixels are binned", async () => {
      mockApi.browseTickets.mockResolvedValue(
        page([
          ticket({ id: "a", pixelsErased: 1234, appealExpiresAt: "2026-09-30T12:00:00Z" }),
          ticket({ id: "b", pixelsErased: 5, appealExpiresAt: null }),
          ticket({ id: "c", pixelsErased: 0, appealExpiresAt: "2026-09-30T12:00:00Z" }),
        ]),
      );
      renderAt(<TicketBrowserPage />, PATH);
      expect(
        await screen.findByText(t("tickets.pixelsErased", { count: (1234).toLocaleString() })),
      ).toBeInTheDocument();
      const left = screen.getByText(t("common.daysLeft", { days: 26 }));
      expect(left).toHaveClass("text-text-muted");
      expect(screen.getAllByRole("button", { name: t("pixelbin.restore") })).toHaveLength(1);
    });

    it("highlights the countdown in danger at 5 days or fewer and clamps it at 0", async () => {
      mockApi.browseTickets.mockResolvedValue(
        page([
          ticket({ id: "a", pixelsErased: 1, appealExpiresAt: "2026-09-08T12:00:00Z" }),
          ticket({ id: "b", pixelsErased: 1, appealExpiresAt: "2026-09-01T12:00:00Z" }),
        ]),
      );
      renderAt(<TicketBrowserPage />, PATH);
      expect(await screen.findByText(t("common.daysLeft", { days: 4 }))).toHaveClass("text-danger");
      expect(screen.getByText(t("common.daysLeft", { days: 0 }))).toHaveClass("text-danger");
    });

    it("shows the pager and writes the chosen page into the URL (replace)", async () => {
      mockApi.browseTickets.mockResolvedValue(page([ticket()], { totalPages: 4 }));
      renderAt(<TicketBrowserPage />, `${PATH}?status=open`);
      await screen.findByText("griefer #7");
      const nav = screen.getByRole("navigation", { name: t("common.page", { page: 1, total: 4 }) });
      await userEvent.click(within(nav).getByText("3"));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?status=open&page=3`));
      await waitFor(() =>
        expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "open", page: 3, limit: 15 }),
      );
    });
  });

  describe("filter selects", () => {
    it("writes the status into the URL and drops the page", async () => {
      mockApi.browseTickets.mockResolvedValue(page([]));
      renderAt(<TicketBrowserPage />, `${PATH}?page=3&reason=bot`);
      await screen.findByText(t("tickets.empty"));
      const trigger = screen.getByRole("combobox", { name: t("tickets.filter.status") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: t("tickets.status.closed") }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?reason=bot&status=closed`));
      await waitFor(() =>
        expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "closed", page: 1, limit: 15, reason: "bot" }),
      );
    });

    it("keeps 'All' in the address, since Open is the default", async () => {
      mockApi.browseTickets.mockResolvedValue(page([]));
      renderAt(<TicketBrowserPage />, `${PATH}?status=closed`);
      await screen.findByText(t("tickets.empty"));
      const trigger = screen.getByRole("combobox", { name: t("tickets.filter.status") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: t("tickets.status.all") }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?status=all`));
    });

    it("writes the reason into the URL and offers the eight staff reasons", async () => {
      mockApi.browseTickets.mockResolvedValue(page([]));
      renderAt(<TicketBrowserPage />, PATH);
      await screen.findByText(t("tickets.empty"));
      const trigger = screen.getByRole("combobox", { name: t("common.reason") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const options = await screen.findAllByRole("option");
      expect(options.map((o) => o.textContent)).toEqual([
        t("tickets.reason.all"),
        BAN_REASON_MESSAGES.griefing,
        BAN_REASON_MESSAGES["inappropriate-content"],
        BAN_REASON_MESSAGES["hate-speech"],
        BAN_REASON_MESSAGES.doxxing,
        BAN_REASON_MESSAGES.bot,
        BAN_REASON_MESSAGES["multi-accounting"],
        BAN_REASON_MESSAGES.copyright,
        BAN_REASON_MESSAGES.other,
      ]);
      fireEvent.click(screen.getByRole("option", { name: BAN_REASON_MESSAGES.doxxing }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${PATH}?reason=doxxing`));
      await waitFor(() =>
        expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "open", page: 1, limit: 15, reason: "doxxing" }),
      );
    });
  });

  describe("resolutions", () => {
    async function mountOpen() {
      mockApi.browseTickets.mockResolvedValue(page([ticket()]));
      renderAt(<TicketBrowserPage />, `${PATH}?status=open`);
      await screen.findByText("griefer #7");
    }

    it("ignore: posts ticketId + status and reloads with the same filters", async () => {
      await mountOpen();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ignore.title"));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(mockApi.setTicketStatus).toHaveBeenCalledWith({ ticketId: "bt-1", status: "ignore" }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("moderation.resolve.success")));
      await waitFor(() => expect(mockApi.browseTickets).toHaveBeenCalledTimes(2));
      expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "open", page: 1, limit: 15 });
      expect(trackPixelOpProgress).not.toHaveBeenCalled();
    });

    it("timeout: names the reported user", async () => {
      await mountOpen();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.timeout") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.timeout.title", { name: "griefer" }));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(mockApi.setTicketStatus).toHaveBeenCalledWith({ ticketId: "bt-1", status: "timeout" }));
    });

    it("ban: posts the picked reason and a fresh opId, then tracks the background wipe", async () => {
      await mountOpen();
      mockApi.setTicketStatus.mockResolvedValue({});
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ban") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("moderation.resolve.confirm.ban.title", { name: "griefer" }));
      const trigger = within(dialog).getByRole("combobox", { name: t("moderation.resolve.banReason") });
      expect(trigger).toHaveTextContent(BAN_REASON_MESSAGES.griefing);
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: BAN_REASON_MESSAGES.bot }));
      await waitFor(() => expect(trigger).toHaveTextContent(BAN_REASON_MESSAGES.bot));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() =>
        expect(mockApi.setTicketStatus).toHaveBeenCalledWith({
          ticketId: "bt-1",
          status: "ban",
          assignedReason: "bot",
          opId: "00000000-0000-4000-8000-000000000002",
        }),
      );
      await waitFor(() =>
        expect(trackPixelOpProgress).toHaveBeenCalledWith(
          t("pixelops.wipe.label"),
          "00000000-0000-4000-8000-000000000002",
          t("pixelops.wipe.banDone"),
        ),
      );
    });

    it("toasts the ApiError message / the generic resolve error and keeps the dialog open", async () => {
      await mountOpen();
      mockApi.setTicketStatus.mockRejectedValueOnce(new ApiError(409, "Already closed"));
      await userEvent.click(screen.getByRole("button", { name: t("moderation.resolve.ignore") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Already closed"));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      mockApi.setTicketStatus.mockRejectedValueOnce(new Error("boom"));
      await userEvent.click(within(dialog).getByRole("button", { name: /^(Ignore|Time out|Ban)$/ }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("moderation.resolve.error")));
      expect(mockApi.browseTickets).toHaveBeenCalledTimes(1);
    });
  });

  describe("restore", () => {
    it("confirms, closes the dialog, restores the reported user's pixels and reloads", async () => {
      mockApi.browseTickets.mockResolvedValue(
        page([ticket({ pixelsErased: 10, appealExpiresAt: "2026-09-30T12:00:00Z" })]),
      );
      mockApi.restoreUserPixels.mockResolvedValue({ restored: 8, skipped: 2, tiles: 1 });
      renderAt(<TicketBrowserPage />, PATH);
      await userEvent.click(await screen.findByRole("button", { name: t("pixelbin.restore") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("pixelbin.restoreAll.confirm.title"));
      expect(dialog).toHaveTextContent(t("pixelbin.restoreAll.confirm.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("pixelbin.restore") }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await waitFor(() => expect(mockApi.restoreUserPixels).toHaveBeenCalledWith(7, "op-test"));
      const [label, , done] = vi.mocked(withPixelOpProgress).mock.calls[0];
      expect(label).toBe(t("pixelops.restore.label"));
      expect(done({ restored: 8, skipped: 2, tiles: 1 })).toBe(
        t("pixelbin.restore.success", { count: 8, skipped: 2 }),
      );
      await waitFor(() => expect(mockApi.browseTickets).toHaveBeenCalledTimes(2));
    });
  });

  describe("live refresh", () => {
    it("reloads in place on a 'ticket' signal, once per burst (audit R-69), and unsubscribes on unmount", async () => {
      mockApi.browseTickets.mockResolvedValue(page([ticket()]));
      const view = renderAt(<TicketBrowserPage />, PATH);
      await screen.findByText("griefer #7");
      expect(liveHandlerCount("ticket")).toBe(1);
      vi.useFakeTimers();
      try {
        act(() => {
          emitLive("ticket");
          emitLive("ticket");
          emitLive("ticket");
        });
        expect(mockApi.browseTickets).toHaveBeenCalledTimes(1);
        act(() => {
          vi.advanceTimersByTime(250);
        });
        expect(mockApi.browseTickets).toHaveBeenCalledTimes(2);
        // The list stays on screen during the refetch (Batch 4, BUG-40).
        expect(screen.queryByText(t("common.loading"))).not.toBeInTheDocument();
        expect(screen.getByText("griefer #7")).toBeInTheDocument();
        // A signal right before unmount never fires after it.
        act(() => emitLive("ticket"));
        view.unmount();
        expect(liveHandlerCount("ticket")).toBe(0);
        vi.advanceTimersByTime(1000);
        expect(mockApi.browseTickets).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores a stale response for the previous filter (Batch 4, BUG-40)", async () => {
      const slowAll = deferred<BrowseTicketsResponse>();
      const fastOpen = deferred<BrowseTicketsResponse>();
      mockApi.browseTickets.mockReturnValueOnce(slowAll.promise).mockReturnValueOnce(fastOpen.promise);
      renderAt(<TicketBrowserPage />, `${PATH}?status=all`);
      const trigger = screen.getByRole("combobox", { name: t("tickets.filter.status") });
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: t("tickets.status.open") }));
      await waitFor(() =>
        expect(mockApi.browseTickets).toHaveBeenLastCalledWith({ status: "open", page: 1, limit: 15 }),
      );
      fastOpen.resolve(
        page([ticket({ id: "open-1", reportedUser: { userId: 1, name: "open-user", banned: false, timedOut: false } })]),
      );
      expect(await screen.findByText("open-user #1")).toBeInTheDocument();
      slowAll.resolve(
        page([
          ticket({
            id: "all-1",
            resolution: "ignore",
            reportedUser: { userId: 2, name: "stale-user", banned: false, timedOut: false },
          }),
        ]),
      );
      await act(async () => {});
      // The stale answer for the previous filter is ignored (Batch 4, BUG-40).
      expect(screen.getByText("open-user #1")).toBeInTheDocument();
      expect(screen.queryByText("stale-user #2")).not.toBeInTheDocument();
      expect(screen.getByTestId("location").textContent).toBe(PATH);
    });

  });
});
