/**
 * Group A parts of the alliance dialog (AllianceSocial.tsx) and the public
 * alliance page: chat, activity, contributions, level, join requests,
 * invite limits.
 */
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { AllianceDialog } from "@/components/map/AllianceDialog";
import {
  AllianceActivity,
  AllianceChat,
  AllianceContributionTable,
  AllianceInviteControls,
  AllianceLevelCard,
  AllianceRequests,
  activityText,
} from "@/components/map/AllianceSocial";
import { useMapUi } from "@/components/map/map-ui-store";
import AlliancePage from "@/pages/AlliancePage";
import { ApiError, type Alliance, type AllianceChatMessage, type PublicAlliance } from "@/api";
import { translate } from "@/i18n";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { resetMapContext } from "./helpers/map-mock";
import { resetStores, signIn } from "./helpers/stores";
import { emitLive, resetLiveMock, toastMock } from "./helpers/ui-mocks";
import { goTo } from "./helpers/alliance";
import { resetChatUnread } from "@/components/map/alliance-chat-unread";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());

installPointerPolyfills();

const NOW = "2026-06-01T00:00:00.000Z";
const message = (id: number, userId: number, body: string): AllianceChatMessage => ({ id, userId, name: userId === 2 ? "Me" : "Other", body, createdAt: NOW });

const ALLIANCE: Alliance = {
  id: 4,
  name: "Night Owls",
  description: "",
  hq: null,
  members: 3,
  pixelsPainted: 30_000,
  role: "member",
  createdAt: NOW,
  updatedAt: NOW,
  treasury: 0,
  hqPublic: false,
  avatarHash: null,
  bannerHash: null,
  costs: { avatar: 4750, banner: 9500, hqShow: 9500, hqMove: 4750 },
  baseCosts: { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 },
  hqBonus: { radius: 500, pixelsPerDroplet: 20 },
  level: 2,
  levelStart: 10_000,
  nextLevelAt: 50_000,
  discountPercent: 5,
  levels: [
    { level: 1, pixels: 0, discountPercent: 0 },
    { level: 2, pixels: 10_000, discountPercent: 5 },
    { level: 3, pixels: 50_000, discountPercent: 10 },
  ],
  acceptRequests: true,
  chatLatestId: 7,
};

const inRouter = (ui: ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetMapContext();
  resetLiveMock();
  resetChatUnread();
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  signIn(makeUser({ id: 2, allianceId: 4 }));
});

