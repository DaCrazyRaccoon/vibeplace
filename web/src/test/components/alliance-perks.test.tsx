/**
 * The treasury parts of the alliance dialog: avatar and banner, the
 * treasury and goals tabs, the paid headquarters steps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AllianceDialog } from "@/components/map/AllianceDialog";
import { useMapUi } from "@/components/map/map-ui-store";
import { ApiError, type Alliance, type AllianceProgress, type AllianceTreasury } from "@/api";
import { goTo } from "./helpers/alliance";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { createFakeMap, resetMapContext } from "./helpers/map-mock";
import { resetStores, signIn } from "./helpers/stores";
import { toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const readImage = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/game/alliance-image", async () => ({
  ...(await vi.importActual<typeof import("@/game/alliance-image")>("@/game/alliance-image")),
  readAllianceImage: readImage.fn,
}));

installPointerPolyfills();

const IMAGE = "data:image/png;base64,AAAA";

const ALLIANCE: Alliance = {
  id: 4,
  name: "Night Owls",
  description: "",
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
const LEADER: Alliance = { ...ALLIANCE, role: "admin" };

const TREASURY: AllianceTreasury = {
  treasury: 12000,
  entries: [
    { id: 2, userId: 3, name: "Other", kind: "donate", amount: 2500, createdAt: "2026-01-02T00:00:00.000Z" },
    { id: 1, userId: 9, name: "Lead Owl", kind: "hq-move", amount: -5000, createdAt: "2026-01-01T00:00:00.000Z" },
  ],
};

const IN_AN_HOUR = () => new Date(Date.now() + 3_600_000).toISOString();

function progress(overrides: Partial<AllianceProgress["missions"][number]> = {}): AllianceProgress {
  return {
    achievements: [
      { key: "pixels-100k", kind: "pixels", goal: 100_000, progress: 100_000, reward: 250, done: true, claimed: true },
      { key: "members-10", kind: "members", goal: 10, progress: 10, reward: 100, done: true, claimed: false },
      { key: "active-5", kind: "active", goal: 5, progress: 2, reward: 100, done: false, claimed: false },
    ],
    missions: [
      { key: "daily-2k", period: "daily", goal: 2000, progress: 2000, reward: 50, myPixels: 180, minPixels: 50, done: true, claimed: false, endsAt: IN_AN_HOUR(), ...overrides },
    ],
  };
}

function openDialog() {
  useMapUi.setState({ allianceOpen: true });
  return render(
    <MemoryRouter>
      <AllianceDialog />
    </MemoryRouter>,
  );
}

/** Opens the dialog where the treasury is (Manage or More) or where the goals are (the Overview, open at the start). */
async function openTab(user: ReturnType<typeof userEvent.setup>, name: "Treasury" | "Goals") {
  openDialog();
  if (name === "Treasury") await goTo(user, "treasury");
  // The Overview tab adds how many rewards wait ("Overview, 2 to claim").
  else await screen.findByRole("tab", { name: /^Overview/ });
}

let refresh: ReturnType<typeof signIn>;

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetMapContext(createFakeMap({ center: { lng: 12.5, lat: 41.9 } }));
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  readImage.fn.mockReset();
  refresh = signIn(makeUser({ id: 2, droplets: 900 }));
  apiMock.getAllianceLeaderboard.mockResolvedValue([]);
  apiMock.getAllianceInvite.mockResolvedValue({ code: "code-1", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: null, maxUses: null, uses: 0 });
  apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
  apiMock.getAllianceTreasury.mockResolvedValue(TREASURY);
  apiMock.getAllianceProgress.mockResolvedValue(progress());
});

