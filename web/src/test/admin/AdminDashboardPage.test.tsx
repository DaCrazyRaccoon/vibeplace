import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { TicketCountsByReason } from "@/api/types";
import * as liveModule from "@/lib/live";
import AdminDashboardPage from "@/pages/admin/AdminDashboardPage";
import {
  type ApiMock,
  chooseOption,
  deferred,
  flush,
  installRadixPolyfills,
  pending,
  resetApiMock,
} from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/lib/live", () => {
  const handlers = new Map<string, Set<() => void>>();
  return {
    onLive: vi.fn((event: string, handler: () => void) => {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    }),
    __emit(event: string) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler();
    },
    __handlers: handlers,
  };
});

const mockApi = api as unknown as ApiMock;
const live = liveModule as unknown as {
  onLive: ReturnType<typeof vi.fn>;
  __emit: (event: string) => void;
  __handlers: Map<string, Set<() => void>>;
};

const COUNTS: TicketCountsByReason = {
  doxxing: 1,
  inappropriate_content: 2,
  hate_speech: 3,
  bot: 4,
  other: 5,
  griefing: 6,
  total_open_tickets: 21,
};

function primeCounts() {
  mockApi.getAdminOpenTicketsCount.mockResolvedValue({ tickets: 12 });
  mockApi.getAdminSevereOpenTicketsCount.mockResolvedValue({ tickets: 7 });
  mockApi.getPendingAppealCount.mockResolvedValue({ count: 9 });
  mockApi.getDiscordTicketCount.mockResolvedValue({ enabled: true, open: 3 });
  mockApi.countAllTickets.mockResolvedValue(COUNTS);
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/dashboard"]}>
      <AdminDashboardPage />
    </MemoryRouter>,
  );
}

function countCalls() {
  return [
    mockApi.getAdminOpenTicketsCount.mock.calls.length,
    mockApi.getAdminSevereOpenTicketsCount.mock.calls.length,
    mockApi.getPendingAppealCount.mock.calls.length,
    mockApi.countAllTickets.mock.calls.length,
  ];
}

function reasonRow(label: string) {
  return screen.getByRole("row", { name: new RegExp(label) });
}

beforeEach(() => {
  installRadixPolyfills();
  resetApiMock(mockApi);
  vi.clearAllMocks();
  live.__handlers.clear();
  mockApi.getDiscordTicketCount.mockReturnValue(pending());
  // The page loads these four counts on mount; a test that does not prime
  // them keeps them in flight (strict api fake, audit T-17).
  mockApi.getAdminOpenTicketsCount.mockReturnValue(pending());
  mockApi.getAdminSevereOpenTicketsCount.mockReturnValue(pending());
  mockApi.getPendingAppealCount.mockReturnValue(pending());
  mockApi.countAllTickets.mockReturnValue(pending());
  mockApi.getMaintenance.mockReturnValue(pending());
});