describe("alliance chat", () => {
  it("lists messages oldest first, marks mine, links the others to their profile", async () => {
    const onSeen = vi.fn();
    apiMock.getAllianceChat.mockResolvedValue({ messages: [message(5, 3, "hello"), message(7, 2, "hi <b>")], hasMore: false, canModerate: false });
    inRouter(<AllianceChat myId={2} onSeen={onSeen} />);
    const log = await screen.findByRole("log", { name: "Messages" });
    const rows = await within(log).findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("hello");
    expect(within(rows[0]!).getByRole("link", { name: "Other" })).toHaveAttribute("href", "/u/3");
    expect(rows[1]).toHaveAttribute("data-mine", "true");
    expect(rows[1]).toHaveTextContent("You");
    // Shown as typed, never as markup.
    expect(rows[1]).toHaveTextContent("hi <b>");
    // A member deletes only their own message, and reports only one of someone else.
    expect(within(rows[0]!).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Report message from Other"]);
    expect(within(rows[1]!).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Delete message from You"]);
    // 44 px on a phone, and not on hover only.
    expect(within(rows[0]!).getByRole("button")).toHaveClass("max-sm:size-11");
    await waitFor(() => expect(onSeen).toHaveBeenCalledWith(7));
  });

  it("sends on Enter, clears the field and adds the message", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [], hasMore: false, canModerate: false });
    apiMock.postAllianceChat.mockResolvedValue({ message: message(9, 2, "go left") });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    expect(await screen.findByText("No messages yet")).toBeInTheDocument();
    const field = screen.getByLabelText("Message to the alliance");
    expect(field).toHaveAttribute("maxlength", "300");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(field, "  go left {Enter}");
    await waitFor(() => expect(apiMock.postAllianceChat).toHaveBeenCalledWith("go left"));
    expect(await screen.findByText("go left")).toBeInTheDocument();
    expect(field).toHaveValue("");
  });

  it("says why a message was not sent and keeps the text", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [], hasMore: false, canModerate: false });
    apiMock.postAllianceChat.mockRejectedValueOnce(new ApiError(429, "Too Many Requests", {}));
    apiMock.postAllianceChat.mockRejectedValueOnce(new ApiError(400, "Message contains words that are not allowed", {}));
    apiMock.postAllianceChat.mockRejectedValueOnce(new ApiError(403, "Suspended accounts cannot post in the chat", {}));
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    const field = await screen.findByLabelText("Message to the alliance");
    await user.type(field, "x{Enter}");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Too many messages. Wait a few seconds."));
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Message not sent. Change the wording."));
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Suspended accounts cannot post."));
    expect(field).toHaveValue("x");
  });

  it("lets a leader delete any message after a question", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [message(5, 3, "spam")], hasMore: false, canModerate: true });
    apiMock.deleteAllianceChatMessage.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    // Two actions on a message of someone else: one button opens both.
    await user.click(await screen.findByRole("button", { name: "Actions for message from Other" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Report", "Delete"]);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete this message?");
    expect(apiMock.deleteAllianceChatMessage).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(apiMock.deleteAllianceChatMessage).toHaveBeenCalledWith(5));
    await waitFor(() => expect(within(screen.getByRole("log")).queryByText("spam")).toBeNull());
  });

  it("opens the report dialog with the message, and marks the message once it is reported", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [message(5, 3, "rude words"), message(6, 3, "fine")], hasMore: false, canModerate: false });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    await user.click((await screen.findAllByRole("button", { name: "Report message from Other" }))[0]!);
    const target = useMapUi.getState().chatReportTarget;
    expect(target).toMatchObject({ messageId: 5, authorName: "Other", body: "rude words" });
    act(() => target!.onReported());
    const rows = within(screen.getByRole("log")).getAllByRole("listitem");
    // Said in the message, and no second report offered.
    expect(within(rows[0]!).getByTestId("chat-reported")).toHaveTextContent("Reported");
    expect(within(rows[0]!).queryByRole("button")).toBeNull();
    expect(within(rows[1]!).getByRole("button", { name: "Report message from Other" })).toBeInTheDocument();
  });

  it("shows a message the server says I reported as reported; a leader's menu has no second report", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [{ ...message(5, 3, "rude words"), reported: true }], hasMore: false, canModerate: true });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    expect(await screen.findByTestId("chat-reported")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Actions for message from Other" }));
    expect(screen.getByRole("menuitem", { name: "Reported" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Delete" })).not.toHaveAttribute("aria-disabled");
    await user.keyboard("{Escape}");
  });

  it("loads earlier messages on demand and new ones on the live signal", async () => {
    apiMock.getAllianceChat.mockResolvedValueOnce({ messages: [message(60, 3, "newer")], hasMore: true, canModerate: false });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    apiMock.getAllianceChat.mockResolvedValueOnce({ messages: [message(10, 3, "older")], hasMore: false, canModerate: false });
    await user.click(await screen.findByRole("button", { name: "Earlier messages" }));
    await waitFor(() => expect(apiMock.getAllianceChat).toHaveBeenLastCalledWith(60));
    expect(await screen.findByText("older")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Earlier messages" })).toBeNull();

    apiMock.getAllianceChat.mockResolvedValueOnce({ messages: [message(60, 3, "newer"), message(61, 3, "live one")], hasMore: true, canModerate: false });
    act(() => emitLive("alliance-chat"));
    expect(await screen.findByText("live one")).toBeInTheDocument();
    const texts = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain("older");
    expect(texts[1]).toContain("newer");
    expect(texts[2]).toContain("live one");
  });

  it("does not pull a reader who scrolled up back down: it offers the new messages", async () => {
    apiMock.getAllianceChat.mockResolvedValueOnce({ messages: [message(5, 3, "first")], hasMore: false, canModerate: false });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    const log = await screen.findByRole("log");
    await screen.findByText("first");
    // jsdom has no layout: say the list is 1000 px tall and the reader is at the top.
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 200 });
    log.scrollTop = 0;
    act(() => {
      log.dispatchEvent(new Event("scroll"));
    });
    apiMock.getAllianceChat.mockResolvedValueOnce({ messages: [message(5, 3, "first"), message(6, 3, "second")], hasMore: false, canModerate: false });
    act(() => emitLive("alliance-chat"));
    await screen.findByText("second");
    expect(log.scrollTop).toBe(0);
    await user.click(await screen.findByRole("button", { name: "New messages" }));
    expect(log.scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  });

  it("offers a retry when the chat cannot be loaded", async () => {
    apiMock.getAllianceChat.mockRejectedValueOnce(new Error("down"));
    apiMock.getAllianceChat.mockResolvedValue({ messages: [message(5, 3, "back")], hasMore: false, canModerate: false });
    const user = userEvent.setup();
    inRouter(<AllianceChat myId={2} onSeen={() => {}} />);
    expect(await screen.findByText("Couldn't load the chat.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("back")).toBeInTheDocument();
  });
});

describe("alliance dialog tabs of group A", () => {
  beforeEach(() => {
    apiMock.getAllianceLeaderboard.mockResolvedValue([]);
    apiMock.getAllianceProgress.mockResolvedValue({ achievements: [], missions: [] });
    apiMock.getAllianceChat.mockResolvedValue({ messages: [message(7, 3, "hello")], hasMore: false, canModerate: false });
  });

  const open = () => {
    useMapUi.setState({ allianceOpen: true });
    return inRouter(<AllianceDialog />);
  };

  it("shows a dot on Chat until the newest message was shown here", async () => {
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
    const user = userEvent.setup();
    open();
    const tab = await screen.findByRole("tab", { name: "Chat, new messages" });
    expect(within(tab).getByTestId("chat-unread")).toBeInTheDocument();
    await user.click(tab);
    await screen.findByText("hello");
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.getByRole("tab", { name: "Chat" })).toBeInTheDocument();
    expect(screen.queryByTestId("chat-unread")).toBeNull();

    // A message while another tab is open: the alliance view is read again.
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, chatLatestId: 8 });
    act(() => emitLive("alliance-chat"));
    expect(await screen.findByRole("tab", { name: "Chat, new messages" })).toBeInTheDocument();
  });

  it("shows the level in the header and links the name to the public page", async () => {
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
    open();
    const name = await screen.findByRole("link", { name: "Night Owls" });
    expect(name).toHaveAttribute("href", "/alliance/4");
    // Beside the name, above the sections.
    expect(within(name.closest("div")!).getByText("Level 2")).toBeInTheDocument();
  });

  it("counts the open join requests on the leader's Members tab and on the roster inside it", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", requests: 2 });
    const user = userEvent.setup();
    open();
    const tab = await screen.findByRole("tab", { name: "Members, 2 open" });
    expect(within(tab).getByTestId("requests-open")).toHaveTextContent("2");
    await user.click(tab);
    const roster = await screen.findByRole("radio", { name: "Roster, 2 open" });
    expect(within(roster).getByTestId("roster-requests-open")).toHaveTextContent("2");
  });

  it("a member sees no count: the requests are the leaders' to answer", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, requests: 2 });
    open();
    expect(await screen.findByRole("tab", { name: "Members" })).toBeInTheDocument();
    expect(screen.queryByTestId("requests-open")).toBeNull();
  });

  it("has the contribution table and the activity feed in Members, beside the ranking", async () => {
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
    apiMock.getAllianceContributions.mockResolvedValue({ sort: "week", members: [] });
    apiMock.getAllianceActivity.mockResolvedValue({ entries: [], hasMore: false });
    const user = userEvent.setup();
    open();
    await goTo(user, "contributions");
    await waitFor(() => expect(apiMock.getAllianceContributions).toHaveBeenCalledWith("week"));
    expect(await screen.findByText("No members")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Activity" }));
    expect(await screen.findByText("Nothing happened yet")).toBeInTheDocument();
    // The view is kept while another section is open.
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await user.click(screen.getByRole("tab", { name: "Members" }));
    expect(screen.getByRole("radio", { name: "Activity" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("activity feed", () => {
  it("writes one sentence per entry and loads more on demand", async () => {
    const entry = (id: number, kind: string, extra: object = {}) => ({ id, kind, userId: 3, name: "Other", data: {}, createdAt: NOW, ...extra });
    apiMock.getAllianceActivity.mockResolvedValueOnce({
      entries: [
        entry(9, "removed", { byId: 2, byName: "Me" }),
        entry(8, "treasury", { data: { kind: "avatar", amount: 4500 } }),
        entry(7, "level", { userId: null, name: null, data: { level: 3 } }),
        entry(6, "template-set", { data: { name: "Owl banner" } }),
        entry(5, "claim", { data: { key: "daily-2k", reward: 250 } }),
        entry(4, "something-new"),
      ],
      hasMore: true,
    });
    apiMock.getAllianceActivity.mockResolvedValueOnce({ entries: [entry(3, "join")], hasMore: false });
    const user = userEvent.setup();
    inRouter(<AllianceActivity />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("span[dir]")!.textContent)).toEqual([
      "Me removed Other.",
      "Other spent 4,500 droplets: Avatar.",
      "The alliance reached level 3.",
      "Other set the template Owl banner.",
      "Other claimed 250 droplets.",
      "The alliance changed.",
    ]);
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(apiMock.getAllianceActivity).toHaveBeenLastCalledWith(4));
    expect(await screen.findByText("Other joined.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("has a sentence for every kind the server writes", () => {
    const kinds = ["join", "leave", "removed", "restored", "promoted", "claim", "level", "template-set", "template-removed", "request-approved", "treasury"];
    const texts = kinds.map((kind) => activityText({ id: 1, kind, userId: 3, name: "A", byName: "B", data: {}, createdAt: NOW }, translate));
    expect(new Set(texts).size).toBe(kinds.length);
    expect(texts).not.toContain("The alliance changed.");
  });

  it("shows an empty and an error state", async () => {
    apiMock.getAllianceActivity.mockRejectedValueOnce(new Error("down"));
    apiMock.getAllianceActivity.mockResolvedValue({ entries: [], hasMore: false });
    const user = userEvent.setup();
    inRouter(<AllianceActivity />);
    expect(await screen.findByText("Couldn't load the activity.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Nothing happened yet")).toBeInTheDocument();
  });
});

describe("contribution table", () => {
  it("lists members with role, join date, week pixels and gifts, and sorts on the server", async () => {
    const members = [
      { userId: 3, name: "Other", role: "admin" as const, joinedAt: "2026-03-05T12:00:00.000Z", weekPixels: 1200, donated: 50 },
      { userId: 2, name: "Me", role: "member" as const, joinedAt: null, weekPixels: 10, donated: 900 },
    ];
    apiMock.getAllianceContributions.mockImplementation((sort: "week" | "donated") =>
      Promise.resolve({ sort, members: sort === "week" ? members : [...members].reverse() }),
    );
    const user = userEvent.setup();
    inRouter(<AllianceContributionTable myId={2} />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Other");
    expect(rows[0]).toHaveTextContent("Leader");
    expect(rows[0]).toHaveTextContent("1,200 px this week");
    expect(rows[0]).toHaveTextContent("50 donated");
    expect(rows[0]).toHaveTextContent(/Joined .*2026/);
    expect(within(rows[0]!).getByRole("link", { name: "Other" })).toHaveAttribute("href", "/u/3");
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("radio", { name: "Donated" }));
    await waitFor(() => expect(apiMock.getAllianceContributions).toHaveBeenLastCalledWith("donated"));
    await waitFor(() => expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Me"));
  });
});

describe("level card", () => {
  it("shows the level, the way to the next one and what every level gives", () => {
    render(<AllianceLevelCard alliance={ALLIANCE} />);
    // One row: the level, the progress and what the next level gives. The table waits behind it.
    const row = screen.getByRole("button", { name: "Level 2, 30,000 of 50,000 pixels, Next: 10% off treasury prices" });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).toHaveTextContent("Level 230,000 of 50,000 pixelsNext: 10% off treasury prices");
    expect(row.closest("h3")).not.toBeNull();
    expect(screen.getByRole("progressbar", { name: "Progress to level 3" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByText("Level perks")).toBeNull();

    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(row.getAttribute("aria-controls")!)).toContainElement(screen.getByText("Level perks"));
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["Level 1No discount0 pixels", "Level 25% off treasury pricesCurrent", "Level 310% off treasury prices50,000 pixels"]);
    expect(rows[1]).toHaveAttribute("aria-current", "true");

    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("writes large numbers short in the row, with the exact ones as its title", () => {
    render(<AllianceLevelCard alliance={{ ...ALLIANCE, pixelsPainted: 1_234_567, levelStart: 1_000_000, nextLevelAt: 2_000_000 }} />);
    const compact = (value: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
    expect(screen.getByText(`${compact(1_234_567)} of ${compact(2_000_000)} pixels`)).toHaveAttribute(
      "title",
      `${(1_234_567).toLocaleString()} of ${(2_000_000).toLocaleString()} pixels`,
    );
  });

  it("has no bar at the last level and nothing at all for an older server", () => {
    const { rerender, container } = render(<AllianceLevelCard alliance={{ ...ALLIANCE, level: 3, levelStart: 50_000, nextLevelAt: null, pixelsPainted: 80_000 }} />);
    expect(screen.getByText("Highest level")).toBeInTheDocument();
    expect(screen.queryByText(/^Next:/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    rerender(<AllianceLevelCard alliance={{ ...ALLIANCE, level: undefined }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("join requests of a leader", () => {
  const VIEW = {
    acceptRequests: true,
    requests: [{ userId: 9, name: "Newbie", pixelsPainted: 1500, message: "let me in", createdAt: NOW }],
  };

  it("approves and declines, and tells the dialog to read the alliance again", async () => {
    const onChanged = vi.fn();
    apiMock.getAllianceJoinRequests.mockResolvedValue(VIEW);
    apiMock.approveAllianceJoinRequest.mockResolvedValue({ success: true });
    apiMock.declineAllianceJoinRequest.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    inRouter(<AllianceRequests onChanged={onChanged} />);
    const row = await screen.findByRole("listitem");
    expect(row).toHaveTextContent("let me in");
    expect(row).toHaveTextContent("1,500 px");
    expect(within(row).getByRole("link", { name: "Newbie" })).toHaveAttribute("href", "/u/9");
    await user.click(screen.getByRole("button", { name: "Approve Newbie" }));
    await waitFor(() => expect(apiMock.approveAllianceJoinRequest).toHaveBeenCalledWith(9));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Newbie joined."));
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Decline Newbie" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Decline Newbie" }));
    await waitFor(() => expect(apiMock.declineAllianceJoinRequest).toHaveBeenCalledWith(9));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Request declined."));
  });

  it("says why an approval failed and reads the list again", async () => {
    apiMock.getAllianceJoinRequests.mockResolvedValueOnce(VIEW);
    apiMock.getAllianceJoinRequests.mockResolvedValue({ acceptRequests: true, requests: [] });
    apiMock.approveAllianceJoinRequest.mockRejectedValue(new ApiError(409, "This player joined another alliance", {}));
    const user = userEvent.setup();
    inRouter(<AllianceRequests onChanged={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Approve Newbie" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("This player joined another alliance."));
    expect(await screen.findByText("No open requests")).toBeInTheDocument();
  });

  it("turns join requests off and on", async () => {
    apiMock.getAllianceJoinRequests.mockResolvedValue({ acceptRequests: true, requests: [] });
    apiMock.setAllianceAcceptRequests.mockImplementation((acceptRequests: boolean) => Promise.resolve({ success: true, acceptRequests }));
    const user = userEvent.setup();
    inRouter(<AllianceRequests openCount={2} onChanged={() => {}} />);
    const toggle = await screen.findByRole("switch", { name: "Accept join requests" });
    expect(toggle).toBeChecked();
    // In the heading row, beside the heading and its count; the visible word is short.
    const heading = screen.getByRole("heading", { name: "Join requests" });
    expect(heading).toHaveTextContent("Join requests2");
    expect(heading.parentElement).toContainElement(toggle);
    expect(toggle.closest("label")).toHaveTextContent(/^Accept$/);
    await user.click(toggle);
    await waitFor(() => expect(apiMock.setAllianceAcceptRequests).toHaveBeenCalledWith(false));
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(toastMock.success).toHaveBeenCalledWith("Join requests are off.");
  });
});

describe("invite link controls", () => {
  const INVITE = { code: "inv-1", createdAt: NOW, expiresAt: null, maxUses: 10, uses: 3 };

  it("shows the link, its uses and limits, and saves a changed limit", async () => {
    apiMock.getAllianceInvite.mockResolvedValue(INVITE);
    apiMock.updateAllianceInvite.mockImplementation((limits: { maxUses: number | null }) =>
      Promise.resolve({ ...INVITE, maxUses: limits.maxUses, expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    const user = userEvent.setup();
    render(<AllianceInviteControls allianceId={4} />);
    expect(await screen.findByRole("button", { name: /^Copy invite link: / })).toHaveTextContent(`${window.location.origin}/join?invite=inv-1`);
    expect(screen.getByRole("button", { name: /^Copy public page link: / })).toHaveTextContent(`${window.location.origin}/alliance/4`);
    expect(screen.getByText("Used 3 of 10 times")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "10" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "7 days" }));
    await waitFor(() => expect(apiMock.updateAllianceInvite).toHaveBeenCalledWith({ expiresInDays: 7, maxUses: 10 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Invite link updated."));
    await waitFor(() => expect(screen.getByRole("radio", { name: "No limit" })).toBeEnabled());
    await user.click(screen.getByRole("radio", { name: "No limit" }));
    await waitFor(() => expect(apiMock.updateAllianceInvite).toHaveBeenLastCalledWith({ expiresInDays: 7, maxUses: null }));
    expect(await screen.findByText("Used 3 times")).toBeInTheDocument();
  });

  it("makes a new link only after a question that says the old one stops", async () => {
    apiMock.getAllianceInvite.mockResolvedValue(INVITE);
    apiMock.regenerateAllianceInvite.mockResolvedValue({ ...INVITE, code: "inv-2", uses: 0 });
    const user = userEvent.setup();
    render(<AllianceInviteControls allianceId={4} />);
    await user.click(await screen.findByRole("button", { name: "New link" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("The old link stops working.");
    expect(apiMock.regenerateAllianceInvite).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "New link" }));
    await waitFor(() => expect(apiMock.regenerateAllianceInvite).toHaveBeenCalledWith({ expiresInDays: null, maxUses: 10 }));
    expect(await screen.findByText("Used 0 of 10 times")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Copy invite link: / })).toHaveTextContent("invite=inv-2");
  });

  it("marks a link whose date has passed", async () => {
    apiMock.getAllianceInvite.mockResolvedValue({ ...INVITE, maxUses: null, expiresAt: "2020-01-01T00:00:00.000Z" });
    render(<AllianceInviteControls allianceId={4} />);
    expect(await screen.findByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("Used 3 times")).toBeInTheDocument();
  });
});

describe("public alliance page", () => {
  const PAGE: PublicAlliance = {
    id: 4,
    name: "Night Owls",
    description: "Owls &amp; friends",
    avatarHash: null,
    bannerHash: null,
    level: 2,
    members: 3,
    pixelsPainted: 30_000,
    rank: 5,
    createdAt: NOW,
    hq: { latitude: 50.85, longitude: 4.35 },
    acceptRequests: true,
    topMembers: [{ id: 3, name: "Other", pixelsPainted: 20_000 }],
  };
  const at = (path = "/alliance/4") =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/alliance/:id" element={<AlliancePage />} />
        </Routes>
      </MemoryRouter>,
    );

  it("shows a signed-out visitor the alliance and a sign-in link that comes back", async () => {
    signIn(null);
    apiMock.getPublicAlliance.mockResolvedValue(PAGE);
    at();
    expect(await screen.findByRole("heading", { name: "Night Owls" })).toBeInTheDocument();
    expect(apiMock.getPublicAlliance).toHaveBeenCalledWith(4);
    expect(screen.getByText("Level 2")).toBeInTheDocument();
    expect(screen.getByText("Owls & friends")).toBeInTheDocument();
    expect(screen.getByText("30,000")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Other" })).toHaveAttribute("href", "/u/3");
    expect(screen.getByRole("link", { name: "Sign in to join" })).toHaveAttribute("href", "/login?r=%2Falliance%2F4");
    expect(screen.getByRole("link", { name: "Show on map" })).toHaveAttribute("href", expect.stringContaining("lat=50.85000&lng=4.35000"));
    expect(screen.getByRole("button", { name: /^Copy public page link: / })).toHaveTextContent(`${window.location.origin}/alliance/4`);
    expect(apiMock.getMyAllianceJoinRequests).not.toHaveBeenCalled();
  });

  it("lets a player without an alliance ask to join with a message, then withdraw", async () => {
    signIn(makeUser({ id: 2, allianceId: null }));
    apiMock.getPublicAlliance.mockResolvedValue({ ...PAGE, hq: null });
    apiMock.getMyAllianceJoinRequests.mockResolvedValueOnce({ requests: [], max: 3 });
    apiMock.requestToJoinAlliance.mockResolvedValue({ success: true });
    apiMock.withdrawAllianceJoinRequest.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    at();
    await user.click(await screen.findByRole("button", { name: "Request to join" }));
    expect(screen.queryByRole("link", { name: "Show on map" })).toBeNull();
    const field = screen.getByLabelText("Message to the leaders (optional)");
    expect(field).toHaveAttribute("maxlength", "200");
    await user.type(field, " hi ");
    apiMock.getMyAllianceJoinRequests.mockResolvedValueOnce({ requests: [{ allianceId: 4, name: "Night Owls", message: "hi", createdAt: NOW }], max: 3 });
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(apiMock.requestToJoinAlliance).toHaveBeenCalledWith(4, "hi"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Request sent."));
    apiMock.getMyAllianceJoinRequests.mockResolvedValueOnce({ requests: [], max: 3 });
    await user.click(await screen.findByRole("button", { name: "Withdraw request" }));
    await waitFor(() => expect(apiMock.withdrawAllianceJoinRequest).toHaveBeenCalledWith(4));
    expect(await screen.findByRole("button", { name: "Request to join" })).toBeInTheDocument();
  });

  it("says why a request cannot be made", async () => {
    signIn(makeUser({ id: 2, allianceId: null }));
    apiMock.getPublicAlliance.mockResolvedValue(PAGE);
    apiMock.getMyAllianceJoinRequests.mockResolvedValue({ requests: [], max: 3 });
    apiMock.requestToJoinAlliance.mockRejectedValue(new ApiError(409, "You have 3 open join requests. Withdraw one first", {}));
    const user = userEvent.setup();
    at();
    await user.click(await screen.findByRole("button", { name: "Request to join" }));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("You have 3 open requests. Withdraw one first."));
    expect(apiMock.requestToJoinAlliance).toHaveBeenCalledWith(4, undefined);
  });

  it("offers no request to a member, to a player of another alliance, or when requests are off", async () => {
    apiMock.getPublicAlliance.mockResolvedValue({ ...PAGE, acceptRequests: false });
    const first = at();
    expect(await screen.findByText("You are in this alliance.")).toBeInTheDocument();
    first.unmount();

    signIn(makeUser({ id: 2, allianceId: 9 }));
    const second = at();
    expect(await screen.findByText("Leave your alliance to join another.")).toBeInTheDocument();
    second.unmount();

    signIn(makeUser({ id: 2, allianceId: null }));
    apiMock.getMyAllianceJoinRequests.mockResolvedValue({ requests: [], max: 3 });
    at();
    expect(await screen.findByText("This alliance does not take join requests.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Request to join" })).toBeNull();
  });

  it("says when the alliance does not exist, and offers a retry when the server fails", async () => {
    signIn(null);
    apiMock.getPublicAlliance.mockRejectedValueOnce(new ApiError(404, "Not Found", {}));
    const missing = at();
    expect(await screen.findByRole("heading", { name: "This alliance does not exist." })).toBeInTheDocument();
    missing.unmount();
    const bad = at("/alliance/abc");
    expect(screen.getByRole("heading", { name: "This alliance does not exist." })).toBeInTheDocument();
    bad.unmount();

    apiMock.getPublicAlliance.mockRejectedValueOnce(new Error("down"));
    apiMock.getPublicAlliance.mockResolvedValue(PAGE);
    const user = userEvent.setup();
    at();
    expect(await screen.findByText("Couldn't load the alliance.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Night Owls" })).toBeInTheDocument();
  });
});
