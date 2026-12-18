import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AllianceDialog } from "@/components/map/AllianceDialog";
import { resetAllianceTemplateImages } from "@/components/map/AllianceTemplate";
import { AllianceTemplateSync, refreshAllianceTemplate } from "@/components/map/AllianceTemplateSync";
import { ALLIANCE_TEMPLATE_ID } from "@/templates/alliance-sync";
import { useMapUi } from "@/components/map/map-ui-store";
import { type Alliance, type AllianceTemplateView } from "@/api";
import { resetTemplatesForTests, setTemplatesUser, useTemplates } from "@/templates/store";
import { goTo } from "./helpers/alliance";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { resetStores, signIn } from "./helpers/stores";
import { toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

installPointerPolyfills();

const IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4K6PyHwAFVAItNqYmzQAAAABJRU5ErkJggg==";
const LONG_NAME = "Bartholomew Fitzgerald-Montgomery of the Northwind Night Owls Painting Collective";

const ALLIANCE: Alliance = {
  id: 4,
  name: "Night Owls",
  description: "",
  hq: null,
  members: 80,
  pixelsPainted: 12345,
  role: "member",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  treasury: 0,
  hqPublic: false,
  avatarHash: null,
  bannerHash: null,
  costs: { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 },
  hqBonus: { radius: 500, pixelsPerDroplet: 20 },
};
const SUMMARY = { name: "Owl banner", imageHash: "hash-1", setAt: "2026-06-01T00:00:00.000Z" };

const VIEW: Extract<AllianceTemplateView, { progress: unknown }> = {
  template: {
    ...SUMMARY,
    imageMime: "image/png",
    naturalW: 40,
    naturalH: 25,
    gx: 1_100_000,
    gy: 670_000,
    w: 40,
    h: 25,
    setBy: { id: 9, name: "Lead Owl" },
  },
  progress: { total: 1000, correct: 620, percent: 62 },
  board: [
    { userId: 9, name: "Lead Owl", pixels: 300, percent: 30 },
    { userId: 10, name: LONG_NAME, pixels: 200, percent: 20 },
  ],
  me: { rank: 73, userId: 2, name: "Me", pixels: 4, percent: 0.4 },
  others: 116,
};

function openDialog() {
  useMapUi.setState({ allianceOpen: true });
  return render(
    <MemoryRouter>
      <AllianceDialog />
    </MemoryRouter>,
  );
}

/** Opens the dialog and its Template tab. */
async function openTemplateTab(user: ReturnType<typeof userEvent.setup>) {
  openDialog();
  await goTo(user, "template");
}

/** An account template of the signed-in player (id 2) in the templates list. */
function addAccountTemplate(over: Record<string, unknown> = {}) {
  return useTemplates.getState().add({
    name: "My castle",
    image: IMAGE,
    naturalW: 40,
    naturalH: 25,
    w: 40,
    h: 25,
    gx: 5000,
    gy: 6000,
    remoteId: 7,
    owner: 2,
    remoteImageHash: "castle-hash",
    ...over,
  } as never);
}

beforeEach(() => {
  resetStores();
  resetTemplatesForTests();
  setTemplatesUser(2);
  resetAllianceTemplateImages();
  resetApiMock();
  resetMapContext();
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  signIn(makeUser({ id: 2 }));
  apiMock.getAllianceLeaderboard.mockResolvedValue([]);
  apiMock.getAllianceInvite.mockResolvedValue({ code: "inv-1", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: null, maxUses: null, uses: 0 });
  apiMock.getAllianceProgress.mockResolvedValue({ achievements: [], missions: [] });
  // The last section opens on the treasury.
  apiMock.getAllianceTreasury.mockResolvedValue({ treasury: 0, entries: [] });
  apiMock.getAllianceTemplateImage.mockResolvedValue(IMAGE);
});

describe("alliance template: none set", () => {
  it("tells a member there is none, without a request and without controls", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue(ALLIANCE);
    await openTemplateTab(user);
    expect(screen.getByText("No alliance template yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose template" })).toBeNull();
    expect(apiMock.getAllianceTemplate).not.toHaveBeenCalled();
  });

  it("tells a leader without account templates to save and place one first", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin" });
    // On this device only: the server cannot copy it.
    addAccountTemplate({ remoteId: null, owner: null, remoteImageHash: null });
    await openTemplateTab(user);
    await user.click(screen.getByRole("button", { name: "Choose template" }));
    expect(screen.getByText("Save a template to your account and place it first.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("No alliance template yet")).toBeInTheDocument();
  });

  it("lets a leader choose one of their account templates", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin" });
    apiMock.setAllianceTemplate.mockResolvedValue({ success: true });
    apiMock.getAllianceTemplate.mockResolvedValue(VIEW);
    addAccountTemplate();
    await openTemplateTab(user);
    await user.click(screen.getByRole("button", { name: "Choose template" }));
    const option = screen.getByRole("button", { name: "Use My castle" });
    expect(option).toHaveTextContent("40 × 25");
    await user.click(option);

    expect(apiMock.setAllianceTemplate).toHaveBeenCalledWith(7);
    expect(await screen.findByText("Owl banner")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("Alliance template set");
    // The alliance view is read again: it now carries the template.
    await waitFor(() => expect(apiMock.getMyAlliance).toHaveBeenCalledTimes(2));
  });
});

