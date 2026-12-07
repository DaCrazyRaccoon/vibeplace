/**
 * templates/TemplateRestore.tsx: the staff button "Restore on canvas" in a
 * template row: who sees it, when it is disabled, the count before the
 * confirm, and what a run does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("../components/helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("../components/helpers/ui-mocks")).useMobileModule());
vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const { mapModule } = await import("../components/helpers/map-mock");
  return { ...queue, ...mapModule() };
});
/* Measuring needs a canvas: the test only checks that it is asked for. */
const measureTemplate = vi.hoisted(() => vi.fn<(id: string) => Promise<void>>());
const templateGrid = vi.hoisted(() => vi.fn<() => Promise<never>>());
vi.mock("@/templates/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/analysis")>()),
  measureTemplate,
  templateGrid,
}));

import { ApiError, type TemplateMeta, type TemplateRestorePreview, type UserRole } from "@/api/types";
import type { Template } from "@/templates/model";
import { useTemplates } from "@/templates/store";
import { TemplatesPanel } from "@/templates/TemplatesPanel";
import { apiMock, deferred, resetApiMock } from "../components/helpers/api-mock";
import { installPointerPolyfills } from "../components/helpers/dom";
import { makeUserWithRole } from "../components/helpers/fixtures";
import { createFakeMap, mapContext, resetMapContext } from "../components/helpers/map-mock";
import { signIn } from "../components/helpers/stores";
import { mobileState, resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { makeAccountTemplate, makeTemplate, seedTemplates } from "./helpers";

installPointerPolyfills();

const USER_ID = 42;
const LIMITS = { maxTemplates: 30, maxImageBytes: 2 * 1024 * 1024, maxImagePixels: 4_000_000, maxSide: 4000 };

function metaOf(t: Template): TemplateMeta {
  return {
    id: t.remoteId!, name: t.name, imageHash: t.remoteImageHash!, imageMime: "image/png", naturalW: t.naturalW, naturalH: t.naturalH,
    gx: t.gx, gy: t.gy, w: t.w, h: t.h, opacity: t.opacity, visible: t.visible, locked: t.locked, aspectLock: t.aspectLock,
    easyPaint: t.easyPaint, disabled: t.disabled, sortOrder: t.sortOrder, updatedAt: t.remoteUpdatedAt!,
  };
}

/** Signed in as `role` with one template, its row open. */
async function open(role: UserRole, template: Template) {
  signIn(makeUserWithRole(role, { id: USER_ID }));
  apiMock.getTemplates.mockResolvedValue({ templates: template.remoteId != null ? [metaOf(template)] : [], limits: LIMITS });
  // A template that is not on the account yet, or has a change to save, stays so: the save never answers.
  apiMock.createTemplate.mockReturnValue(new Promise(() => {}));
  apiMock.updateTemplate.mockReturnValue(new Promise(() => {}));
  await seedTemplates([template], { user: USER_ID });
  await waitFor(() => expect(apiMock.getTemplates).toHaveBeenCalled());
  await act(async () => {});
  useTemplates.getState().setPanelOpen(true);
  useTemplates.getState().setExpanded(template.id);
  render(
    <MemoryRouter>
      <TemplatesPanel />
    </MemoryRouter>,
  );
}

const counts = (over: Partial<TemplateRestorePreview> = {}): TemplateRestorePreview => ({
  total: 20_000, wrong: 12_000, missing: 345, toRestore: 12_345, kept: 0, cap: 250_000, overCap: false, ...over,
});
const button = () => screen.getByRole("button", { name: "Restore on canvas" });
const dialog = () => screen.getByRole("alertdialog", { name: "Restore from template" });

beforeEach(() => {
  resetApiMock();
  resetToastMock();
  mobileState.value = false;
  resetMapContext(createFakeMap({ zoom: 12, center: { lng: 0, lat: 0 } }));
  measureTemplate.mockReset();
  measureTemplate.mockResolvedValue();
  templateGrid.mockReset();
  templateGrid.mockReturnValue(new Promise(() => {}));
});

describe("Restore on canvas: who sees it and when it works", () => {
  it("is not there for a player", async () => {
    await open("user", makeAccountTemplate(USER_ID));
    expect(screen.getByRole("button", { name: "Move or resize" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore on canvas" })).toBeNull();
  });

  it.each(["moderator", "admin", "owner"] as const)("is there and enabled for %s when the template is on the account", async (role) => {
    await open(role, makeAccountTemplate(USER_ID));
    expect(button()).toBeEnabled();
    expect(screen.queryByText("Save it to your account first.")).toBeNull();
  });

  it("is disabled with the reason while the template is not on the account", async () => {
    await open("moderator", makeTemplate());
    expect(button()).toBeDisabled();
    expect(screen.getByText("Save it to your account first.")).toBeInTheDocument();
  });

  it("is disabled with the reason for a template placed at another size than its image", async () => {
    await open("moderator", makeAccountTemplate(USER_ID, { w: 80, h: 40 }));
    expect(button()).toBeDisabled();
    expect(screen.getByText("Only at the image's own size.")).toBeInTheDocument();
  });

  it("is disabled with the reason while a change is still being saved", async () => {
    await open("moderator", makeAccountTemplate(USER_ID, { dirty: true }));
    expect(button()).toBeDisabled();
    expect(screen.getByText("Saving to your account…")).toBeInTheDocument();
  });
});

describe("Restore on canvas: count, confirm, run", () => {
  it("shows the counts, then repaints, refreshes the tiles and measures the template again", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts({ kept: 2 }));
    const run = deferred<{ restored: number; replaced: number; kept: number; batchId: string | null }>();
    apiMock.restoreFromTemplate.mockReturnValue(run.promise);

    await user.click(button());
    expect(apiMock.previewTemplateRestore).toHaveBeenCalledWith(7);
    const box = within(dialog());
    expect(box.getByText("12,345 pixels will be repainted: 12,000 wrong, 345 missing.")).toBeInTheDocument();
    expect(box.getByText("2 staff pixels stay.")).toBeInTheDocument();
    expect(box.getByText("It is written to the moderation log. To undo it, restore its batch in the recycle bin.")).toBeInTheDocument();
    expect(apiMock.restoreFromTemplate).not.toHaveBeenCalled();

    const confirm = box.getByRole("button", { name: "Restore 12,345 px" });
    await user.click(confirm);
    // Running: no second submit, and the dialog cannot be left.
    expect(confirm).toBeDisabled();
    expect(box.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(apiMock.restoreFromTemplate).toHaveBeenCalledTimes(1);
    expect(apiMock.restoreFromTemplate).toHaveBeenCalledWith(7, 12_345);

    await act(async () => run.resolve({ restored: 12_345, replaced: 12_000, kept: 2, batchId: "b1" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(toastMock.success).toHaveBeenCalledWith("12,345 pixels repainted.");
    expect(mapContext.refreshPixelTiles).toHaveBeenCalledTimes(1);
    expect(measureTemplate).toHaveBeenCalledWith("t1");
    expect(button()).toBeEnabled();
  });

  it("says that no batch is made when only empty spots are filled", async () => {
    const user = userEvent.setup();
    await open("admin", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts({ wrong: 0, missing: 1, toRestore: 1 }));
    await user.click(button());
    const box = within(dialog());
    expect(box.getByText("1 pixel will be repainted: 0 wrong, 1 missing.")).toBeInTheDocument();
    expect(box.getByText("It is written to the moderation log. Nothing is replaced, so the recycle bin gets no batch.")).toBeInTheDocument();
    expect(box.getByRole("button", { name: "Restore 1 px" })).toBeEnabled();
  });

  it("the button is busy while it counts and takes no second click", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    const answer = deferred<TemplateRestorePreview>();
    apiMock.previewTemplateRestore.mockReturnValue(answer.promise);
    await user.click(button());
    const busy = screen.getByRole("button", { name: "Counting…" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    await user.click(busy);
    expect(apiMock.previewTemplateRestore).toHaveBeenCalledTimes(1);
    await act(async () => answer.resolve(counts()));
    expect(dialog()).toBeInTheDocument();
  });

  it("nothing to restore: an info toast and no dialog", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts({ wrong: 0, missing: 0, toRestore: 0 }));
    await user.click(button());
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith("Nothing to restore: the canvas matches this template."));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("over the cap: the dialog explains the limit and has no confirm button", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts({ wrong: 1_180_402, missing: 104_519, toRestore: 1_284_921, overCap: true }));
    await user.click(button());
    const box = within(dialog());
    expect(box.getByText("1,284,921 pixels differ. One restore repaints at most 250,000. Use a smaller template.")).toBeInTheDocument();
    expect(box.queryByRole("button", { name: /^Restore/ })).toBeNull();
    await user.click(box.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apiMock.restoreFromTemplate).not.toHaveBeenCalled();
  });

  it("409: the dialog stays open with the new counts, and the next confirm sends them", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts());
    const moved = counts({ wrong: 20, missing: 4, toRestore: 24 });
    apiMock.restoreFromTemplate
      .mockRejectedValueOnce(new ApiError(409, "The canvas changed since the preview", { error: "The canvas changed since the preview", status: 409, ...moved }))
      .mockResolvedValueOnce({ restored: 24, replaced: 20, kept: 0, batchId: "b2" });
    await user.click(button());
    await user.click(within(dialog()).getByRole("button", { name: "Restore 12,345 px" }));

    const box = within(await screen.findByRole("alertdialog", { name: "Restore from template" }));
    expect(await box.findByText("24 pixels will be repainted: 20 wrong, 4 missing.")).toBeInTheDocument();
    expect(box.getByText("The canvas changed. Check the new count.")).toBeInTheDocument();
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(mapContext.refreshPixelTiles).not.toHaveBeenCalled();

    await user.click(box.getByRole("button", { name: "Restore 24 px" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("24 pixels repainted."));
    expect(apiMock.restoreFromTemplate).toHaveBeenLastCalledWith(7, 24);
  });

  it("an error closes the dialog and shows the server's message", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockResolvedValue(counts());
    apiMock.restoreFromTemplate.mockRejectedValue(new ApiError(429, "Too many restores (max 20 an hour). Please try again later."));
    await user.click(button());
    await user.click(within(dialog()).getByRole("button", { name: "Restore 12,345 px" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Too many restores (max 20 an hour). Please try again later."));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mapContext.refreshPixelTiles).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });

  it("a failed count shows the server's message", async () => {
    const user = userEvent.setup();
    await open("moderator", makeAccountTemplate(USER_ID));
    apiMock.previewTemplateRestore.mockRejectedValue(new ApiError(400, "This template crosses the edge of the map"));
    await user.click(button());
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("This template crosses the edge of the map"));
    expect(button()).toBeEnabled();
  });
});