describe("alliance header", () => {
  it("shows the treasury to a member, a shield without an avatar, and no image control", async () => {
    openDialog();
    await screen.findByRole("heading", { name: "Night Owls" });
    expect(within(screen.getByTestId("alliance-stats")).getByTitle(`Treasury: ${(12000).toLocaleString()} droplets`)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Night Owls avatar" })).toBeNull();
    expect(screen.queryByTestId("alliance-banner")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Change avatar/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Change banner/ })).toBeNull();
  });

  it("an avatar that does not load shows the shield, and a banner that does not load keeps its place", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, avatarHash: "av1", bannerHash: "bn1" });
    openDialog();
    fireEvent.error(await screen.findByRole("img", { name: "Night Owls avatar" }));
    expect(screen.queryByRole("img", { name: "Night Owls avatar" })).toBeNull();
    fireEvent.error(screen.getByTestId("alliance-banner"));
    expect(screen.queryByTestId("alliance-banner")).toBeNull();
    expect(screen.getByTestId("alliance-banner-missing")).toHaveClass("aspect-[3/1]");
  });

  it("shows the avatar and the banner from their public address", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, avatarHash: "av1", bannerHash: "bn1" });
    openDialog();
    expect(await screen.findByRole("img", { name: "Night Owls avatar" })).toHaveAttribute("src", "/alliance/image/av1");
    expect(screen.getByTestId("alliance-banner")).toHaveAttribute("src", "/alliance/image/bn1");
  });

  it("lets a leader pick an avatar, shows cost and treasury, and pays only after the second step", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    apiMock.setAllianceImage.mockResolvedValue({ success: true, hash: "new", treasury: 7000 });
    readImage.fn.mockResolvedValue(IMAGE);
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Change avatar, 5,000 droplets" }));
    const dialog = await screen.findByRole("dialog", { name: "Change avatar" });
    expect(within(dialog).getByText("Cost").nextElementSibling).toHaveTextContent("5,000 droplets");
    expect(within(dialog).getByText("Treasury").nextElementSibling).toHaveTextContent("12,000 droplets");
    expect(within(dialog).queryByRole("button", { name: "Remove avatar" })).toBeNull();
    // Pay and the frame of the image are there from the start (nothing moves when a file is chosen); Pay waits for the image.
    expect(within(dialog).getByRole("button", { name: "Pay 5,000 droplets" })).toBeDisabled();
    expect(within(dialog).getByTestId("alliance-image-frame")).toHaveClass("size-24");

    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.change(within(dialog).getByTestId("alliance-image-file"), { target: { files: [file] } });
    expect(await within(dialog).findByRole("img", { name: "New image" })).toHaveAttribute("src", IMAGE);
    expect(readImage.fn).toHaveBeenCalledWith(file, "avatar");
    expect(apiMock.setAllianceImage).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Pay 5,000 droplets" }));
    await waitFor(() => expect(apiMock.setAllianceImage).toHaveBeenCalledWith("avatar", IMAGE));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Change avatar" })).toBeNull());
    expect(toastMock.success).toHaveBeenCalledWith("Avatar changed");
    expect(refresh).toHaveBeenCalled();
    expect(apiMock.getMyAlliance).toHaveBeenCalledTimes(2);
  });

  it("names the missing droplets and blocks the picker when the treasury is too low", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, treasury: 9999 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    // The price is on the button, marked as more than the treasury holds; the button still opens the dialog.
    const change = await screen.findByRole("button", { name: "Change banner, 10,000 droplets" });
    expect(change).toHaveAttribute("title", "1 short");
    expect(change).toHaveAttribute("data-short", "true");
    expect(screen.getByRole("button", { name: "Change avatar, 5,000 droplets" })).not.toHaveAttribute("data-short");
    await user.click(change);
    const dialog = await screen.findByRole("dialog", { name: "Change banner" });
    // The missing amount, once.
    expect(within(dialog).getByRole("status")).toHaveTextContent(/^1 short$/);
    expect(within(dialog).getByText("PNG, JPEG or WebP. A larger image is cropped to 960 × 320.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Choose image" })).toBeDisabled();
  });

  it("says why a picked file is refused, and shows the server's message when the payment is", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    const { AllianceImageReadError } = await import("@/game/alliance-image");
    readImage.fn.mockRejectedValueOnce(new AllianceImageReadError("size"));
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Change avatar, 5,000 droplets" }));
    const dialog = await screen.findByRole("dialog", { name: "Change avatar" });
    const input = within(dialog).getByTestId("alliance-image-file");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("The image is too large. Use a file under 300 KB."));

    readImage.fn.mockResolvedValue(IMAGE);
    apiMock.setAllianceImage.mockRejectedValue(new ApiError(403, "The treasury needs 5000 droplets to change the avatar", {}));
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await user.click(await within(dialog).findByRole("button", { name: "Pay 5,000 droplets" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("The treasury needs 5000 droplets to change the avatar"));
    expect(screen.getByRole("dialog", { name: "Change avatar" })).toBeInTheDocument();
  });

  it("removes an image after a question that names the price of a new one", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, bannerHash: "bn1" });
    apiMock.removeAllianceImage.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Change banner, 10,000 droplets" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Change banner" })).getByRole("button", { name: "Remove banner" }));
    const question = await screen.findByRole("alertdialog", { name: "Remove the banner?" });
    expect(question).toHaveTextContent("A new one costs 10,000 droplets.");
    expect(apiMock.removeAllianceImage).not.toHaveBeenCalled();
    await user.click(within(question).getByRole("button", { name: "Remove banner" }));
    await waitFor(() => expect(apiMock.removeAllianceImage).toHaveBeenCalledWith("banner"));
    expect(toastMock.success).toHaveBeenCalledWith("Banner removed");
  });
});

