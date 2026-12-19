import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AllianceDialog } from "@/components/map/AllianceDialog";
import { parseInvite, unescapeDescription } from "@/game/alliance";
import { useMapUi } from "@/components/map/map-ui-store";
import { ApiError, type Alliance } from "@/api";
import { goTo } from "./helpers/alliance";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { createFakeMap, mapContext, resetMapContext } from "./helpers/map-mock";
import { resetStores, signIn } from "./helpers/stores";
import { toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

installPointerPolyfills();

const ALLIANCE: Alliance = {
  id: 4,
  name: "Night Owls",
  description: "Owls &amp; friends",
  hq: { latitude: 50.85, longitude: 4.35 },
  members: 3,
  pixelsPainted: 12345,
  role: "member",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  treasury: 12000,
  hqPublic: false,
  avatarHash: null,
  bannerHash: null,
  costs: { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 },
  hqBonus: { radius: 500, pixelsPerDroplet: 20 },
};

const noAlliance = () => new ApiError(404, "No Alliance", { error: "No Alliance", status: 404 });

function openDialog() {
  useMapUi.setState({ allianceOpen: true });
  return render(
    <MemoryRouter>
      <AllianceDialog />
    </MemoryRouter>,
  );
}

let refresh: ReturnType<typeof signIn>;

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetMapContext();
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  refresh = signIn(makeUser({ id: 2 }));
  apiMock.getAllianceLeaderboard.mockResolvedValue([
    { userId: 2, name: "Me", equippedFlag: 0, pixelsPainted: 900, lastLatitude: 10, lastLongitude: 20 },
    { userId: 3, name: "Other", equippedFlag: 0, pixelsPainted: 100 },
  ]);
  apiMock.getAllianceProgress.mockResolvedValue({ achievements: [], missions: [] });
  // The last section opens on the treasury.
  apiMock.getAllianceTreasury.mockResolvedValue({ treasury: 0, entries: [] });
});

describe("helpers", () => {
  it("takes the code out of an invite link", () => {
    expect(parseInvite("  abc-123 ")).toBe("abc-123");
    expect(parseInvite("https://vibeplace.art/join?invite=abc-123")).toBe("abc-123");
    expect(parseInvite("https://x.test/join?a=1&code=a%26b#top")).toBe("a&b");
  });

  it("shows a stored description as typed", () => {
    expect(unescapeDescription("&lt;b&gt; &quot;a&quot; &#39;b&#39; &amp;amp;")).toBe("<b> \"a\" 'b' &amp;");
  });
});

describe("AllianceDialog shell", () => {
  it("renders nothing and loads nothing while closed", () => {
    render(
      <MemoryRouter>
        <AllianceDialog />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiMock.getMyAlliance).not.toHaveBeenCalled();
  });

  it("asks a signed-out visitor to sign in", () => {
    signIn(null);
    openDialog();
    expect(screen.getByText("Sign in to join or start an alliance.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(apiMock.getMyAlliance).not.toHaveBeenCalled();
  });

  it("offers a retry when the alliance cannot be loaded", async () => {
    apiMock.getMyAlliance.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getMyAlliance.mockResolvedValueOnce(ALLIANCE);
    const user = userEvent.setup();
    openDialog();
    expect(await screen.findByText("Couldn't load the alliance.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Night Owls" })).toBeInTheDocument();
  });
});

describe("AllianceDialog without an alliance", () => {
  beforeEach(() => {
    apiMock.getMyAlliance.mockRejectedValueOnce(noAlliance());
  });

  it("joins with a pasted invite link and refreshes the profile", async () => {
    apiMock.joinAlliance.mockResolvedValue({ success: true });
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
    const user = userEvent.setup();
    openDialog();
    await user.type(await screen.findByLabelText("Invite link or code"), "https://vibeplace.art/join?invite=abc-123");
    await user.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(apiMock.joinAlliance).toHaveBeenCalledWith("abc-123"));
    expect(await screen.findByRole("heading", { name: "Night Owls" })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("Welcome to the alliance");
  });

  it("says why a join was refused", async () => {
    apiMock.joinAlliance.mockRejectedValueOnce(new ApiError(404, "Not Found", {}));
    apiMock.joinAlliance.mockRejectedValueOnce(new ApiError(403, "Forbidden", {}));
    const user = userEvent.setup();
    openDialog();
    await user.type(await screen.findByLabelText("Invite link or code"), "nope");
    await user.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("This invite is not valid. Ask for a fresh link."));
    await user.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith("You cannot join this alliance. A leader removed you."),
    );
  });

  it("creates an alliance with the trimmed name", async () => {
    apiMock.createAlliance.mockResolvedValue({ id: 9 });
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, id: 9, name: "Foxes", role: "admin", members: 1 });
    apiMock.getAllianceInvite.mockResolvedValue({ code: "inv-9", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: null, maxUses: null, uses: 0 });
    const user = userEvent.setup();
    openDialog();
    const name = await screen.findByLabelText("New alliance");
    expect(name).toHaveAttribute("maxlength", "16");
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    await user.type(name, " Foxes ");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(apiMock.createAlliance).toHaveBeenCalledWith("Foxes"));
    expect(await screen.findByRole("heading", { name: "Foxes" })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it("explains a taken name", async () => {
    apiMock.createAlliance.mockRejectedValueOnce(new ApiError(400, "name_taken", {}));
    const user = userEvent.setup();
    openDialog();
    await user.type(await screen.findByLabelText("New alliance"), "Foxes");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("That name is taken. Choose another one."));
  });
});