describe("alliance template: set", () => {
  beforeEach(() => {
    apiMock.getAllianceTemplate.mockResolvedValue(VIEW);
  });

  it("shows a member the template, the shared progress and no leader control", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    await openTemplateTab(user);

    expect(await screen.findByText("Owl banner")).toBeInTheDocument();
    expect(screen.getByText("40 × 25")).toBeInTheDocument();
    expect(screen.getByText("620 of 1,000 px")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Owl banner: 62% painted" })).toHaveAttribute("aria-valuenow", "62");
    expect(screen.getByText(/^Set by Lead Owl, /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show on map" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(apiMock.getAllianceTemplateImage).toHaveBeenCalledWith({ imageHash: "hash-1", imageMime: "image/png" });
  });

  it("lists the board: ranks, my row below the cut, and others last", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    await openTemplateTab(user);

    const board = await screen.findByRole("region", { name: "Contributions" });
    const rows = within(board).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent("Lead Owl");
    expect(rows[0]).toHaveTextContent("300 px");
    expect(rows[0]).toHaveTextContent("30.0%");
    expect(within(rows[0]!).getByLabelText("Rank 1")).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent(LONG_NAME);
    expect(rows[2]).toHaveTextContent("Me");
    expect(rows[2]).toHaveTextContent("4 px");
    expect(rows[2]).toHaveTextContent("0.4%");
    expect(within(rows[2]!).getByLabelText("Rank 73")).toBeInTheDocument();
    expect(rows[2]).toHaveAttribute("aria-current", "true");
    expect(rows[0]).not.toHaveAttribute("aria-current");
    expect(rows[3]).toHaveTextContent("Others");
    expect(rows[3]).toHaveTextContent("116 px");
    expect(rows[3]).toHaveTextContent("11.6%");
  });

  it("marks my row inside the top rows and has no Others row without outside pixels", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    apiMock.getAllianceTemplate.mockResolvedValue({
      ...VIEW,
      board: [{ userId: 2, name: "Me", pixels: 620, percent: 62 }],
      me: undefined,
      others: 0,
    });
    await openTemplateTab(user);
    const rows = within(await screen.findByRole("region", { name: "Contributions" })).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAttribute("aria-current", "true");
  });

  it("says so when nobody has placed a pixel", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    apiMock.getAllianceTemplate.mockResolvedValue({ ...VIEW, progress: { total: 1000, correct: 0, percent: 0 }, board: [], me: undefined, others: 0 });
    await openTemplateTab(user);
    expect(await screen.findByText("No pixels placed yet")).toBeInTheDocument();
    expect(screen.getByText("0 of 1,000 px")).toBeInTheDocument();
  });

  it("offers a retry when it cannot be loaded", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    apiMock.getAllianceTemplate.mockRejectedValueOnce(new Error("down"));
    await openTemplateTab(user);
    expect(await screen.findByText("Couldn't load the alliance template.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Owl banner")).toBeInTheDocument();
  });

  it("lets a leader change it", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", template: SUMMARY });
    apiMock.setAllianceTemplate.mockResolvedValue({ success: true });
    addAccountTemplate();
    await openTemplateTab(user);
    await user.click(await screen.findByRole("button", { name: "Change" }));
    await user.click(screen.getByRole("button", { name: "Use My castle" }));
    expect(apiMock.setAllianceTemplate).toHaveBeenCalledWith(7);
    expect(await screen.findByText("Owl banner")).toBeInTheDocument();
    expect(apiMock.getAllianceTemplate).toHaveBeenCalledTimes(2);
  });

  it("lets a leader remove it after a confirmation", async () => {
    const user = userEvent.setup();
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", template: SUMMARY });
    apiMock.removeAllianceTemplate.mockResolvedValue({ success: true });
    await openTemplateTab(user);
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    const confirm = screen.getByRole("alertdialog", { name: "Remove the alliance template?" });
    expect(apiMock.removeAllianceTemplate).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));

    expect(apiMock.removeAllianceTemplate).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("No alliance template yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose template" })).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("Alliance template removed");
  });
});

