import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { MyReport, TicketMessage } from "@/api/types";
import { ReportConversation } from "@/components/ReportConversation";
import { TicketConversation } from "@/components/staff/TicketConversation";
import { UserReportsList } from "@/components/staff/UserReportsList";
import { saveText } from "@/lib/save-text";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());
vi.mock("@/lib/save-text", () => ({ saveText: vi.fn() }));

const message = (over: Partial<TicketMessage> = {}): TicketMessage => ({
  id: 1, kind: "player", body: "it was him", createdAt: "2026-12-21T10:00:00Z", author: { userId: 9, name: "Reporter" }, ...over,
});
const props = { ticketId: "t1", reporterName: "Reporter", open: true, messageCount: 1, waiting: true, claimedBy: null, onChanged: vi.fn() };

beforeEach(() => {
  resetStores();
  resetApiMock();
  props.onChanged.mockClear();
  signIn(makeUser({ id: 3, role: "moderator" }));
  apiMock.getTicketThread.mockResolvedValue({ messages: [message()], claimedBy: null, imageUrl: "", evidence: undefined } as never);
});

const openIt = async () => {
  render(<TicketConversation {...props} />);
  await userEvent.click(screen.getByRole("button", { name: /Conversation/ }));
  await screen.findByText("it was him");
};

describe("TicketConversation", () => {
  it("sends a message to the reporter", async () => {
    apiMock.sendTicketMessage.mockResolvedValue({ messages: [message(), message({ id: 2, kind: "staff", body: "thanks" })] });
    await openIt();
    await userEvent.type(screen.getByRole("textbox"), "thanks");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(apiMock.sendTicketMessage).toHaveBeenCalledWith("t1", { body: "thanks" });
    expect(await screen.findByText("thanks")).toBeInTheDocument();
    expect(props.onChanged).toHaveBeenCalled();
  });

  it("keeps a staff note apart from messages", async () => {
    apiMock.sendTicketMessage.mockResolvedValue({ messages: [message()] });
    await openIt();
    await userEvent.click(screen.getByRole("radio", { name: "Staff note" }));
    await userEvent.type(screen.getByRole("textbox"), "watch him");
    await userEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(apiMock.sendTicketMessage).toHaveBeenCalledWith("t1", { body: "watch him", note: true });
  });

  it("keeps a staff note out of the messages to players", async () => {
    await openIt();
    await userEvent.click(screen.getByRole("radio", { name: "Staff note" }));
    await userEvent.type(screen.getByRole("textbox"), "private");
    await userEvent.click(screen.getByRole("radio", { name: "Reported player" }));
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.click(screen.getByRole("radio", { name: "Staff note" }));
    expect(screen.getByRole("textbox")).toHaveValue("private");
  });

  it("messages the reported player", async () => {
    apiMock.sendTicketMessage.mockResolvedValue({ messages: [message({ id: 2, kind: "warning", body: "stop that" })] });
    await openIt();
    await userEvent.click(screen.getByRole("radio", { name: "Reported player" }));
    await userEvent.type(screen.getByRole("textbox"), "stop that");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(apiMock.sendTicketMessage).toHaveBeenCalledWith("t1", { body: "stop that", to: "reported" });
    expect(await screen.findByText("Staff, to the reported player")).toBeInTheDocument();
  });

  it("claims a ticket and saves its transcript", async () => {
    apiMock.claimTicket.mockResolvedValue({} as never);
    apiMock.getTicketTranscript.mockResolvedValue({ name: "ticket-t1.txt", text: "x" });
    await openIt();
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(apiMock.claimTicket).toHaveBeenCalledWith("t1", true);
    await userEvent.click(await screen.findByRole("button", { name: "Save transcript" }));
    await waitFor(() => expect(saveText).toHaveBeenCalledWith("ticket-t1.txt", "x"));
  });
});

describe("UserReportsList", () => {
  it("lists the reports of both sides and links to the tickets", async () => {
    const report = { id: "t1", reason: "griefing", resolution: "ban" as const, createdAt: "2026-12-20T10:00:00Z", other: { userId: 9, name: "Reporter" } };
    apiMock.getUserReports.mockResolvedValue({ about: { total: 12, reports: [report] }, filed: { total: 0, reports: [] } });
    render(
      <MemoryRouter>
        <UserReportsList userId={7} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Reports about this player (12)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /from Reporter/ })).toHaveAttribute("href", "/moderation/tickets?status=all&ticket=t1");
    expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute("href", "/moderation/tickets?status=all&reported=7");
    expect(screen.getByText("None")).toBeInTheDocument();
  });
});

describe("ReportConversation", () => {
  const report = { id: "r1", createdAt: "2026-12-20T10:00:00Z", reportedUserId: 7, reportedName: "griefer", reason: "griefing", status: "review", messages: [{ id: 1, from: "staff", body: "where?", createdAt: "2026-12-21T10:00:00Z" }], canAnswer: true } as unknown as MyReport;

  it("lets the player answer staff", async () => {
    apiMock.answerReport.mockResolvedValue({ messages: report.messages, canAnswer: true } as never);
    const onSent = vi.fn();
    render(<ReportConversation report={report} onSent={onSent} />);
    expect(screen.getByText("where?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reply" }));
    await userEvent.type(screen.getByRole("textbox"), "there");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(apiMock.answerReport).toHaveBeenCalledWith("r1", "there");
    await waitFor(() => expect(onSent).toHaveBeenCalled());
  });
});