describe("AllianceDialog as a member", () => {
  beforeEach(() => {
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
  });

  it("shows the alliance, its stats and the ranking, without leader tools", async () => {
    const user = userEvent.setup();
    openDialog();
    expect(await screen.findByRole("heading", { name: "Night Owls" })).toBeInTheDocument();
    expect(screen.getByText("Member")).toBeInTheDocument();
    // Four sections for everyone; a member's last one is More, not Manage.
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Chat", "Members", "More"]);
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Owls & friends")).toBeInTheDocument();
    // One line under the name, in place of three cards.
    const stats = screen.getByTestId("alliance-stats");
    expect(stats).toHaveTextContent(`3 members${(12345).toLocaleString()} px${(12000).toLocaleString()} droplets`);
    expect(within(stats).getByText(`${(12000).toLocaleString()} droplets`)).toHaveAttribute("title", `Treasury: ${(12000).toLocaleString()} droplets`);
    expect(screen.queryByRole("definition")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave alliance" })).toBeNull();

    await goTo(user, "ranking");
    // Ranking, contributions and activity; the roster is for leaders.
    expect(screen.getAllByRole("radio").slice(0, 3).map((item) => item.textContent)).toEqual(["Ranking", "Contributions", "Activity"]);
    expect(screen.queryByRole("radio", { name: /^Roster/ })).toBeNull();
    const rows = within(await screen.findByRole("list")).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Me");
    expect(rows[0]).toHaveTextContent("900 px");
    expect(apiMock.getAllianceLeaderboard).toHaveBeenCalledWith("all-time");
    await user.click(screen.getByRole("tab", { name: "More" }));
    // The treasury and the template; no settings.
    expect(screen.getAllByRole("radio").map((item) => item.textContent)).toEqual(["Treasury", "Template"]);
    expect(screen.getByTestId("treasury-balance")).toHaveTextContent((12000).toLocaleString());
    expect(screen.queryByRole("button", { name: /headquarters here/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Manage" })).toBeNull();
    expect(apiMock.getAllianceInvite).not.toHaveBeenCalled();
    expect(apiMock.getAllianceMembers).not.toHaveBeenCalled();
  });

  it("writes the numbers with the right plural, and a large one short with the exact one beside it", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, members: 1, treasury: 1, pixelsPainted: 2_147_483_647 });
    openDialog();
    const stats = await screen.findByTestId("alliance-stats");
    expect(within(stats).getByText("1 member")).toBeInTheDocument();
    expect(within(stats).getByText("1 droplet")).toBeInTheDocument();
    const short = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(2_147_483_647);
    const exact = `${(2_147_483_647).toLocaleString()} px`;
    // Short for the eye, exact for a screen reader and in the title.
    expect(within(stats).getByText(`${short} px`)).toHaveAttribute("aria-hidden", "true");
    expect(within(stats).getByText(exact)).toHaveClass("sr-only");
    expect(within(stats).getByText(exact).parentElement).toHaveAttribute("title", exact);
  });

  it("has no management control at all: the only buttons are fly, headquarters and leave", async () => {
    apiMock.getAllianceTreasury.mockResolvedValue({ treasury: 12000, entries: [] });
    const user = userEvent.setup();
    openDialog();
    await screen.findByRole("heading", { name: "Night Owls" });
    const dialog = screen.getByRole("dialog");
    const buttons = () =>
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent)
        .sort();
    expect(buttons()).toEqual(["Close", "Go to headquarters"]);
    await goTo(user, "ranking");
    await screen.findByRole("list");
    expect(buttons()).toEqual(["Close", "Fly to Me"]);
    // The three views and the ranking periods are the only other controls.
    expect(within(dialog).getAllByRole("radio")).toHaveLength(7);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "More" }));
    expect(buttons()).toEqual(expect.arrayContaining(["Close", "Leave alliance"]));
    expect(within(dialog).queryByText("Invite link")).toBeNull();
    for (const call of [
      apiMock.getAllianceInvite,
      apiMock.getAllianceMembers,
      apiMock.getAllianceBannedMembers,
      apiMock.updateAllianceHeadquarters,
      apiMock.updateAllianceDescription,
    ]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("changes the ranking period", async () => {
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "ranking");
    await user.click(await screen.findByRole("radio", { name: "Today" }));
    await waitFor(() => expect(apiMock.getAllianceLeaderboard).toHaveBeenCalledWith("today"));
  });

  it("flies to the headquarters and closes", async () => {
    const user = userEvent.setup();
    openDialog();
    await user.click(await screen.findByRole("button", { name: "Go to headquarters" }));
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 4.35, lat: 50.85 }, 12);
    expect(useMapUi.getState().allianceOpen).toBe(false);
  });

  it("leaves after a confirmation", async () => {
    apiMock.leaveAlliance.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "treasury");
    await user.click(await screen.findByRole("button", { name: "Leave alliance" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Leave Night Owls?");
    expect(confirm).toHaveTextContent("You need a new invite to join again.");
    expect(apiMock.leaveAlliance).not.toHaveBeenCalled();
    apiMock.getMyAlliance.mockRejectedValue(noAlliance());
    await user.click(within(confirm).getByRole("button", { name: "Leave alliance" }));
    expect(await screen.findByLabelText("Invite link or code")).toBeInTheDocument();
    expect(apiMock.leaveAlliance).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalled();
  });

  it("warns the last member that the alliance is deleted", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, members: 1 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "treasury");
    await user.click(await screen.findByRole("button", { name: "Leave alliance" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "You are the last member. The alliance is deleted when you leave.",
    );
  });
});