describe("alliance template: show on map", () => {
  const PLACED = { name: "Owl banner", imageHash: "hash-1", imageMime: "image/png", naturalW: 40, naturalH: 25, gx: 1_100_000, gy: 670_000, w: 40, h: 25, setAt: SUMMARY.setAt };

  beforeEach(() => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, template: SUMMARY });
    apiMock.getAllianceTemplate.mockResolvedValue(VIEW);
    apiMock.setAllianceTemplateHidden.mockImplementation((hidden: boolean) => Promise.resolve({ success: true, hidden }));
    signIn(makeUser({ id: 2, allianceId: 4 }));
  });

  it("is on the member's map by itself, apart from their own templates: locked, never theirs to upload", async () => {
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    addAccountTemplate();
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(2));
    const [own, shared] = useTemplates.getState().templates;
    expect(own).toMatchObject({ name: "My castle" });
    expect(shared).toMatchObject({
      id: ALLIANCE_TEMPLATE_ID,
      name: "Alliance: Owl banner",
      image: IMAGE,
      gx: 1_100_000,
      gy: 670_000,
      w: 40,
      h: 25,
      locked: true,
      visible: true,
      dirty: false,
      imageDirty: false,
    });
    // It is not a template of the account: nothing uploads it.
    expect(apiMock.createTemplate).not.toHaveBeenCalled();
  });

  it("takes a hidden one back on Show on map, flies there and closes", async () => {
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: true });
    const user = userEvent.setup();
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(useTemplates.getState().templates[0]!.visible).toBe(false);
    await openTemplateTab(user);
    await user.click(await screen.findByRole("button", { name: "Show on map" }));
    await waitFor(() => expect(apiMock.setAllianceTemplateHidden).toHaveBeenCalledWith(false));
    expect(useTemplates.getState().templates[0]!.visible).toBe(true);
    expect(mapContext.flyTo).toHaveBeenCalledTimes(1);
    expect(useMapUi.getState().allianceOpen).toBe(false);
  });

  it("hides it for this account from the templates list, and deleting it there only hides it", async () => {
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    act(() => useTemplates.getState().update(ALLIANCE_TEMPLATE_ID, { visible: false, gx: 5, name: "Mine now" }));
    expect(apiMock.setAllianceTemplateHidden).toHaveBeenCalledWith(true);
    // Hidden, and neither moved nor renamed.
    expect(useTemplates.getState().templates[0]).toMatchObject({ visible: false, gx: 1_100_000, name: "Alliance: Owl banner" });
    act(() => useTemplates.getState().update(ALLIANCE_TEMPLATE_ID, { visible: true, opacity: 0.4 }));
    expect(useTemplates.getState().templates[0]).toMatchObject({ visible: true, opacity: 0.4 });
    act(() => useTemplates.getState().remove(ALLIANCE_TEMPLATE_ID));
    expect(useTemplates.getState().templates).toHaveLength(1);
    expect(useTemplates.getState().templates[0]!.visible).toBe(false);
    expect(apiMock.setAllianceTemplateHidden).toHaveBeenLastCalledWith(true);
  });

  it("shows it again when the server could not save that it is hidden", async () => {
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    apiMock.setAllianceTemplateHidden.mockRejectedValue(new Error("down"));
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    act(() => useTemplates.getState().update(ALLIANCE_TEMPLATE_ID, { visible: false }));
    await waitFor(() => expect(useTemplates.getState().templates[0]!.visible).toBe(true));
  });

  it("remembers the opacity chosen for it in this browser, after it leaves the map and comes back", async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
      removeItem: (key: string) => void saved.delete(key),
    });
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    const first = render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(useTemplates.getState().templates[0]!.opacity).toBe(0.7);
    act(() => useTemplates.getState().update(ALLIANCE_TEMPLATE_ID, { opacity: 0.35 }));
    first.unmount();
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(0));
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(useTemplates.getState().templates[0]!.opacity).toBe(0.35);
    vi.unstubAllGlobals();
  });

  it("leaves the map when the leader removes it, and when the player leaves the alliance", async () => {
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: null, hidden: false });
    act(() => refreshAllianceTemplate());
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(0));

    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    act(() => refreshAllianceTemplate());
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    act(() => {
      signIn(makeUser({ id: 2, allianceId: null }));
    });
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(0));
  });

  it("asks nothing for a player without an alliance", () => {
    signIn(makeUser({ id: 2, allianceId: null }));
    render(<AllianceTemplateSync />);
    expect(apiMock.getAllianceTemplatePlacement).not.toHaveBeenCalled();
    expect(useTemplates.getState().templates).toHaveLength(0);
  });

  it("is not offered as a template a leader can choose", async () => {
    apiMock.getMyAlliance.mockResolvedValue({ ...ALLIANCE, role: "admin", template: SUMMARY });
    apiMock.getAllianceTemplatePlacement.mockResolvedValue({ template: PLACED, hidden: false });
    addAccountTemplate();
    const user = userEvent.setup();
    render(<AllianceTemplateSync />);
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(2));
    await openTemplateTab(user);
    await user.click(await screen.findByRole("button", { name: "Change" }));
    expect(screen.getByRole("button", { name: "Use My castle" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Alliance: Owl banner" })).toBeNull();
  });
});
