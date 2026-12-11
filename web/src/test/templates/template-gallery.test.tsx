/** The template gallery dialog: browse, search, sort, open an entry, add, report, remove, publish, own entries. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";

const raster = vi.hoisted(() => ({
  loadImage: vi.fn<(url: string) => Promise<HTMLImageElement>>(),
}));

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("../components/helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("../components/helpers/ui-mocks")).sonnerModule());
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  ...raster,
}));

import { ApiError, type GalleryEntry, type GalleryLimits } from "@/api/types";
import { GALLERY_SEARCH_DELAY_MS, TemplateGalleryDialog } from "@/templates/TemplateGallery";
import { parseGalleryTags, useGallery } from "@/templates/gallery";
import { resetTemplatesForTests, useTemplates } from "@/templates/store";
import { apiMock, deferred, resetApiMock } from "../components/helpers/api-mock";
import { makeUser, makeUserWithRole } from "../components/helpers/fixtures";
import { mapContext, resetMapContext } from "../components/helpers/map-mock";
import { resetStores, signIn } from "../components/helpers/stores";
import { resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { PNG, makeAccountTemplate, makeTemplate, seedTemplates } from "./helpers";

const LIMITS: GalleryLimits = { maxEntries: 10, minAccountAgeHours: 24, minPixels: 500, titleMin: 3, titleMax: 40, descriptionMax: 200, maxTags: 5, tagMin: 2, tagMax: 16 };

function entry(overrides: Partial<GalleryEntry> = {}): GalleryEntry {
  return {
    id: 1,
    title: "Red mushroom",
    description: "For a forest corner.",
    tags: ["nature", "small"],
    author: { id: 50, name: "Mika" },
    width: 14,
    height: 11,
    gx: 1_037_300,
    gy: 704_300,
    imports: 1234,
    imageHash: "h1",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const page = (entries: GalleryEntry[], next: Partial<{ nextBefore: number | null; nextOffset: number | null }> = {}) => ({ entries, nextBefore: null, nextOffset: null, limits: LIMITS, ...next });

function openGallery() {
  useGallery.setState({ open: true });
  return render(
    <MemoryRouter>
      <TemplateGalleryDialog />
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  resetStores();
  resetApiMock();
  resetToastMock();
  resetMapContext();
  useGallery.setState({ open: false });
  signIn(null);
  await seedTemplates([]);
  apiMock.galleryImageUrl.mockImplementation((e, kind) => (kind === "image" ? PNG : `thumb:${e.id}`));
  raster.loadImage.mockReset().mockResolvedValue({ naturalWidth: 14, naturalHeight: 11 } as HTMLImageElement);
});

describe("parseGalleryTags", () => {
  it("splits on spaces and commas, drops # and repeats, lower case", () => {
    expect(parseGalleryTags(" #Nature, small  nature,,BIG ")).toEqual(["nature", "small", "big"]);
    expect(parseGalleryTags("  ")).toEqual([]);
  });
});

describe("gallery browse", () => {
  it("shows a skeleton grid, then a card per entry with picture, title, author link, size and imports", async () => {
    const answer = deferred<ReturnType<typeof page>>();
    apiMock.getGallery.mockReturnValue(answer.promise);
    openGallery();
    expect(screen.getByRole("status", { name: "Loading…" }).children).toHaveLength(6);
    await act(async () => answer.resolve(page([entry(), entry({ id: 2, title: "Cat", author: { id: 51, name: "Zoë" } })])));
    const cards = within(screen.getByRole("list", { name: "Template gallery" })).getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    expect(first.getByRole("button", { name: "Red mushroom" })).toBeInTheDocument();
    expect(cards[0]!.querySelector("img")).toHaveAttribute("src", "thumb:1");
    expect(first.getByRole("link", { name: "Mika" })).toHaveAttribute("href", "/u/50");
    expect(first.getByText("14 × 11 · 1,234 added")).toBeInTheDocument();
    expect(apiMock.getGallery).toHaveBeenCalledWith({ q: undefined, sort: "new" });
    // Signed out: nothing of "Mine".
    expect(screen.queryByRole("tab", { name: "Mine" })).toBeNull();
  });

  it("searches a moment after the last key, and only the newest answer shows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      apiMock.getGallery.mockResolvedValue(page([entry()]));
      openGallery();
      await screen.findByRole("button", { name: "Red mushroom" });
      const slow = deferred<ReturnType<typeof page>>();
      apiMock.getGallery.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page([entry({ id: 3, title: "Cat" })]));
      await user.type(screen.getByRole("searchbox", { name: "Search title, tag or player" }), "ca");
      expect(apiMock.getGallery).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTime(GALLERY_SEARCH_DELAY_MS));
      expect(apiMock.getGallery).toHaveBeenLastCalledWith({ q: "ca", sort: "new" });
      await user.type(screen.getByRole("searchbox"), "t");
      await act(async () => vi.advanceTimersByTime(GALLERY_SEARCH_DELAY_MS));
      expect(apiMock.getGallery).toHaveBeenLastCalledWith({ q: "cat", sort: "new" });
      expect(await screen.findByRole("button", { name: "Cat" })).toBeInTheDocument();
      // The older answer lands late and is dropped.
      await act(async () => slow.resolve(page([entry({ id: 9, title: "Stale" })])));
      expect(screen.queryByRole("button", { name: "Stale" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sorts by imports and pages with the cursor of each sort", async () => {
    const user = userEvent.setup();
    apiMock.getGallery.mockResolvedValueOnce(page([entry()], { nextBefore: 1 }));
    openGallery();
    await screen.findByRole("button", { name: "Red mushroom" });
    apiMock.getGallery.mockResolvedValueOnce(page([entry({ id: 2, title: "Cat" })]));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(apiMock.getGallery).toHaveBeenLastCalledWith({ q: undefined, sort: "new", before: 1, offset: undefined });
    expect(await screen.findByRole("button", { name: "Cat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Red mushroom" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    apiMock.getGallery.mockResolvedValueOnce(page([entry({ id: 5, title: "Star" })], { nextOffset: 24 }));
    await user.click(screen.getByRole("radio", { name: "Most added" }));
    expect(apiMock.getGallery).toHaveBeenLastCalledWith({ q: undefined, sort: "popular" });
    await screen.findByRole("button", { name: "Star" });
    apiMock.getGallery.mockResolvedValueOnce(page([]));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(apiMock.getGallery).toHaveBeenLastCalledWith({ q: undefined, sort: "popular", before: undefined, offset: 24 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show more" })).toBeNull());
  });

  it("says when nothing is published and offers a retry after a failure", async () => {
    const user = userEvent.setup();
    apiMock.getGallery.mockRejectedValueOnce(new Error("offline"));
    openGallery();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the gallery.");
    apiMock.getGallery.mockResolvedValueOnce(page([]));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Nothing published yet")).toBeInTheDocument();
  });
});

describe("gallery entry", () => {
  async function openEntry(user: ReturnType<typeof userEvent.setup>, overrides: Partial<GalleryEntry> = {}) {
    apiMock.getGallery.mockResolvedValue(page([entry(overrides)]));
    openGallery();
    await user.click(await screen.findByRole("button", { name: "Red mushroom" }));
  }

  it("shows the entry and adds it to the player's templates at its place, then flies there", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    apiMock.importGalleryTemplate.mockResolvedValue({ imports: 1235, counted: true });
    await openEntry(user);
    expect(screen.getByRole("heading", { name: "Red mushroom" })).toBeInTheDocument();
    expect(screen.getByText("For a forest corner.")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Tags" })).getAllByRole("listitem").map((tag) => tag.textContent)).toEqual(["nature", "small"]);
    expect(screen.getByText("[1037, 704] · 300, 300")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add to my templates" }));
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    const [template] = useTemplates.getState().templates;
    expect(template).toMatchObject({ name: "Red mushroom", image: PNG, gx: 1_037_300, gy: 704_300, w: 14, h: 11, naturalW: 14, naturalH: 11, locked: true });
    expect(apiMock.importGalleryTemplate).toHaveBeenCalledWith(1);
    expect(toastMock.success).toHaveBeenCalledWith("Red mushroom imported.");
    expect(mapContext.flyTo).toHaveBeenCalledTimes(1);
    expect(useGallery.getState().open).toBe(false);
    expect(useTemplates.getState()).toMatchObject({ panelOpen: true, expandedId: template!.id });
  });

  it("signed out it still adds, without counting or offering a report", async () => {
    const user = userEvent.setup();
    await openEntry(user);
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add to my templates" }));
    await waitFor(() => expect(useTemplates.getState().templates).toHaveLength(1));
    expect(apiMock.importGalleryTemplate).not.toHaveBeenCalled();
  });

  it("says so when the picture cannot be read", async () => {
    const user = userEvent.setup();
    raster.loadImage.mockRejectedValue(new Error("broken"));
    await openEntry(user);
    await user.click(screen.getByRole("button", { name: "Add to my templates" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't add that template."));
    expect(useTemplates.getState().templates).toHaveLength(0);
  });

  it("a player reports another player's entry; Back returns to the list", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    apiMock.reportGalleryTemplate.mockResolvedValue({ success: true });
    await openEntry(user);
    expect(screen.queryByRole("button", { name: "Remove from gallery" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Report" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Report this template?" });
    await user.click(within(dialog).getByRole("button", { name: "Report" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Report sent."));
    expect(apiMock.reportGalleryTemplate).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Red mushroom" })).toBeInTheDocument();
    expect(apiMock.getGallery).toHaveBeenCalledTimes(1);
  });

  it("a second open report about the same player gets its own message", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    apiMock.reportGalleryTemplate.mockRejectedValue(new ApiError(409, "Already reported", { error: "Already reported", status: 409 }));
    await openEntry(user);
    await user.click(screen.getByRole("button", { name: "Report" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Report" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("You already have an open report about this player."));
  });

  it("staff take an entry down and the list is read again", async () => {
    const user = userEvent.setup();
    signIn(makeUserWithRole("moderator", { id: 3 }));
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    apiMock.deleteGalleryTemplate.mockResolvedValue({ success: true });
    await openEntry(user);
    await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remove this template?" });
    expect(dialog).toHaveTextContent("Red mushroom leaves the gallery and its author is told.");
    apiMock.getGallery.mockResolvedValue(page([]));
    await user.click(within(dialog).getByRole("button", { name: "Remove from gallery" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Removed from the gallery."));
    expect(apiMock.deleteGalleryTemplate).toHaveBeenCalledWith(1);
    expect(await screen.findByText("Nothing published yet")).toBeInTheDocument();
  });

  it("the author gets Delete in place of Report", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 50 }));
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    await openEntry(user);
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });
});

describe("gallery mine", () => {
  async function openMine(user: ReturnType<typeof userEvent.setup>, mine: GalleryEntry[] = []) {
    apiMock.getGallery.mockResolvedValue(page([]));
    apiMock.getMyGallery.mockResolvedValue({ entries: mine, limits: LIMITS });
    openGallery();
    await user.click(await screen.findByRole("tab", { name: "Mine" }));
  }

  it("publishes an account template with its title, description and tags", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    // The account sync stays in flight: the list is what this browser holds.
    apiMock.getTemplates.mockReturnValue(new Promise(() => {}));
    resetTemplatesForTests();
    await seedTemplates([makeAccountTemplate(7, { id: "a", name: "Castle", remoteId: 12 }), makeTemplate({ id: "b", name: "Device only" })], { user: 7 });
    apiMock.publishGalleryTemplate.mockResolvedValue({ entry: entry({ id: 9, title: "Castle" }) });
    await openMine(user);
    const form = within(await screen.findByRole("form", { name: "Publish a template" }));
    // Only the template the account holds can be chosen.
    expect(within(form.getByRole("combobox", { name: "Template" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose one", "Castle"]);
    expect(form.getByRole("button", { name: "Publish" })).toBeDisabled();
    await user.selectOptions(form.getByRole("combobox", { name: "Template" }), "Castle");
    expect(form.getByRole("textbox", { name: "Title" })).toHaveValue("Castle");
    await user.type(form.getByRole("textbox", { name: "Description" }), " A big one ");
    await user.type(form.getByRole("textbox", { name: /Tags/ }), "#Fort, x");
    expect(form.getByText("Use up to 5 tags of 2 to 16 letters, digits or hyphens.")).toBeInTheDocument();
    expect(form.getByRole("button", { name: "Publish" })).toBeDisabled();
    await user.type(form.getByRole("textbox", { name: /Tags/ }), "l");
    apiMock.getMyGallery.mockResolvedValue({ entries: [entry({ id: 9, title: "Castle", author: { id: 7, name: "Alice" } })], limits: LIMITS });
    await user.click(form.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Published."));
    expect(apiMock.publishGalleryTemplate).toHaveBeenCalledWith({ templateId: 12, title: "Castle", description: "A big one", tags: ["fort", "xl"] });
    expect(await screen.findByText("1 of 10")).toBeInTheDocument();
  });

  it("explains a refused publish by its status", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    // The account sync stays in flight: the list is what this browser holds.
    apiMock.getTemplates.mockReturnValue(new Promise(() => {}));
    resetTemplatesForTests();
    await seedTemplates([makeAccountTemplate(7, { id: "a", name: "Castle", remoteId: 12 })], { user: 7 });
    apiMock.publishGalleryTemplate.mockRejectedValue(new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 }));
    await openMine(user);
    const form = within(await screen.findByRole("form", { name: "Publish a template" }));
    await user.selectOptions(form.getByRole("combobox", { name: "Template" }), "Castle");
    await user.click(form.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Publishing needs an account at least 24 hours old with 500 pixels painted."));
  });

  it("without an account template it says what is needed", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    await openMine(user);
    expect(await screen.findByText("Templates saved to your account can be published. You have none yet.")).toBeInTheDocument();
    expect(screen.getByText("Nothing published yet")).toBeInTheDocument();
  });

  it("lists own entries, marks one staff removed, and deletes after a confirm", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ id: 7 }));
    await openMine(user, [entry({ id: 4, title: "Star" }), entry({ id: 6, title: "Old logo", removed: true })]);
    const mine = within(await screen.findByRole("region", { name: "Published by you" }));
    expect(mine.getByText("1 of 10")).toBeInTheDocument();
    expect(mine.getByText("Removed by staff")).toBeInTheDocument();
    apiMock.deleteGalleryTemplate.mockResolvedValue({ success: true });
    await user.click(mine.getByRole("button", { name: "Delete Star" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete from the gallery?" });
    expect(dialog).toHaveTextContent("Star leaves the gallery. Your own template stays.");
    apiMock.getMyGallery.mockResolvedValue({ entries: [], limits: LIMITS });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(apiMock.deleteGalleryTemplate).toHaveBeenCalledWith(4));
    await waitFor(() => expect(mine.queryByText("Star")).toBeNull());
  });
});