describe("AllianceDialog as a leader", () => {
  beforeEach(() => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin" });
    apiMock.getAllianceInvite.mockResolvedValue({ code: "inv-1", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: null, maxUses: null, uses: 0 });
    apiMock.getAllianceMembers.mockResolvedValue({
      data: [
        { id: 2, name: "Me", role: "admin" },
        { id: 3, name: "Other", role: "member" },
      ],
      hasNext: false,
    });
    apiMock.getAllianceBannedMembers.mockResolvedValue({ data: [{ id: 8, name: "Griefer", picture: null }], hasNext: false });
    apiMock.getAllianceJoinRequests.mockResolvedValue({ requests: [], acceptRequests: true });
  });

  it("keeps the overview light: the management controls are in Manage, under Settings", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByRole("heading", { name: "Night Owls" });
    // The same four sections a member has: what only a leader does is one level down.
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Chat", "Members", "Manage"]);
    // Every member's part stays under the description.
    expect(screen.getByRole("button", { name: "Go to headquarters" })).toBeInTheDocument();
    expect(screen.getByText("You earn 1 droplet per 20 pixels painted within 500 pixels of the headquarters.")).toBeInTheDocument();
    for (const name of [/^Change avatar/, /^Change banner/, /^Move headquarters here/, /^Make public/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByText("Invite link")).toBeNull();
    expect(apiMock.getAllianceInvite).not.toHaveBeenCalled();

    await user.click(screen.getByRole("tab", { name: "Manage" }));
    expect(screen.getAllByRole("radio").map((item) => item.textContent)).toEqual(["Treasury", "Template", "Settings"]);
    await user.click(screen.getByRole("radio", { name: "Settings" }));
    // One row each, the price on the button: "Change", then the droplets.
    const settings = screen.getByRole("group", { name: "Settings" });
    expect(Array.from(settings.children).map((row) => row.textContent)).toEqual([
      "NameRename",
      `AvatarChange${(5000).toLocaleString()}`,
      `BannerChange${(10000).toLocaleString()}`,
      `HeadquartersMove${(5000).toLocaleString()}Make public${(10000).toLocaleString()}`,
    ]);
    expect(screen.getByRole("button", { name: "Change avatar, 5,000 droplets" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change banner, 10,000 droplets" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move headquarters here, 5,000 droplets" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make public, 10,000 droplets" })).toBeInTheDocument();
    // The two links to copy, one under the other.
    const links = screen.getByRole("region", { name: "Links" });
    const invite = await within(links).findByRole("button", { name: /^Copy invite link: / });
    const page = within(links).getByRole("button", { name: /^Copy public page link: / });
    expect(page).toHaveTextContent(`${window.location.origin}/alliance/4`);
    expect(invite.nextElementSibling).toBe(page);
  });

  it("keeps the tab list in view (sticky) and gives the dialog one height on every tab", async () => {
    openDialog();
    const list = await screen.findByRole("tablist");
    expect(list.parentElement).toHaveClass("sticky", "top-0");
    // One height on every tab, on a phone and on a desktop.
    expect(screen.getByRole("dialog")).toHaveClass("has-[[data-alliance-mine]]:h-[86dvh]", "sm:has-[[data-alliance-mine]]:h-[min(86dvh,46rem)]");
    // One row of four at every width.
    expect(list).toHaveClass("grid-cols-4");
    for (const tab of screen.getAllByRole("tab")) expect(tab).toHaveClass("max-sm:h-11");
    await goTo(userEvent.setup(), "ranking");
    for (const choice of screen.getAllByRole("radio")) expect(choice).toHaveClass("max-sm:h-11");
  });

  it("opens on the section the map asks for, and remembers the one chosen while it is open", async () => {
    apiMock.getAllianceChat.mockResolvedValue({ messages: [], hasMore: false, canModerate: true });
    useMapUi.getState().setAllianceOpen(true, "chat");
    render(
      <MemoryRouter>
        <AllianceDialog />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
    await userEvent.setup().click(screen.getByRole("tab", { name: "Members" }));
    expect(useMapUi.getState().allianceSection).toBe("members");
    // Closed and opened again without a section: the first one.
    act(() => useMapUi.getState().setAllianceOpen(false));
    act(() => useMapUi.getState().setAllianceOpen(true));
    expect(await screen.findByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  });

  it("puts join requests, members and removed players in the roster, removed players folded", async () => {
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "roster");
    expect(await screen.findByRole("region", { name: "Join requests" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Members" })).getByRole("list")).toBeInTheDocument();
    const fold = screen.getByRole("button", { name: "Removed players" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(apiMock.getAllianceBannedMembers).not.toHaveBeenCalled();
    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("button", { name: "Allow Griefer back" })).toBeInTheDocument();
  });

  it("shows on the Overview tab how many rewards wait", async () => {
    apiMock.getAllianceProgress.mockResolvedValue({
      achievements: [
        { key: "a", kind: "members", goal: 10, progress: 10, reward: 100, done: true, claimed: false },
        { key: "b", kind: "pixels", goal: 10, progress: 10, reward: 100, done: true, claimed: true },
      ],
      missions: [],
    });
    openDialog();
    const tab = await screen.findByRole("tab", { name: "Overview, 1 to claim" });
    expect(within(tab).getByTestId("goals-to-claim")).toHaveTextContent("1");
  });

  it("shows the invite link as a value that copies itself", async () => {
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    const link = await screen.findByRole("button", { name: /^Copy invite link: / });
    expect(link).toHaveTextContent(`${window.location.origin}/join?invite=inv-1`);
  });

  it("saves the description", async () => {
    apiMock.updateAllianceDescription.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openDialog();
    await user.click(await screen.findByRole("button", { name: "Edit description" }));
    const field = screen.getByRole("textbox", { name: "Description" });
    expect(field).toHaveValue("Owls & friends");
    await user.clear(field);
    await user.type(field, "New text");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.updateAllianceDescription).toHaveBeenCalledWith("New text"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  });

  it("renames the alliance from Settings, and waits while the 7 days run", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", renameFrom: null });
    apiMock.renameMyAlliance.mockResolvedValue({ success: true, name: "Day Owls" });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Rename" }));
    const field = await screen.findByRole("textbox");
    expect(field).toHaveValue("Night Owls");
    await user.clear(field);
    await user.type(field, "  Day Owls ");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(apiMock.renameMyAlliance).toHaveBeenCalledWith("Day Owls"));
  });

  it("greys out Rename with when the next rename is allowed", async () => {
    const next = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", renameFrom: next });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    expect(await screen.findByRole("button", { name: "Rename" })).toBeDisabled();
    expect(screen.getByText(/^Next rename /)).toBeInTheDocument();
  });

  it("sets the first headquarters to the map centre without a question", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", hq: null });
    apiMock.updateAllianceHeadquarters.mockResolvedValue({ success: true });
    const map = createFakeMap();
    map.getCenter.mockReturnValue({ lng: 12.5, lat: 41.9 });
    resetMapContext(map);
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Set headquarters here" }));
    await waitFor(() => expect(apiMock.updateAllianceHeadquarters).toHaveBeenCalledWith(41.9, 12.5));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before it moves a headquarters and names the place; Cancel keeps the old one", async () => {
    apiMock.updateAllianceHeadquarters.mockResolvedValue({ success: true });
    const map = createFakeMap();
    map.getCenter.mockReturnValue({ lng: 12.5, lat: 41.9 });
    resetMapContext(map);
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    const question = await screen.findByRole("alertdialog", { name: "Move headquarters?" });
    // Where it lands, what it costs and what the treasury holds.
    expect(question).toHaveTextContent("New place: 41.9000, 12.5000. The move costs 5,000 droplets. The treasury has 12,000.");
    expect(apiMock.updateAllianceHeadquarters).not.toHaveBeenCalled();
    // Cancel is the safe default: it has the focus.
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apiMock.updateAllianceHeadquarters).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(apiMock.updateAllianceHeadquarters).toHaveBeenCalledWith(41.9, 12.5));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("lists members: no action on myself, make leader and remove for others", async () => {
    apiMock.giveAllianceAdmin.mockResolvedValue({});
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "roster");
    expect(await screen.findByRole("button", { name: "Make Other a leader" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Me" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Make Other a leader" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("You cannot take the role back.");
    await user.click(within(confirm).getByRole("button", { name: "Make leader" }));
    await waitFor(() => expect(apiMock.giveAllianceAdmin).toHaveBeenCalledWith(3));
    await waitFor(() => expect(apiMock.getAllianceMembers).toHaveBeenCalledTimes(2));
  });

  it("removes a member after a confirmation", async () => {
    apiMock.banAllianceMember.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "roster");
    await user.click(await screen.findByRole("button", { name: "Remove Other" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("They cannot join again until a leader allows them back.");
    expect(apiMock.banAllianceMember).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(apiMock.banAllianceMember).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Other was removed."));
  });

  it("allows a removed player back", async () => {
    apiMock.unbanAllianceMember.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "roster");
    await user.click(await screen.findByRole("button", { name: "Removed players" }));
    await user.click(await screen.findByRole("button", { name: "Allow Griefer back" }));
    await waitFor(() => expect(apiMock.unbanAllianceMember).toHaveBeenCalledWith(8));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Griefer can join again."));
  });
});
