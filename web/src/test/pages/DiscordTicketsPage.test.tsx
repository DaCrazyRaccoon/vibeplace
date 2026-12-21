import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "@/api";
import type { DiscordTicketsPage as Page, DiscordTicketThread } from "@/api/types";
import { saveText } from "@/lib/save-text";
import DiscordTicketsPage from "@/pages/DiscordTicketsPage";
import { emitLive, renderAt, resetLive, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});
vi.mock("@/lib/live", async () => ({ onLive: (await import("./helpers")).onLiveMock }));
vi.mock("@/lib/save-text", () => ({ saveText: vi.fn() }));

const mockApi = api as unknown as MockApi;
const PATH = "/moderation/discord-tickets";
const ticket = {
  id: 12, category: "Bug", site: "vibeplace.art", openerId: "1", openerName: "pixelfan", player: null, status: "open" as const,
  claimedBy: null, closedBy: null, closeReason: null, createdAt: "2026-12-21T10:00:00Z", closedAt: null,
};
const message = {
  id: 1, kind: "opener" as const, author: "pixelfan", body: "it **broke**", files: [], embeds: [], replyTo: null, forwarded: false,
  editedAt: null, deletedAt: null, state: "sent" as const, createdAt: "2026-12-21T10:01:00Z",
};
const page = (over: Partial<Page["tickets"][number]> = {}): Page => ({ tickets: [{ ...ticket, messageCount: 1, waiting: true, ...over }], page: 1, pageSize: 20, total: 1 });
const thread = (messages: DiscordTicketThread["messages"] = [message]): DiscordTicketThread => ({ ticket, answers: [{ label: "What went wrong?", value: "The map" }], messages });

beforeEach(() => {
  resetMockApi(mockApi);
  resetLive();
  vi.mocked(saveText).mockClear();
  mockApi.getDiscordTickets.mockResolvedValue(page());
  mockApi.getDiscordTicket.mockResolvedValue(thread());
});

const openThread = async () => {
  renderAt(<DiscordTicketsPage />, PATH);
  await userEvent.click(await screen.findByRole("button", { name: /Conversation/ }));
  return screen.findByText("broke");
};

describe("DiscordTicketsPage", () => {
  it("lists tickets and opens a conversation with the form and Discord's formatting", async () => {
    expect((await openThread()).tagName).toBe("STRONG");
    expect(screen.getByText("#0012")).toBeInTheDocument();
    expect(screen.getByText("Waiting for staff")).toBeInTheDocument();
    expect(screen.getByText("The map")).toBeInTheDocument();
  });

  it("sends a reply and shows it as on its way", async () => {
    mockApi.replyToDiscordTicket.mockResolvedValue(thread([message, { ...message, id: 2, kind: "web", author: "Raccoon", body: "fixed", state: "pending" }]));
    await openThread();
    await userEvent.type(screen.getByRole("textbox"), " fixed ");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(mockApi.replyToDiscordTicket).toHaveBeenCalledWith(12, { body: "fixed" });
    expect(await screen.findByText("Sending")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("saves a staff note with a picture, and refuses other files", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    mockApi.replyToDiscordTicket.mockResolvedValue(thread());
    await openThread();
    await userEvent.click(screen.getByRole("radio", { name: "Staff note" }));
    const picture = new File(["x"], "map.png", { type: "image/png" });
    await userEvent.upload(screen.getByTestId("ticket-pictures"), [picture, new File(["x"], "a.txt", { type: "text/plain" })], { applyAccept: false });
    expect(screen.getByAltText("map.png")).toBeInTheDocument();
    expect(screen.queryByAltText("a.txt")).toBeNull();
    // The note's picture stays with the note.
    await userEvent.click(screen.getByRole("radio", { name: "Message" }));
    expect(screen.queryByAltText("map.png")).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Staff note" }));
    await userEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(mockApi.replyToDiscordTicket).toHaveBeenCalledWith(12, { body: "", note: true, pictures: [picture] });
    await waitFor(() => expect(screen.queryByAltText("map.png")).toBeNull());
  });

  it("opens the one ticket of a search result", async () => {
    renderAt(<DiscordTicketsPage />, `${PATH}?ticket=12`);
    expect(await screen.findByText("broke")).toBeInTheDocument();
    expect(mockApi.getDiscordTickets).toHaveBeenCalledWith("open", 1, 12);
  });

  it("searches website and Discord tickets at once", async () => {
    mockApi.searchTickets.mockResolvedValue({
      site: [{ id: "t1", reason: "griefing", createdAt: "2026-12-21T10:00:00Z", author: { userId: 1, name: "Ann" }, reportedUser: { userId: 2, name: "Bob" }, resolution: null, snippet: "the grey map" }],
      discord: [{ id: 12, category: "Bug", openerName: "pixelfan", status: "closed", createdAt: "2026-12-21T10:00:00Z", snippet: null }],
      more: false,
    });
    renderAt(<DiscordTicketsPage />, PATH);
    await userEvent.type(await screen.findByRole("searchbox"), "grey");
    expect(await screen.findByRole("link", { name: /Bob/ })).toHaveAttribute("href", "/moderation/tickets?status=all&ticket=t1");
    expect(screen.getByRole("link", { name: /pixelfan/ })).toHaveAttribute("href", "/moderation/discord-tickets?ticket=12");
    expect(mockApi.searchTickets).toHaveBeenCalledExactlyOnceWith("grey");
  });

  it("marks replied, edited, deleted and forwarded messages", async () => {
    mockApi.getDiscordTicket.mockResolvedValue(
      thread([message, { ...message, id: 2, replyTo: { author: "Anna", body: "why?" }, editedAt: "x", forwarded: true }, { ...message, id: 3, deletedAt: "x" }]),
    );
    renderAt(<DiscordTicketsPage />, PATH);
    await userEvent.click(await screen.findByRole("button", { name: /Conversation/ }));
    expect(await screen.findByText("Anna: why?")).toBeInTheDocument();
    for (const label of ["Edited", "Forwarded", "Deleted on Discord"]) expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("a closed ticket has a transcript and no reply field", async () => {
    mockApi.getDiscordTickets.mockResolvedValue(page({ status: "closed", waiting: false, closedBy: "Anna" }));
    mockApi.getDiscordTranscript.mockResolvedValue({ name: "discord-ticket-0012.txt", text: "x" });
    renderAt(<DiscordTicketsPage />, `${PATH}?status=closed`);
    await userEvent.click(await screen.findByRole("button", { name: /Conversation/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Save transcript" }));
    await waitFor(() => expect(saveText).toHaveBeenCalledWith("discord-ticket-0012.txt", "x"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("reloads the list and the open conversation on a live signal", async () => {
    await openThread();
    mockApi.getDiscordTicket.mockResolvedValue(thread([message, { ...message, id: 2, body: "new line" }]));
    emitLive("discord-ticket");
    expect(await screen.findByText("new line", {}, { timeout: 3000 })).toBeInTheDocument();
  });
});