describe("alliance treasury tab", () => {
  it("lists the recent entries with their kind and signed amount", async () => {
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Other");
    expect(rows[0]).toHaveTextContent("Gift");
    expect(rows[0]).toHaveTextContent("+2,500");
    expect(rows[1]).toHaveTextContent("Headquarters moved");
    expect(rows[1]).toHaveTextContent("-5,000");
    expect(screen.getByText("You have 900 droplets. Droplets you give cannot be taken back.")).toBeInTheDocument();
  });

  it("says so when nothing happened yet, and offers a retry when the list fails", async () => {
    apiMock.getAllianceTreasury.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getAllianceTreasury.mockResolvedValueOnce({ treasury: 0, entries: [] });
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    expect(await screen.findByText("Couldn't load the treasury.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Nothing given or spent yet")).toBeInTheDocument();
  });

  it("takes digits only and keeps the error line's room", async () => {
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    const input = await screen.findByLabelText("Give droplets");
    expect(input).toHaveAttribute("inputmode", "numeric");
    await user.type(input, "1,2a0.5 ");
    expect(input).toHaveValue("1205");
    // The reserved line holds the error: nothing under it moves.
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("text-danger", "text-xs");
    expect(alert.parentElement).toHaveClass("min-h-4");
    await user.clear(input);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector("#alliance-give-note + .min-h-4")).not.toBeNull();
  });

  it("refuses an amount below 1 or more than I have", async () => {
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    const input = await screen.findByLabelText("Give droplets");
    const give = screen.getByRole("button", { name: "Give" });
    expect(give).toBeDisabled();
    for (const [text, message] of [
      ["901", "That is more than you have."],
      ["0", "Enter 1 or more."],
    ]) {
      await user.clear(input);
      await user.type(input, text);
      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(give).toBeDisabled();
    }
    await user.clear(input);
    await user.type(input, "900");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(give).toBeEnabled();
    expect(apiMock.donateToAllianceTreasury).not.toHaveBeenCalled();
  });

  it("gives the Max amount after a question, then refreshes my droplets and the alliance", async () => {
    apiMock.donateToAllianceTreasury.mockResolvedValue({ success: true, treasury: 12900, droplets: 0 });
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    await user.click(await screen.findByRole("button", { name: "Max" }));
    expect(screen.getByLabelText("Give droplets")).toHaveValue("900");
    await user.click(screen.getByRole("button", { name: "Give" }));
    const question = await screen.findByRole("alertdialog", { name: "Give 900 to the treasury?" });
    expect(apiMock.donateToAllianceTreasury).not.toHaveBeenCalled();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, treasury: 12900 });
    await user.click(within(question).getByRole("button", { name: "Give" }));
    await waitFor(() => expect(apiMock.donateToAllianceTreasury).toHaveBeenCalledWith(900));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("900 droplets given"));
    expect(refresh).toHaveBeenCalled();
    // The new balance arrives with the alliance and the list is read again.
    await waitFor(() => expect(apiMock.getAllianceTreasury).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("treasury-balance")).toHaveTextContent("12,900");
    expect(screen.getByLabelText("Give droplets")).toHaveValue("");
  });

  it("shows the server's message when the gift is refused", async () => {
    apiMock.donateToAllianceTreasury.mockRejectedValue(new ApiError(403, "You do not have that many droplets", {}));
    const user = userEvent.setup();
    await openTab(user, "Treasury");
    await user.type(await screen.findByLabelText("Give droplets"), "5");
    await user.click(screen.getByRole("button", { name: "Give" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Give" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("You do not have that many droplets"));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("alliance goals tab", () => {
  it("lists missions and achievements with progress, reward and state", async () => {
    const user = userEvent.setup();
    await openTab(user, "Goals");
    const missions = await screen.findByRole("region", { name: "Missions" });
    const daily = within(missions).getByRole("listitem");
    expect(daily).toHaveTextContent("Today: paint 2,000 pixels");
    expect(daily).toHaveTextContent("+50 droplets");
    expect(daily).toHaveTextContent("2,000 of 2,000. Ends in 1 hour");
    expect(daily).toHaveTextContent("You painted 180 (50 minimum)");
    expect(screen.getByText("Rewards are paid to you when you claim.")).toBeInTheDocument();
    expect(within(daily).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(within(daily).getByRole("button", { name: "Claim 50 droplets: Today: paint 2,000 pixels" })).toBeEnabled();

    // What can be claimed comes first, what was claimed last.
    const [ready, open, claimed] = within(screen.getByRole("region", { name: "Achievements" })).getAllByRole("listitem");
    expect(claimed).toHaveTextContent("100,000 pixels painted");
    expect(claimed).toHaveTextContent("Claimed");
    expect(within(claimed).queryByRole("button")).toBeNull();
    expect(ready).toHaveTextContent("10 members");
    expect(within(ready).getByRole("button", { name: /^Claim 100 droplets/ })).toBeInTheDocument();
    expect(open).toHaveTextContent("5 members painted in the last 7 days");
    expect(open).toHaveTextContent("2 of 5");
    expect(within(open).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
    expect(within(open).queryByRole("button")).toBeNull();
    expect(open).not.toHaveTextContent("Claimed");
  });

  it("claims a reward, then reads the goals, my droplets and the alliance again", async () => {
    apiMock.claimAllianceReward.mockResolvedValue({ success: true, reward: 50, droplets: 950 });
    const user = userEvent.setup();
    await openTab(user, "Goals");
    const button = await screen.findByRole("button", { name: /^Claim 50 droplets/ });
    apiMock.getAllianceProgress.mockResolvedValue(progress({ claimed: true }));
    await user.click(button);
    await waitFor(() => expect(apiMock.claimAllianceReward).toHaveBeenCalledWith("daily-2k"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("50 droplets claimed"));
    expect(refresh).toHaveBeenCalled();
    expect(apiMock.getMyAlliance).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(within(screen.getByRole("region", { name: "Missions" })).getByRole("listitem")).toHaveTextContent("Claimed"),
    );
    const daily = within(screen.getByRole("region", { name: "Missions" })).getByRole("listitem");
    expect(within(daily).queryByRole("button")).toBeNull();
    // A claimed mission no longer lists what is needed.
    expect(daily).not.toHaveTextContent("Your pixels");
  });

  it("a claimed achievement stays in its place, muted, and the next Claim button does not move", async () => {
    apiMock.claimAllianceReward.mockResolvedValue({ success: true, reward: 100, droplets: 1100 });
    const user = userEvent.setup();
    await openTab(user, "Goals");
    const rows = () => within(screen.getByRole("region", { name: "Achievements" })).getAllByRole("listitem");
    const before = rows().map((row) => row.textContent?.slice(0, 12));
    const view = progress();
    apiMock.getAllianceProgress.mockResolvedValue({
      ...view,
      achievements: view.achievements.map((goal) => (goal.key === "members-10" ? { ...goal, claimed: true } : goal)),
    });
    await user.click(within(rows()[0]).getByRole("button", { name: /^Claim 100 droplets/ }));
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Claimed"));
    expect(rows()[0]).toHaveAttribute("data-claimed");
    expect(within(rows()[0]).queryByRole("button")).toBeNull();
    expect(rows().map((row) => row.textContent?.slice(0, 12))).toEqual(before);
  });

  it("shows the server's message when the claim is refused", async () => {
    apiMock.claimAllianceReward.mockRejectedValue(new ApiError(403, "You can claim rewards after 24 hours in the alliance", {}));
    const user = userEvent.setup();
    await openTab(user, "Goals");
    await user.click(await screen.findByRole("button", { name: /^Claim 50 droplets/ }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("You can claim rewards after 24 hours in the alliance"));
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claim 50 droplets/ })).toBeEnabled());
  });

  it("offers no claim while my share of a reached mission is too small", async () => {
    apiMock.getAllianceProgress.mockResolvedValue(progress({ myPixels: 20 }));
    const user = userEvent.setup();
    await openTab(user, "Goals");
    const daily = within(await screen.findByRole("region", { name: "Missions" })).getByRole("listitem");
    expect(daily).toHaveTextContent("You painted 20 (50 minimum)");
    expect(within(daily).queryByRole("button")).toBeNull();
    expect(daily).not.toHaveTextContent("Claimed");
  });

  it("greys out Claim with when rewards open for a member who joined less than 24 hours ago", async () => {
    const opens = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    apiMock.getAllianceProgress.mockResolvedValue({ ...progress(), claimFrom: opens });
    const user = userEvent.setup();
    await openTab(user, "Goals");
    const daily = within(await screen.findByRole("region", { name: "Missions" })).getByRole("listitem");
    expect(within(daily).getByRole("button", { name: /Claim/ })).toBeDisabled();
    expect(daily).toHaveTextContent(/Rewards open .*24 hours after you joined/);
  });

  it("offers a retry when the goals cannot be loaded", async () => {
    apiMock.getAllianceProgress.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    const user = userEvent.setup();
    await openTab(user, "Goals");
    expect(await screen.findByText("Couldn't load the goals.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("region", { name: "Missions" })).toBeInTheDocument();
  });
});

describe("alliance headquarters", () => {
  it("explains the painting bonus from the server's numbers", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, hqBonus: { radius: 750, pixelsPerDroplet: 25 } });
    openDialog();
    expect(await screen.findByText("You earn 1 droplet per 25 pixels painted within 750 pixels of the headquarters.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Make public/ })).toBeNull();
  });

  it("names the region of the map centre in the question when the map knows it", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    useMapUi.setState({ centerRegion: { id: 1, cityId: 1, name: "Rome", number: 1, countryId: 0, flagId: 0 } });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("New place: 41.9000, 12.5000, Rome.");
  });

  it("names the price of a move in the question and pays on Move", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    apiMock.updateAllianceHeadquarters.mockResolvedValue({ success: true, treasury: 7000 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    const question = await screen.findByRole("alertdialog", { name: "Move headquarters?" });
    expect(question).toHaveTextContent("New place: 41.9000, 12.5000. The move costs 5,000 droplets. The treasury has 12,000.");
    expect(apiMock.updateAllianceHeadquarters).not.toHaveBeenCalled();
    await user.click(within(question).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(apiMock.updateAllianceHeadquarters).toHaveBeenCalledWith(41.9, 12.5));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(apiMock.getMyAlliance).toHaveBeenCalledTimes(2);
  });

  it("says what the treasury lacks instead of asking, for a move and for the marker", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, treasury: 1200 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    expect(toastMock.error).toHaveBeenLastCalledWith("A move costs 5,000 droplets. The treasury has 1,200.");
    await user.click(screen.getByRole("button", { name: "Make public, 10,000 droplets" }));
    expect(toastMock.error).toHaveBeenLastCalledWith("Making it public costs 10,000 droplets. The treasury has 1,200.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(apiMock.updateAllianceHeadquarters).not.toHaveBeenCalled();
    expect(apiMock.showAllianceHeadquarters).not.toHaveBeenCalled();
  });

  it("shows the server's message when a move is refused", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    apiMock.updateAllianceHeadquarters.mockRejectedValue(new ApiError(403, "The treasury needs 5000 droplets to move the headquarters", {}));
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Move headquarters here, 5,000 droplets" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("The treasury needs 5000 droplets to move the headquarters"));
  });

  it("puts the headquarters on the map after a question with the one-time price", async () => {
    apiMock.getMyAlliance.mockResolvedValue(LEADER);
    apiMock.showAllianceHeadquarters.mockResolvedValue({ success: true, treasury: 2000 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    const button = await screen.findByRole("button", { name: "Make public, 10,000 droplets" });
    await user.click(button);
    const question = await screen.findByRole("alertdialog", { name: "Make the headquarters public?" });
    expect(question).toHaveTextContent("One payment of 10,000 droplets. The treasury has 12,000.");
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, treasury: 2000, hqPublic: true });
    await user.click(within(question).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(apiMock.showAllianceHeadquarters).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Make private" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Make public/ })).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith("The headquarters is public.");
  });

  it("hides a public headquarters after a question, and shows it again for free", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, treasury: 0, hqPublic: true, hqPaid: true });
    apiMock.hideAllianceHeadquarters.mockResolvedValue({ success: true });
    apiMock.showAllianceHeadquarters.mockResolvedValue({ success: true, treasury: 0 });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    await user.click(await screen.findByRole("button", { name: "Make private" }));
    const question = await screen.findByRole("alertdialog", { name: "Make the headquarters private?" });
    expect(question).toHaveTextContent("You can make it public again for free.");
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, treasury: 0, hqPublic: false, hqPaid: true });
    await user.click(within(question).getByRole("button", { name: "Make private" }));
    await waitFor(() => expect(apiMock.hideAllianceHeadquarters).toHaveBeenCalledTimes(1));
    // No price, and an empty treasury does not stop it.
    await user.click(await screen.findByRole("button", { name: "Make public" }));
    const again = await screen.findByRole("alertdialog", { name: "Make the headquarters public?" });
    expect(again).not.toHaveTextContent("droplets");
    await user.click(within(again).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(apiMock.showAllianceHeadquarters).toHaveBeenCalledTimes(1));
  });

  it("has no marker button before there is a headquarters", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...LEADER, hq: null });
    const user = userEvent.setup();
    openDialog();
    await goTo(user, "settings");
    expect(await screen.findByRole("button", { name: "Set headquarters here" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Make public/ })).toBeNull();
    expect(screen.queryByText(/1 droplet per/)).toBeNull();
  });
});