describe("AdminDashboardPage counts", () => {
  it("requests the four counts once on mount and shows placeholders while they load", () => {
    renderPage();
    expect(countCalls()).toEqual([1, 1, 1, 1]);
    expect(screen.getAllByText("-").length).toBeGreaterThanOrEqual(3);
  });

  it("fills the tiles and the reason table once the counts arrive", async () => {
    primeCounts();
    renderPage();
    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("9")).toBeInTheDocument();
    expect(screen.queryByText("-")).toBeNull();
    expect(within(reasonRow("Hate speech")).getByText("3")).toBeInTheDocument();
    expect(within(reasonRow("Griefing")).getByText("6")).toBeInTheDocument();
    expect(within(reasonRow("Other")).getByText("5")).toBeInTheDocument();
    expect(within(reasonRow("^Total")).getByText("21")).toBeInTheDocument();
  });

  it("lists the six reason rows in the fixed order", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("21");
    const links = within(screen.getByRole("table")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Griefing",
      "Inappropriate content",
      "Hate speech",
      "Doxxing",
      "Botting",
      "Other",
    ]);
  });

  it("deep-links each reason into the ticket browser with the hyphenated reason", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("21");
    expect(screen.getByRole("link", { name: "Inappropriate content" })).toHaveAttribute(
      "href",
      "/moderation/tickets?status=open&reason=inappropriate-content",
    );
    expect(screen.getByRole("link", { name: "Hate speech" })).toHaveAttribute(
      "href",
      "/moderation/tickets?status=open&reason=hate-speech",
    );
    expect(screen.getByRole("link", { name: "Griefing" })).toHaveAttribute(
      "href",
      "/moderation/tickets?status=open&reason=griefing",
    );
  });

  it("links to the Discord tickets only where the bot is set up", async () => {
    primeCounts();
    const { unmount } = renderPage();
    expect(await screen.findByRole("link", { name: "Discord tickets" })).toHaveAttribute(
      "href",
      "/moderation/discord-tickets",
    );
    unmount();
    mockApi.getDiscordTicketCount.mockResolvedValue({ enabled: false, open: 0 });
    renderPage();
    await screen.findByText("12");
    expect(screen.queryByRole("link", { name: "Discord tickets" })).toBeNull();
  });

  it("links the tiles to the ticket browser, the appeals queue and the recycle bin", () => {
    renderPage();
    expect(screen.getByRole("link", { name: "Open reports" })).toHaveAttribute(
      "href",
      "/moderation/tickets?status=open",
    );
    expect(screen.getByRole("link", { name: "Severe open" })).toHaveAttribute(
      "href",
      "/moderation/tickets?status=open",
    );
    expect(screen.getByRole("link", { name: "Pending appeals" })).toHaveAttribute("href", "/moderation/appeals");
    expect(screen.getByRole("link", { name: "Moderation" })).toHaveAttribute("href", "/moderation");
    expect(screen.getByRole("link", { name: "Pixel recycle bin" })).toHaveAttribute(
      "href",
      "/moderation/recycle-bin",
    );
    expect(screen.getByText("Deleted pixels & restores")).toBeInTheDocument();
  });

  it("renders missing reason keys and a missing total as 0", async () => {
    primeCounts();
    mockApi.countAllTickets.mockResolvedValue({ griefing: 2 } as unknown as TicketCountsByReason);
    renderPage();
    await screen.findByText("12");
    expect(within(reasonRow("Griefing")).getByText("2")).toBeInTheDocument();
    expect(within(reasonRow("Botting")).getByText("0")).toBeInTheDocument();
    expect(within(reasonRow("^Total")).getByText("0")).toBeInTheDocument();
  });

  it("titles the single reason card and its two columns", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("21");
    expect(screen.getByText("Open tickets by reason")).toBeInTheDocument();
    expect(screen.queryByText("Open reports by reason")).toBeNull();
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Ban reason", "Total"]);
    expect(mockApi.countAllReports).not.toHaveBeenCalled();
  });

  it("swallows count failures: placeholders stay, no toast", async () => {
    mockApi.getAdminOpenTicketsCount.mockRejectedValue(new Error("down"));
    mockApi.getAdminSevereOpenTicketsCount.mockRejectedValue(new Error("down"));
    mockApi.getPendingAppealCount.mockRejectedValue(new Error("down"));
    mockApi.countAllTickets.mockRejectedValue(new Error("down"));
    renderPage();
    await flush();
    expect(screen.getAllByText("-").length).toBeGreaterThanOrEqual(3);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("AdminDashboardPage live refresh", () => {
  it("subscribes to the ticket and appeal signals", () => {
    renderPage();
    const events = live.onLive.mock.calls.map((call) => call[0]);
    expect([...events].sort()).toEqual(["appeal", "discord-ticket", "ticket"]);
  });

  it("refetches the three ticket counts once per burst of ticket signals (Batch 4, P24/F5-5)", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("12");
    vi.useFakeTimers();
    try {
      act(() => live.__emit("ticket"));
      expect(countCalls()).toEqual([1, 1, 1, 1]);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(countCalls()).toEqual([2, 2, 1, 2]);
      act(() => {
        live.__emit("ticket");
        live.__emit("ticket");
        live.__emit("ticket");
      });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(countCalls()).toEqual([3, 3, 1, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refetches only the appeal count on an appeal signal (Batch 4, P24/F5-5)", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("12");
    vi.useFakeTimers();
    try {
      act(() => live.__emit("appeal"));
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(countCalls()).toEqual([1, 1, 2, 1]);
    } finally {
      vi.useRealTimers();
    }
  });


  it("shows the refreshed numbers after a signal", async () => {
    primeCounts();
    renderPage();
    await screen.findByText("12");
    mockApi.getAdminOpenTicketsCount.mockResolvedValue({ tickets: 13 });
    act(() => live.__emit("ticket"));
    expect(await screen.findByText("13")).toBeInTheDocument();
  });

  it("unsubscribes on unmount", async () => {
    primeCounts();
    const { unmount } = renderPage();
    await screen.findByText("12");
    unmount();
    expect(live.__handlers.get("ticket")?.size ?? 0).toBe(0);
    expect(live.__handlers.get("appeal")?.size ?? 0).toBe(0);
    live.__emit("ticket");
    expect(countCalls()).toEqual([1, 1, 1, 1]);
  });
});

describe("NotificationComposer", () => {
  function fill(title: string, message: string) {
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: title } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: message } });
  }
  // The composer's own button (the first "Send"; the confirm dialog, when open, portals after it).
  const sendButton = () => screen.getAllByRole("button", { name: "Send", hidden: true })[0];
  /** A broadcast to all players waits for this confirmation (audit B-46). */
  async function confirmBroadcast() {
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Send this notification to every player?");
    // The click starts the request: an answer that is already there lands
    // inside this act scope, not after the helper returns.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    });
  }

  it("keeps Send disabled until both title and message have non-blank text", () => {
    renderPage();
    expect(sendButton()).toBeDisabled();
    fill("Hello", "");
    expect(sendButton()).toBeDisabled();
    fill("Hello", "   ");
    expect(sendButton()).toBeDisabled();
    fill("   ", "World");
    expect(sendButton()).toBeDisabled();
    fill("Hello", "World");
    expect(sendButton()).toBeEnabled();
  });

  it("broadcasts to everyone by default with trimmed text, then clears the form", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    fill("  Hi  ", "  There  ");
    fireEvent.click(sendButton());
    // B-46: nothing goes out before the confirmation.
    expect(mockApi.sendAdminNotification).not.toHaveBeenCalled();
    await confirmBroadcast();
    expect(mockApi.sendAdminNotification).toHaveBeenCalledTimes(1);
    expect(mockApi.sendAdminNotification).toHaveBeenCalledWith({
      target: "all",
      icon: "info",
      title: "Hi",
      message: "There",
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Broadcast sent to all players."));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByLabelText("Title")).toHaveValue("");
    expect(screen.getByLabelText("Message")).toHaveValue("");
  });

  it("B-46: the broadcast confirmation names the title, and Cancel sends nothing", async () => {
    renderPage();
    fill("Maintenance tonight", "Back at 22:00");
    fireEvent.click(sendButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Maintenance tonight");
    expect(dialog).toHaveTextContent("every account");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.sendAdminNotification).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toHaveValue("Maintenance tonight");
  });

  it("B-46: a notification to one player needs no confirmation", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    await chooseOption(screen.getByRole("combobox", { name: "Send to" }), "One player");
    fireEvent.change(screen.getByLabelText("User ID"), { target: { value: "42" } });
    fill("Hi", "There");
    fireEvent.click(sendButton());
    expect(mockApi.sendAdminNotification).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue(""));
  });

  it("targets one player after choosing the user target", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    expect(screen.queryByLabelText("User ID")).toBeNull();
    await chooseOption(screen.getByRole("combobox", { name: "Send to" }), "One player");
    fireEvent.change(screen.getByLabelText("User ID"), { target: { value: "42" } });
    fill("Hi", "There");
    fireEvent.click(sendButton());
    expect(mockApi.sendAdminNotification).toHaveBeenCalledWith({
      target: "user",
      userId: 42,
      icon: "info",
      title: "Hi",
      message: "There",
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Notification sent"));
  });

  it("keeps the target, user id and icon after a successful send — only title and message clear", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    await chooseOption(screen.getByRole("combobox", { name: "Send to" }), "One player");
    await chooseOption(screen.getByRole("combobox", { name: "Icon" }), "Warning");
    fireEvent.change(screen.getByLabelText("User ID"), { target: { value: "42" } });
    fill("Hi", "There");
    fireEvent.click(sendButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Notification sent"));
    expect(screen.getByLabelText("User ID")).toHaveValue("42");
    expect(screen.getByRole("combobox", { name: "Send to" })).toHaveTextContent("One player");
    expect(screen.getByRole("combobox", { name: "Icon" })).toHaveTextContent("Warning");
    expect(screen.getByLabelText("Title")).toHaveValue("");
    expect(screen.getByLabelText("Message")).toHaveValue("");
  });

  it("rejects a blank, zero, negative or non-numeric user id without calling the api", async () => {
    renderPage();
    await chooseOption(screen.getByRole("combobox", { name: "Send to" }), "One player");
    fill("Hi", "There");
    for (const bad of ["", "0", "-3", "abc"]) {
      fireEvent.change(screen.getByLabelText("User ID"), { target: { value: bad } });
      fireEvent.click(sendButton());
    }
    expect(mockApi.sendAdminNotification).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(4);
    expect(toast.error).toHaveBeenCalledWith("Enter a valid user ID.");
  });

  it("T-7 (fixed in Batch 7): rejects a mixed user id such as '4x' instead of sending to user 4", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    await chooseOption(screen.getByRole("combobox", { name: "Send to" }), "One player");
    fireEvent.change(screen.getByLabelText("User ID"), { target: { value: "4x" } });
    fill("Hi", "There");
    fireEvent.click(sendButton());
    expect(mockApi.sendAdminNotification).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Enter a valid user ID.");
  });

  it("sends the chosen icon preset", async () => {
    mockApi.sendAdminNotification.mockResolvedValue({ success: true });
    renderPage();
    await chooseOption(screen.getByRole("combobox", { name: "Icon" }), "Gift");
    fill("Hi", "There");
    fireEvent.click(sendButton());
    await confirmBroadcast();
    expect(mockApi.sendAdminNotification).toHaveBeenCalledWith(expect.objectContaining({ icon: "gift" }));
  });

  it("offers the five icon presets (no event icon)", async () => {
    renderPage();
    const trigger = screen.getByRole("combobox", { name: "Icon" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Info",
      "Warning",
      "Maintenance",
      "Moderation",
      "Gift",
    ]);
  });

  it("shows the ApiError message on failure and keeps the draft", async () => {
    mockApi.sendAdminNotification.mockRejectedValue(new ApiError(400, "Boom"));
    renderPage();
    fill("Hi", "There");
    fireEvent.click(sendButton());
    await confirmBroadcast();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Boom"));
    expect(screen.getByLabelText("Title")).toHaveValue("Hi");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows the generic error for non-Api failures", async () => {
    mockApi.sendAdminNotification.mockRejectedValue(new Error("net"));
    renderPage();
    fill("Hi", "There");
    fireEvent.click(sendButton());
    await confirmBroadcast();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"));
  });

  it("disables Send while the request is in flight", async () => {
    const pending = deferred<{ success: true }>();
    mockApi.sendAdminNotification.mockReturnValue(pending.promise);
    renderPage();
    fill("Hi", "There");
    fireEvent.click(sendButton());
    await confirmBroadcast();
    expect(sendButton()).toBeDisabled();
    pending.resolve({ success: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The form was cleared, so the button stays disabled for the empty draft.
    expect(sendButton()).toBeDisabled();
    fill("Again", "Yes");
    expect(sendButton()).toBeEnabled();
  });
});

describe("AdminDashboardPage maintenance banner", () => {
  const OFF = { on: false, message: null, endsAt: null, updatedAt: null };
  const ON = { on: true, message: "Back soon", endsAt: "2026-12-12T10:00:00.000Z", updatedAt: "2026-12-11T10:00:00.000Z" };
  const toggle = () => screen.getByRole("switch", { name: "Show the banner" });

  it("keeps the switch disabled until the state is known, then shows it", async () => {
    const state = deferred<typeof OFF>();
    mockApi.getMaintenance.mockReturnValue(state.promise);
    renderPage();
    expect(toggle()).toBeDisabled();
    await act(async () => state.resolve(OFF));
    expect(toggle()).toBeEnabled();
    expect(toggle()).toHaveAttribute("aria-checked", "false");
  });

  it("switches the banner on with the typed text", async () => {
    mockApi.getMaintenance.mockResolvedValue(OFF);
    mockApi.setMaintenance.mockResolvedValue({ ...ON, endsAt: null });
    renderPage();
    await waitFor(() => expect(toggle()).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Text (optional)"), { target: { value: " Back soon " } });
    fireEvent.click(toggle());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The banner is on."));
    expect(mockApi.setMaintenance).toHaveBeenCalledWith({ on: true, message: "Back soon" });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("offers the text update only after a change, and keeps the expected end", async () => {
    mockApi.getMaintenance.mockResolvedValue(ON);
    mockApi.setMaintenance.mockResolvedValue({ ...ON, message: "Ten more minutes" });
    renderPage();
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByRole("button", { name: "Update text" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Text (optional)"), { target: { value: "Ten more minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Update text" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Banner text updated"));
    expect(mockApi.setMaintenance).toHaveBeenCalledWith({ on: true, message: "Ten more minutes", endsAt: ON.endsAt });
    expect(screen.queryByRole("button", { name: "Update text" })).toBeNull();
  });

  it("switches it off, and shows the server's refusal", async () => {
    mockApi.getMaintenance.mockResolvedValue(ON);
    mockApi.setMaintenance.mockRejectedValueOnce(new ApiError(403, "Forbidden"));
    renderPage();
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(toggle());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Forbidden"));
    expect(toggle()).toHaveAttribute("aria-checked", "true");

    mockApi.setMaintenance.mockResolvedValue({ ...OFF, updatedAt: "2026-12-11T12:00:00.000Z" });
    await waitFor(() => expect(toggle()).toBeEnabled());
    fireEvent.click(toggle());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The banner is off."));
    expect(mockApi.setMaintenance).toHaveBeenLastCalledWith({ on: false, message: "Back soon" });
    expect(toggle()).toHaveAttribute("aria-checked", "false");
  });
});
