/**
 * templates/TemplatesPanel.tsx: the list of the player's templates (desktop
 * side panel, phone bottom sheet), its rows and their actions. The store is
 * the real one, loaded from an in-memory copy of this browser's templates.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
/* Reading a picked file needs createImageBitmap and a canvas. */
const imageFromFile = vi.hoisted(() => vi.fn<(file: Blob) => Promise<{ image: string; w: number; h: number }>>());
/* Counting an image's colours needs a canvas: the grid comes from the test. */
const templateGrid = vi.hoisted(() => vi.fn<() => Promise<{ image: string; w: number; h: number; indices: Int16Array }>>());
const stepMissingPixel = vi.hoisted(() => vi.fn<(t: unknown, color: number, back?: boolean) => { gx: number; gy: number; at: number; count: number } | null>());
vi.mock("@/templates/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/analysis")>()),
  templateGrid,
  stepMissingPixel,
}));
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  imageFromFile,
}));

import { ApiError, type TemplateMeta } from "@/api/types";
import { useMapUi } from "@/components/map/map-ui-store";
import { globalPixelToLngLat } from "@/game/coords";
import { PALETTE } from "@/game/palette";
import { usePaintQueue } from "@/map/paint-queue";
import { ALLIANCE_TEMPLATE_ID } from "@/templates/alliance-sync";
import { TEMPLATE_LIMITS, type Template } from "@/templates/model";
import { ImageFileError } from "@/templates/raster";
import { zoomToFit } from "@/templates/share";
import { TEMPLATE_SETTINGS_KEY, useTemplates } from "@/templates/store";
import { TemplatesPanel } from "@/templates/TemplatesPanel";
import { apiMock, deferred, resetApiMock } from "../components/helpers/api-mock";
import { installPointerPolyfills } from "../components/helpers/dom";
import { makeUser } from "../components/helpers/fixtures";
import { createFakeMap, mapContext, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { signIn } from "../components/helpers/stores";
import { mobileState, resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { pending } from "../helpers/api-fake";
import { PNG, makeAccountTemplate, makeProgress, makeTemplate, seedTemplates, templateById } from "./helpers";

installPointerPolyfills();

const USER_ID = 42;
const LIMITS = { maxTemplates: 30, maxImageBytes: 2 * 1024 * 1024, maxImagePixels: 4_000_000, maxSide: 4000 };

/** The account's copy of a template, in step with the local record. */
function metaOf(t: Template): TemplateMeta {
  return {
    id: t.remoteId!,
    name: t.name,
    imageHash: t.remoteImageHash!,
    imageMime: "image/png",
    naturalW: t.naturalW,
    naturalH: t.naturalH,
    gx: t.gx,
    gy: t.gy,
    w: t.w,
    h: t.h,
    opacity: t.opacity,
    visible: t.visible,
    locked: t.locked,
    aspectLock: t.aspectLock,
    easyPaint: t.easyPaint,
    disabled: t.disabled,
    sortOrder: t.sortOrder,
    updatedAt: t.remoteUpdatedAt!,
  };
}

/** Signed in, with `templates` already on the account; resolves once the first sync pass is over. */
async function seedAccount(templates: Template[], limits = LIMITS) {
  signIn(makeUser({ id: USER_ID }));
  apiMock.getTemplates.mockResolvedValue({ templates: templates.filter((t) => t.remoteId != null).map(metaOf), limits });
  await seedTemplates(templates, { user: USER_ID });
  await waitFor(() => expect(apiMock.getTemplates).toHaveBeenCalled());
  await act(async () => {});
}

function renderPanel(open = true) {
  if (open) useTemplates.getState().setPanelOpen(true);
  return render(
    <MemoryRouter>
      <TemplatesPanel />
    </MemoryRouter>,
  );
}

const panel = () => screen.getByRole("dialog", { name: "Templates" });
/** A row's summary button: named by what it shows, the template's name first. */
const summary = (name = "Castle") => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const row = (name = "Castle") => summary(name).closest("li")!;
const inRow = (name = "Castle") => within(row(name));
const state = () => useTemplates.getState();

let map: FakeMap;

beforeEach(() => {
  resetApiMock();
  resetToastMock();
  mobileState.value = false;
  map = createFakeMap({ zoom: 12, center: { lng: 0, lat: 0 } });
  resetMapContext(map);
  imageFromFile.mockReset();
  templateGrid.mockReset();
  stepMissingPixel.mockReset();
  templateGrid.mockReturnValue(new Promise(() => {}));
  usePaintQueue.setState(usePaintQueue.getInitialState(), true);
});

describe("TemplatesPanel, desktop side panel and phone sheet", () => {
  it("renders nothing while closed", async () => {
    await seedTemplates([makeTemplate()]);
    const { container } = renderPanel(false);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("desktop: a non-modal map panel that the close button closes", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const dialog = panel();
    // Non-modal: the map behind stays usable and its shortcuts keep working.
    expect(dialog).toHaveAttribute("data-map-panel");
    expect(dialog).not.toHaveAttribute("aria-modal");
    expect(within(dialog).getByRole("heading", { name: "Templates" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close templates" }));
    expect(state().panelOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("desktop: the panel is what the toolbar button controls, and takes the focus when it opens", async () => {
    await seedTemplates([makeTemplate()]);
    renderPanel();
    expect(panel()).toHaveAttribute("id", "templates-panel");
    expect(panel()).toHaveAttribute("tabindex", "-1");
    expect(panel()).toHaveFocus();
  });

  it("desktop: closing gives the focus back to where it was", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    try {
      opener.focus();
      renderPanel();
      expect(panel()).toHaveFocus();
      await user.click(within(panel()).getByRole("button", { name: "Close templates" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener).toHaveFocus();
    } finally {
      opener.remove();
    }
  });

  it("desktop: closing leaves the focus alone when it has moved on to something outside the panel", async () => {
    await seedTemplates([makeTemplate()]);
    const opener = document.createElement("button");
    const other = document.createElement("button");
    document.body.append(opener, other);
    try {
      opener.focus();
      renderPanel();
      other.focus();
      act(() => state().setPanelOpen(false));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(other).toHaveFocus();
    } finally {
      opener.remove();
      other.remove();
    }
  });

  it("phone: a bottom sheet with the same list, closed with Escape", async () => {
    const user = userEvent.setup();
    mobileState.value = true;
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const sheet = await screen.findByRole("dialog", { name: "Templates" });
    expect(sheet).not.toHaveAttribute("data-map-panel");
    expect(sheet).toContainElement(summary());
    // Screen readers get what templates are for, not a second title.
    expect(sheet).toHaveAccessibleDescription(/pins an image on the map as a guide/);
    // Only the list scrolls: the title and the close button stay in reach.
    const scroller = within(sheet).getByRole("list", { name: "Templates" }).closest(".overflow-y-auto")!;
    expect(sheet).toContainElement(scroller as HTMLElement);
    expect(scroller).not.toBe(sheet);
    expect(scroller).not.toContainElement(within(sheet).getByRole("heading", { name: "Templates" }));
    expect(within(sheet).getByRole("button", { name: "Add image" })).toBeInTheDocument();
    // The desktop close button is not there: the sheet has its own.
    expect(within(sheet).queryByRole("button", { name: "Close templates" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(state().panelOpen).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("phone: stays out of the page while closed", async () => {
    mobileState.value = true;
    await seedTemplates([makeTemplate()]);
    renderPanel(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Castle")).toBeNull();
  });
});

describe("TemplatesPanel list states", () => {
  it("says it is loading until this browser's templates are read", () => {
    renderPanel();
    expect(panel()).toHaveTextContent("Loading templates…");
    expect(screen.queryByText("No templates yet")).toBeNull();
    expect(screen.queryByRole("list", { name: "Templates" })).toBeNull();
  });

  it("empty: says so once, next to the two ways to add one, and shows no list, note or display options", async () => {
    await seedTemplates([]);
    renderPanel();
    expect(screen.getByText("No templates yet")).toBeInTheDocument();
    expect(screen.getByText("No templates yet").parentElement).toHaveTextContent(/^No templates yet$/);
    expect(screen.getByRole("button", { name: "Add image" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Import code" })).toBeEnabled();
    expect(screen.queryByRole("list", { name: "Templates" })).toBeNull();
    expect(screen.queryByText("Display")).toBeNull();
    // Nothing to lose yet: no sign-in nudge.
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("lists every template by its place in the list", async () => {
    await seedTemplates([
      makeTemplate({ id: "t3", name: "Boat", sortOrder: 2 }),
      makeTemplate({ sortOrder: 0 }),
      makeTemplate({ id: "t2", name: "Dragon", sortOrder: 1 }),
    ]);
    renderPanel();
    const list = screen.getByRole("list", { name: "Templates" });
    const summaries = [...list.querySelectorAll("button[aria-controls]")];
    expect(summaries.map((b) => b.querySelector("[title]")!.textContent)).toEqual(["Castle", "Dragon", "Boat"]);
    // Named by its content: no label hides the numbers from a screen reader.
    for (const button of summaries) expect(button).not.toHaveAttribute("aria-label");
    expect(within(list).getByRole("button", { name: /^Dragon.*40 × 20/ })).toBe(summaries[1]);
  });

  it("'Import code' opens the import dialog on an empty field", async () => {
    const user = userEvent.setup();
    await seedTemplates([]);
    renderPanel();
    expect(state().importCode).toBeNull();
    await user.click(screen.getByRole("button", { name: "Import code" }));
    expect(state().importCode).toBe("");
  });
});

describe("TemplatesPanel row summary", () => {
  it("shows the name, the size, the percent painted and the pixels left", async () => {
    await seedTemplates([makeTemplate({ name: "Castle", w: 1200, h: 20, naturalW: 1200 })]);
    act(() => state().setProgress("t1", makeProgress({ total: 24_000, correct: 12_500 })));
    renderPanel();
    const button = summary();
    expect(within(button).getByText("Castle")).toHaveAttribute("title", "Castle");
    expect(button).toHaveTextContent(`${(1200).toLocaleString()} × 20 · ${(11_500).toLocaleString()} left`);
    expect(button).toHaveTextContent("52%");
    const bar = inRow().getByRole("progressbar", { name: "Castle: 52% painted" });
    expect(bar).toHaveAttribute("aria-valuenow", "52");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveClass("bg-text-muted/30");
    expect(bar.firstElementChild).toHaveStyle({ transform: "scaleX(0.52)" });
  });

  it("shows '-' for the percent and the pixels left until the template is measured", async () => {
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const button = summary();
    // "-" twice: pixels left (after the size, which never changes) and the percent.
    expect(button).toHaveTextContent("Castle40 × 20 · --");
    expect(button).not.toHaveTextContent("%");
    expect(button).not.toHaveTextContent("left");
    expect(inRow().getByRole("progressbar", { name: "Castle" })).toHaveAttribute("aria-valuenow", "0");
  });

  it("uses the singular for one pixel left and never rounds up to 100%", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => state().setProgress("t1", makeProgress({ total: 800, correct: 799 })));
    renderPanel();
    const button = summary();
    expect(button).toHaveTextContent("40 × 20 · 1 left");
    expect(button).toHaveTextContent("99%");
  });

  it("says 'Finished' at 100% and turns the bar green", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => state().setProgress("t1", makeProgress({ total: 800, correct: 800 })));
    renderPanel();
    const button = summary();
    expect(button).toHaveTextContent("40 × 20 · Finished");
    expect(button).toHaveTextContent("100%");
    const fill = inRow().getByRole("progressbar").firstElementChild!;
    expect(fill).toHaveClass("bg-success");
    expect(fill).not.toHaveClass("bg-primary");
  });

  it("follows the progress as it is measured again", async () => {
    await seedTemplates([makeTemplate()]);
    renderPanel();
    act(() => state().setProgress("t1", makeProgress({ total: 800, correct: 200 })));
    expect(summary()).toHaveTextContent("25%");
    act(() => state().setProgress("t1", makeProgress({ total: 800, correct: 600 })));
    expect(summary()).toHaveTextContent("75%");
    expect(summary()).toHaveTextContent("200 left");
  });

  it("dims the picture of a hidden template", async () => {
    await seedTemplates([makeTemplate(), makeTemplate({ id: "t2", name: "Dragon", visible: false })]);
    renderPanel();
    const picture = (name: string) => row(name).querySelector("img")!;
    expect(picture("Castle")).toHaveAttribute("src", PNG);
    expect(picture("Castle").parentElement).not.toHaveClass("opacity-50");
    expect(picture("Dragon").parentElement).toHaveClass("opacity-50");
  });
});

describe("TemplatesPanel row actions", () => {
  it("'Go to' flies to the middle of the template at a zoom that fits it", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate({ gx: 1_024_000, gy: 1_024_000, w: 40, h: 20 })]);
    renderPanel();
    const goTo = inRow().getByRole("button", { name: "Go to Castle" });
    expect(goTo).toHaveAttribute("title", "Go to");
    await user.click(goTo);
    expect(mapContext.flyTo).toHaveBeenCalledTimes(1);
    expect(mapContext.flyTo).toHaveBeenCalledWith(globalPixelToLngLat(1_024_020, 1_024_010), zoomToFit(40, 20));
    // Desktop: the panel stays beside the map.
    expect(state().panelOpen).toBe(true);
  });

  it("'Go to' on a phone also closes the sheet that covers the map", async () => {
    const user = userEvent.setup();
    mobileState.value = true;
    await seedTemplates([makeTemplate()]);
    renderPanel();
    await user.click(await screen.findByRole("button", { name: "Go to Castle" }));
    expect(mapContext.flyTo).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(state().panelOpen).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("hides and shows the template", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const hide = inRow().getByRole("button", { name: "Hide Castle" });
    expect(hide).toHaveAttribute("title", "Hide");
    await user.click(hide);
    expect(templateById("t1")!.visible).toBe(false);
    const show = inRow().getByRole("button", { name: "Show Castle" });
    expect(show).toHaveAttribute("title", "Show");
    // The state shows as a tint, not as a pressed toggle: the label already says what a press does.
    expect(show).toHaveClass("bg-surface-raised", "text-text");
    expect(show).not.toHaveAttribute("aria-pressed");
    expect(inRow().queryByRole("button", { name: "Hide Castle" })).toBeNull();
    await user.click(show);
    expect(templateById("t1")!.visible).toBe(true);
    const hideAgain = inRow().getByRole("button", { name: "Hide Castle" });
    expect(hideAgain).not.toHaveClass("bg-surface-raised");
    expect(hideAgain).not.toHaveAttribute("aria-pressed");
  });

  it("has no lock button: a template moves only through 'Move or resize'", async () => {
    await seedTemplates([makeTemplate({ locked: true })]);
    renderPanel();
    expect(inRow().queryByRole("button", { name: /lock/i })).toBeNull();
  });

  it("acts on its own row only", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate(), makeTemplate({ id: "t2", name: "Dragon" })]);
    renderPanel();
    await user.click(inRow("Dragon").getByRole("button", { name: "Hide Dragon" }));
    expect(templateById("t2")).toMatchObject({ visible: false });
    expect(templateById("t1")).toMatchObject({ visible: true });
  });

  it("'Share' opens the share dialog for that template", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate(), makeTemplate({ id: "t2", name: "Dragon" })]);
    renderPanel();
    expect(state().sharingId).toBeNull();
    await user.click(inRow("Dragon").getByRole("button", { name: "Share Dragon" }));
    expect(state().sharingId).toBe("t2");
  });

  it("'Delete' asks first; Cancel keeps the template", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    await user.click(inRow().getByRole("button", { name: "Delete Castle" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Delete this template?" });
    expect(confirm).toHaveTextContent("Castle will be removed from this device.");
    expect(templateById("t1")).toBeDefined();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(templateById("t1")).toBeDefined();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("'Delete' removes the template once confirmed", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate(), makeTemplate({ id: "t2", name: "Dragon" })]);
    act(() => state().setProgress("t1", makeProgress()));
    renderPanel();
    await user.click(inRow().getByRole("button", { name: "Delete Castle" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Delete this template?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(templateById("t1")).toBeUndefined();
    expect(state().progress).toEqual({});
    expect(toastMock.success).toHaveBeenCalledWith("Template deleted");
    expect(screen.queryByRole("button", { name: /^Castle/ })).toBeNull();
    expect(summary("Dragon")).toBeInTheDocument();
  });

  it("'Delete' says an account template leaves the account too, and deletes the account copy", async () => {
    const user = userEvent.setup();
    await seedAccount([makeAccountTemplate(USER_ID)]);
    apiMock.deleteTemplate.mockResolvedValue({ success: true } as never);
    apiMock.getTemplates.mockResolvedValue({ templates: [], limits: LIMITS });
    renderPanel();
    await user.click(inRow().getByRole("button", { name: "Delete Castle" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Delete this template?" });
    expect(confirm).toHaveTextContent("Castle will be removed from your account and this device.");
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect(templateById("t1")).toBeUndefined();
    await waitFor(() => expect(apiMock.deleteTemplate).toHaveBeenCalledWith(7), { timeout: 3000 });
    await act(async () => {});
  });
});

describe("TemplatesPanel row details", () => {
  it("opens and closes a row's details; one row is open at a time", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate(), makeTemplate({ id: "t2", name: "Dragon" })]);
    renderPanel();
    const castle = summary();
    const dragon = summary("Dragon");
    expect(castle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("slider", { name: /Opacity/ })).toBeNull();

    await user.click(castle);
    expect(castle).toHaveAttribute("aria-expanded", "true");
    expect(state().expandedId).toBe("t1");
    const details = document.getElementById(castle.getAttribute("aria-controls")!)!;
    expect(row()).toContainElement(details);
    expect(within(details).getByRole("textbox", { name: "Name" })).toHaveValue("Castle");
    expect(within(details).getByRole("slider", { name: /Opacity/ })).toHaveValue("70");
    expect(within(details).queryByRole("switch", { name: /Easy paint/ })).toBeNull();
    expect(within(details).getByRole("button", { name: "Move or resize" })).toBeEnabled();
    expect(within(details).getByText("Colours")).toBeInTheDocument();

    await user.click(dragon);
    expect(dragon).toHaveAttribute("aria-expanded", "true");
    expect(castle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByRole("textbox", { name: "Name" })).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Dragon");

    await user.click(dragon);
    expect(dragon).toHaveAttribute("aria-expanded", "false");
    expect(state().expandedId).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  });

  it("renames on blur or Enter, and keeps the old name when the field is left empty", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    const field = screen.getByRole("textbox", { name: "Name" });
    expect(field).toHaveAttribute("maxlength", String(TEMPLATE_LIMITS.nameMax));
    await user.clear(field);
    await user.type(field, "Keep");
    // Not saved while typing.
    expect(templateById("t1")!.name).toBe("Castle");
    await user.tab();
    expect(templateById("t1")!.name).toBe("Keep");
    expect(summary("Keep")).toBeInTheDocument();

    const again = screen.getByRole("textbox", { name: "Name" });
    await user.clear(again);
    await user.type(again, "Tower{Enter}");
    expect(templateById("t1")!.name).toBe("Tower");
    expect(again).not.toHaveFocus();

    await user.clear(again);
    await user.type(again, "   ");
    await user.tab();
    expect(templateById("t1")!.name).toBe("Tower");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Tower");
  });

  it("Escape in the name field drops the edit and does not close the panel", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    act(() => state().setExpanded("t1"));
    const onKeyDown = vi.fn();
    render(
      <MemoryRouter>
        {/* Stands for whatever closes the panel on Escape further up. */}
        <div onKeyDown={onKeyDown}>
          <TemplatesPanel />
        </div>
      </MemoryRouter>,
    );
    act(() => state().setPanelOpen(true));
    const field = screen.getByRole("textbox", { name: "Name" });
    await user.clear(field);
    await user.type(field, "Tower");
    onKeyDown.mockClear();
    await user.keyboard("{Escape}");
    expect(field).toHaveValue("Castle");
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(state().panelOpen).toBe(true);
    // Leaving the field afterwards saves nothing.
    await user.tab();
    expect(templateById("t1")!.name).toBe("Castle");
    expect(summary()).toBeInTheDocument();
  });

  it("changes the opacity", async () => {
    await seedTemplates([makeTemplate({ opacity: 0.7 })]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    const slider = screen.getByRole("slider", { name: /Opacity/ });
    expect(slider).toHaveAttribute("min", "10");
    expect(slider).toHaveAttribute("max", "100");
    expect(row()).toHaveTextContent("70%");
    fireEvent.change(slider, { target: { value: "35" } });
    expect(templateById("t1")!.opacity).toBeCloseTo(0.35);
    expect(row()).toHaveTextContent("35%");
  });

  it("'Move or resize' starts placing the template, flies to it and closes the panel", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate({ gx: 500, gy: 600, w: 40, h: 20, opacity: 0.5, aspectLock: false })]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Move or resize" }));
    expect(state().placing).toEqual({ id: "t1", gx: 500, gy: 600, w: 40, h: 20, opacity: 0.5, aspectLock: false, isNew: false });
    expect(mapContext.flyTo).toHaveBeenCalledWith(globalPixelToLngLat(520, 610), zoomToFit(40, 20));
    expect(state().panelOpen).toBe(false);
  });

  it("a template stored as locked moves like any other", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate({ locked: true, gx: 500, gy: 600, w: 40, h: 20 })]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    await user.click(screen.getByRole("button", { name: "Move or resize" }));
    expect(state().placing).toMatchObject({ id: "t1", gx: 500, gy: 600, w: 40, h: 20, isNew: false });
    expect(state().panelOpen).toBe(false);
  });
});

describe("TemplatesPanel colours", () => {
  const colors = [
    { index: 7, total: 100, correct: 40 }, // Red: 60 left
    { index: 19, total: 2000, correct: 500 }, // Blue: 1,500 left
    { index: 5, total: 50, correct: 50 }, // White: done
    { index: 32, total: 10, correct: 0 }, // Medium Gray: paid
  ];
  /** The image also has 30 Black pixels, left out below. */
  const image = [...colors, { index: 1, total: 30, correct: 0 }];

  const gridOf = (entries: { index: number; total: number }[]) => ({
    image: PNG,
    w: 1,
    h: 1,
    indices: Int16Array.from(entries.flatMap((c) => Array.from({ length: c.total }, () => c.index))),
  });

  async function openColors(template: Partial<Template> = {}) {
    templateGrid.mockResolvedValue(gridOf(image));
    await seedTemplates([makeTemplate({ disabled: [1], ...template })]);
    act(() => {
      state().setProgress("t1", makeProgress({ total: 2160, correct: 590, colors }));
      state().setExpanded("t1");
    });
    renderPanel();
    return screen.findByRole("list", { name: "Colours" });
  }

  const names = (list: HTMLElement) => within(list).getAllByRole("listitem").map((item) => within(item).getByRole("button", { name: /^Paint with/ }).textContent);

  it("hides finished colours when asked, and keeps the ones left out", async () => {
    const list = await openColors();
    expect(names(list)).toContain("White");
    act(() => state().setSettings({ hideDone: true }));
    expect(names(list)).not.toContain("White");
    expect(names(list)).toEqual(expect.arrayContaining(["Red", "Blue", "Black"]));
  });

  it("says so when every colour is finished and hidden", async () => {
    templateGrid.mockResolvedValue(gridOf([{ index: 5, total: 50 }]));
    await seedTemplates([makeTemplate()]);
    act(() => {
      state().setSettings({ hideDone: true });
      state().setProgress("t1", makeProgress({ total: 50, correct: 50, colors: [{ index: 5, total: 50, correct: 50 }] }));
      state().setExpanded("t1");
    });
    renderPanel();
    expect(await screen.findByRole("list", { name: "Colours" })).toHaveTextContent("Every colour is finished.");
  });

  it("offers a jump to a missing pixel only for colours with few left", async () => {
    const list = await openColors();
    expect(within(list).getByRole("button", { name: "Go to the next missing Red pixel (Shift: previous)" })).toBeEnabled();
    expect(within(list).getByRole("button", { name: "No White pixel is missing" })).toBeDisabled();
    expect(within(list).getAllByRole("button", { name: /^Go to a missing pixel once [\d,]+ or fewer are left$/ })[0]).toBeDisabled();
  });

  it("flies to the next missing pixel, and to the previous one with Shift", async () => {
    const user = userEvent.setup();
    stepMissingPixel.mockReturnValue({ gx: 530, gy: 612, at: 2, count: 60 });
    const list = await openColors();
    const go = within(list).getByRole("button", { name: "Go to the next missing Red pixel (Shift: previous)" });
    await user.click(go);
    expect(stepMissingPixel).toHaveBeenLastCalledWith(expect.objectContaining({ id: "t1" }), 7, false);
    expect(mapContext.flyTo).toHaveBeenCalledWith(globalPixelToLngLat(530.5, 612.5), 15);
    await user.keyboard("{Shift>}");
    await user.click(go);
    await user.keyboard("{/Shift}");
    expect(stepMissingPixel).toHaveBeenLastCalledWith(expect.objectContaining({ id: "t1" }), 7, true);
  });

  it("stays put when the missing pixel is no longer known", async () => {
    const user = userEvent.setup();
    stepMissingPixel.mockReturnValue(null);
    const list = await openColors();
    await user.click(within(list).getByRole("button", { name: "Go to the next missing Red pixel (Shift: previous)" }));
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });

  it("says it is counting until the image is read", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    expect(row()).toHaveTextContent("Counting pixels…");
    expect(screen.queryByRole("list", { name: "Colours" })).toBeNull();
  });

  it("lists every colour of the image with pixels left and total, most left first", async () => {
    const list = await openColors();
    expect(names(list)).toEqual(["Blue", "Red", "Black", "Medium Gray", "White"]);
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(`${(1500).toLocaleString()} / ${(2000).toLocaleString()}`);
    expect(rows[1]).toHaveTextContent("60 / 100");
    expect(rows[2]).toHaveTextContent("off / 30");
    expect(rows[4]).toHaveTextContent("0 / 50");
    expect(within(rows[1]!).getByRole("button", { name: /^Paint with/ }).querySelector("span")).toHaveStyle({ backgroundColor: PALETTE[7]!.hex });
  });

  it("sorts the colours and remembers the order", async () => {
    const user = userEvent.setup();
    const list = await openColors();
    const sort = screen.getByRole("combobox", { name: "Sort colours" });
    expect(sort).toHaveValue("left");
    await user.selectOptions(sort, "Least left");
    expect(names(list)).toEqual(["White", "Medium Gray", "Black", "Red", "Blue"]);
    await user.selectOptions(sort, "Most pixels");
    expect(names(list)).toEqual(["Blue", "Red", "White", "Black", "Medium Gray"]);
    await user.selectOptions(sort, "Fewest pixels");
    expect(names(list)).toEqual(["Medium Gray", "Black", "White", "Red", "Blue"]);
    await user.selectOptions(sort, "Colour number");
    expect(names(list)).toEqual(["Black", "White", "Red", "Blue", "Medium Gray"]);
    await user.selectOptions(sort, "Name");
    expect(names(list)).toEqual(["Black", "Blue", "Medium Gray", "Red", "White"]);
    expect(state().settings.colorSort).toBe("name");
    expect(JSON.parse(window.localStorage.getItem(TEMPLATE_SETTINGS_KEY)!).colorSort).toBe("name");
  });

  it("a colour's tick box leaves it out of the template or brings it back", async () => {
    const user = userEvent.setup();
    await openColors();
    const black = screen.getByRole("checkbox", { name: "Include Black" });
    const red = screen.getByRole("checkbox", { name: "Include Red" });
    expect(black).not.toBeChecked();
    expect(red).toBeChecked();
    await user.click(red);
    expect(templateById("t1")!.disabled).toEqual([1, 7]);
    await user.click(screen.getByRole("checkbox", { name: "Include Black" }));
    expect(templateById("t1")!.disabled).toEqual([7]);
  });

  it("'None' leaves every colour out and 'All' brings them all back", async () => {
    const user = userEvent.setup();
    await openColors();
    const all = screen.getByRole("button", { name: "All" });
    const none = screen.getByRole("button", { name: "None" });
    await user.click(none);
    expect([...templateById("t1")!.disabled].sort((a, b) => a - b)).toEqual([1, 5, 7, 19, 32]);
    expect(none).toBeDisabled();
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
    await user.click(all);
    expect(templateById("t1")!.disabled).toEqual([]);
    expect(all).toBeDisabled();
  });

  /** Where every row and its controls are: the order, and what is in each row. */
  const layout = (list: HTMLElement) =>
    within(list)
      .getAllByRole("listitem")
      .map((item) => [within(item).getByRole("button", { name: /^Paint with/ }).textContent, within(item).getAllByRole("button").length, within(item).getAllByRole("checkbox").length]);

  it("All, None and a tick keep every colour in its place, while the template is measured again and after", async () => {
    const user = userEvent.setup();
    const list = await openColors();
    const before = layout(list);
    expect(names(list)).toEqual(["Blue", "Red", "Black", "Medium Gray", "White"]);
    const steps: [string, number[]][] = [
      ["None", [1, 5, 7, 19, 32]],
      ["All", []],
      ["Include Blue", [19]],
    ];
    for (const [control, disabled] of steps) {
      await user.click(screen.getByRole(control.startsWith("Include") ? "checkbox" : "button", { name: control }));
      // The tick dropped the measurement: the list is as it was.
      expect(state().progress.t1).toBeUndefined();
      expect(layout(list)).toEqual(before);
      // The new one counts the colours left out too; Black has 30 left, the same as its size.
      const counted = colors.filter((c) => !disabled.includes(c.index));
      act(() => state().setProgress("t1", makeProgress({ total: 1, correct: 0, colors: counted, everyColor: image })));
      expect(layout(list)).toEqual(before);
    }
    const blue = within(list).getAllByRole("listitem")[0]!;
    expect(blue).toHaveTextContent(`off / ${(2000).toLocaleString()}`);
    expect(within(blue).getByRole("checkbox")).not.toBeChecked();
  });

  it("a colour left out since before the page opened takes the place its count gives it", async () => {
    templateGrid.mockResolvedValue(gridOf(image));
    await seedTemplates([makeTemplate({ disabled: [1, 19] })]);
    act(() => {
      state().setProgress("t1", makeProgress({ colors: colors.filter((c) => c.index !== 19), everyColor: image }));
      state().setExpanded("t1");
    });
    renderPanel();
    const list = await screen.findByRole("list", { name: "Colours" });
    expect(names(list)).toEqual(["Blue", "Red", "Black", "Medium Gray", "White"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "All" }));
    expect(names(list)).toEqual(["Blue", "Red", "Black", "Medium Gray", "White"]);
  });

  it("with finished colours hidden, None and All bring no row back and take none away", async () => {
    const user = userEvent.setup();
    const list = await openColors();
    act(() => state().setSettings({ hideDone: true }));
    const before = names(list);
    expect(before).toEqual(["Blue", "Red", "Black", "Medium Gray"]);
    await user.click(screen.getByRole("button", { name: "None" }));
    expect(names(list)).toEqual(before);
    act(() => state().setProgress("t1", makeProgress({ total: 0, correct: 0, colors: [], everyColor: image })));
    expect(names(list)).toEqual(before);
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(names(list)).toEqual(before);
  });

  it("the count column has one width for every row, whatever it says", async () => {
    const user = userEvent.setup();
    const list = await openColors();
    const widths = () => within(list).getAllByRole("listitem").map((item) => (item.lastElementChild as HTMLElement).style.minWidth);
    const before = widths();
    // Room for the largest count and the "/ " before it on the second line.
    expect(new Set(before)).toEqual(new Set([`${(2000).toLocaleString().length + 2}ch`]));
    await user.click(screen.getByRole("button", { name: "None" }));
    expect(widths()).toEqual(before);
  });

  it("the jump to a missing pixel waits for the new measurement, in its place", async () => {
    const user = userEvent.setup();
    const list = await openColors();
    await user.click(screen.getByRole("checkbox", { name: "Include Blue" }));
    const red = within(list).getAllByRole("listitem")[1]!;
    expect(red).toHaveTextContent("60 / 100");
    expect(within(red).getByRole("button", { name: "Counting pixels…" })).toBeDisabled();
    act(() => state().setProgress("t1", makeProgress({ colors: colors.filter((c) => c.index !== 19), everyColor: image })));
    expect(within(red).getByRole("button", { name: "Go to the next missing Red pixel (Shift: previous)" })).toBeEnabled();
  });

  it("the row keeps its percent and pixels left while a tick is measured, and drops them when the template moves", async () => {
    const user = userEvent.setup();
    await openColors();
    expect(summary()).toHaveTextContent("27%");
    await user.click(screen.getByRole("checkbox", { name: "Include Red" }));
    expect(state().progress.t1).toBeUndefined();
    expect(summary()).toHaveTextContent("27%");
    expect(summary()).toHaveTextContent(`${(1570).toLocaleString()} left`);
    act(() => state().update("t1", { gx: 5 }));
    expect(summary()).not.toHaveTextContent("27%");
    expect(screen.getByRole("list", { name: "Colours" })).not.toHaveTextContent("60 / 100");
  });

  it("a colour selects that paint colour and shows it as pressed", async () => {
    const user = userEvent.setup();
    signIn(makeUser());
    await openColors();
    expect(usePaintQueue.getState().selectedColor).not.toBe(19);
    const blue = screen.getByRole("button", { name: "Paint with Blue" });
    expect(blue).toHaveAttribute("aria-pressed", "false");
    await user.click(blue);
    expect(usePaintQueue.getState().selectedColor).toBe(19);
    expect(blue).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Paint with Red" })).toHaveAttribute("aria-pressed", "false");
    // The pressed row and the palette show the choice: no toast on top.
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
    // Desktop: the panel stays open to pick the next colour.
    expect(state().panelOpen).toBe(true);
  });

  it("the colour already selected is pressed from the start", async () => {
    usePaintQueue.getState().setSelectedColor(7);
    await openColors();
    expect(screen.getByRole("button", { name: "Paint with Red" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Paint with Blue" })).toHaveAttribute("aria-pressed", "false");
  });

  it("a paid colour the player does not own is not selected and says where to get it", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ extraColorsBitmap: 0 }));
    await openColors();
    const before = usePaintQueue.getState().selectedColor;
    await user.click(screen.getByRole("button", { name: "Paint with Medium Gray" }));
    expect(usePaintQueue.getState().selectedColor).toBe(before);
    expect(toastMock.info).toHaveBeenCalledWith("Medium Gray is locked. Unlock it in the Store.");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("an owned paid colour is selected like any other", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ extraColorsBitmap: 1 })); // bit 0: colour 32
    await openColors();
    await user.click(screen.getByRole("button", { name: "Paint with Medium Gray" }));
    expect(usePaintQueue.getState().selectedColor).toBe(32);
    expect(screen.getByRole("button", { name: "Paint with Medium Gray" })).toHaveAttribute("aria-pressed", "true");
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
  });

  it("on a phone, picking a colour closes the sheet: back to the map", async () => {
    const user = userEvent.setup();
    mobileState.value = true;
    await openColors();
    await user.click(await screen.findByRole("button", { name: "Paint with Red" }));
    expect(usePaintQueue.getState().selectedColor).toBe(7);
    await waitFor(() => expect(state().panelOpen).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("TemplatesPanel account notes", () => {
  it("signed out: says templates stay on this device, with a sign-in link and no count", async () => {
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const note = screen.getByText(/Sign in to keep templates on your account\./);
    expect(within(note).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(panel()).not.toHaveTextContent("1 of 30");
  });

  it("signed out and the browser saves nothing: says the templates are not being saved", async () => {
    await seedTemplates([makeTemplate()], { persistent: false });
    renderPanel();
    const note = screen.getByText(/This browser is not saving templates\. Sign in to keep them\./);
    expect(within(note).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByText(/Sign in to keep templates on your account/)).toBeNull();
  });

  it("the note comes after the list and before the display options: the templates come first", async () => {
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const list = screen.getByRole("list", { name: "Templates" });
    const note = screen.getByText(/Sign in to keep templates on your account./);
    expect(after(list, note)).toBe(true);
    expect(after(note, screen.getByText("Display"))).toBe(true);
    // The failed-sync warning takes the same place.
    act(() => useTemplates.setState({ syncFailed: true }));
    const warning = screen.getByText("Your account could not be reached. Changes are kept on this device.");
    expect(after(list, warning)).toBe(true);
    expect(after(warning, screen.getByText("Display"))).toBe(true);
  });

  it("signed out: an open row says the template is on this device only", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => state().setExpanded("t1"));
    renderPanel();
    expect(row()).toHaveTextContent("On this device only. Sign in to save it to your account.");
  });

  it("signed in: shows the count against the account limit, and no device-only note for an account template", async () => {
    await seedAccount([makeAccountTemplate(USER_ID), makeAccountTemplate(USER_ID, { id: "t2", name: "Dragon", remoteId: 8 })], {
      ...LIMITS,
      maxTemplates: 12,
    });
    act(() => state().setExpanded("t1"));
    renderPanel();
    expect(within(panel()).getByRole("heading", { name: /Templates/ })).toHaveTextContent("2 of 12");
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(row()).not.toHaveTextContent("On this device only");
  });

  it("the alliance template is not counted, and offers only what works on it", async () => {
    await seedAccount([makeAccountTemplate(USER_ID)]);
    const entry = makeAccountTemplate(USER_ID, { id: ALLIANCE_TEMPLATE_ID, name: "Alliance: Owl heart", remoteId: -1, locked: true });
    act(() => {
      useTemplates.setState((s) => ({ templates: [...s.templates, entry] }));
      state().setExpanded(ALLIANCE_TEMPLATE_ID);
    });
    renderPanel();
    // One own template: the alliance entry stays out of "n of 30".
    expect(within(panel()).getByRole("heading", { name: /Templates/ })).toHaveTextContent("1 of 30");
    const alliance = inRow("Alliance: Owl heart");
    expect(alliance.getByRole("button", { name: "Go to Alliance: Owl heart" })).toBeInTheDocument();
    expect(alliance.getByRole("button", { name: "Hide Alliance: Owl heart" })).toBeInTheDocument();
    expect(alliance.getByRole("slider")).toBeInTheDocument();
    expect(alliance.queryByRole("button", { name: /^Share/ })).toBeNull();
    expect(alliance.queryByRole("button", { name: /^Delete/ })).toBeNull();
    expect(alliance.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(alliance.queryByRole("textbox")).toBeNull();
    expect(alliance.queryByRole("button", { name: /Move/ })).toBeNull();
    // The player's own row keeps them.
    expect(inRow().getByRole("button", { name: "Share Castle" })).toBeInTheDocument();
  });

  it("signed in: a template on its way to the account says so", async () => {
    signIn(makeUser({ id: USER_ID }));
    apiMock.getTemplates.mockResolvedValue({ templates: [], limits: LIMITS });
    apiMock.createTemplate.mockReturnValue(pending());
    await seedTemplates([makeTemplate()], { user: USER_ID });
    act(() => state().setExpanded("t1"));
    renderPanel();
    expect(row()).toHaveTextContent("On this device only. Saving to your account…");
    await waitFor(() => expect(apiMock.createTemplate).toHaveBeenCalledTimes(1));
  });

  it("signed in: a template the full account cannot take says the list is full", async () => {
    signIn(makeUser({ id: USER_ID }));
    apiMock.getTemplates.mockResolvedValue({ templates: [], limits: LIMITS });
    apiMock.createTemplate.mockRejectedValue(new ApiError(409, "full"));
    await seedTemplates([makeTemplate()], { user: USER_ID });
    act(() => state().setExpanded("t1"));
    renderPanel();
    await waitFor(() => expect(row()).toHaveTextContent("On this device only. Your account's template list is full."));
  });

  it("signed in: an image type the account does not take says so", async () => {
    signIn(makeUser({ id: USER_ID }));
    apiMock.getTemplates.mockResolvedValue({ templates: [], limits: LIMITS });
    await seedTemplates([makeTemplate({ image: "data:image/bmp;base64,Qk0=" })], { user: USER_ID });
    act(() => state().setExpanded("t1"));
    renderPanel();
    expect(row()).toHaveTextContent("On this device only. This image type cannot be saved to the account.");
    await waitFor(() => expect(apiMock.getTemplates).toHaveBeenCalled());
    await act(async () => {});
    expect(apiMock.createTemplate).not.toHaveBeenCalled();
  });

  it("a failed sync shows a warning whose 'Try again' syncs again", async () => {
    const user = userEvent.setup();
    await seedAccount([makeAccountTemplate(USER_ID)]);
    expect(apiMock.getTemplates).toHaveBeenCalledTimes(1);
    renderPanel();
    expect(screen.queryByText(/could not be reached/)).toBeNull();
    act(() => useTemplates.setState({ syncFailed: true }));
    expect(screen.getByText("Your account could not be reached. Changes are kept on this device.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(apiMock.getTemplates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/could not be reached/)).toBeNull());
    expect(state().syncFailed).toBe(false);
  });

  it("the failed-sync warning takes the place of the signed-out note", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => useTemplates.setState({ syncFailed: true }));
    renderPanel();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to keep templates on your account/)).toBeNull();
  });
});

describe("TemplatesPanel display options", () => {
  it("picks which pixels are shown: all, inner outlines or the outline", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    const group = within(screen.getByRole("group", { name: "Pixels shown" }));
    expect(group.getAllByRole("button").map((b) => b.textContent)).toEqual(["All pixels", "Inner outlines", "Outline"]);
    expect(group.getByRole("button", { name: "All pixels" })).toHaveAttribute("aria-pressed", "true");
    await user.click(group.getByRole("button", { name: "Inner outlines" }));
    expect(state().settings.outline).toBe("all");
    await user.click(group.getByRole("button", { name: "Outline" }));
    expect(state().settings.outline).toBe("outer");
    expect(group.getByRole("button", { name: "Outline" })).toHaveAttribute("aria-pressed", "true");
    expect(JSON.parse(window.localStorage.getItem("openplace:templates:settings")!).outline).toBe("outer");
  });

  it("switches the dots and 'my colour only' and remembers them in this browser", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    expect(screen.getByText("Display")).toBeInTheDocument();
    const dots = screen.getByRole("switch", { name: "Dots when zoomed in" });
    const onlyColor = screen.getByRole("switch", { name: "My colour only" });
    expect(dots).toHaveAttribute("aria-checked", "true");
    expect(onlyColor).toHaveAttribute("aria-checked", "false");
    await user.click(dots);
    expect(state().settings).toEqual({ dots: false, onlySelectedColor: false, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    expect(dots).toHaveAttribute("aria-checked", "false");
    await user.click(onlyColor);
    expect(state().settings).toEqual({ dots: false, onlySelectedColor: true, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    expect(onlyColor).toHaveAttribute("aria-checked", "true");
    expect(JSON.parse(window.localStorage.getItem(TEMPLATE_SETTINGS_KEY)!)).toEqual({ dots: false, onlySelectedColor: true, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
  });
});

describe("TemplatesPanel one-colour note", () => {
  it("says which colour the overlay is cut down to, and shows them all again", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate()]);
    renderPanel();
    expect(screen.queryByTestId("template-color-filter")).toBeNull();
    act(() => {
      useTemplates.getState().setSettings({ onlySelectedColor: true });
      usePaintQueue.setState({ selectedColor: 7 });
    });
    const note = screen.getByRole("button", { name: `Showing ${PALETTE[7]!.name} only. Show every colour` });
    expect(note).toHaveTextContent(`Only ${PALETTE[7]!.name}`);
    await user.click(note);
    expect(state().settings.onlySelectedColor).toBe(false);
    expect(screen.queryByTestId("template-color-filter")).toBeNull();
  });

  it("stays away while no colour is picked", async () => {
    await seedTemplates([makeTemplate()]);
    act(() => {
      useTemplates.getState().setSettings({ onlySelectedColor: true });
      usePaintQueue.setState({ selectedColor: 0 });
    });
    renderPanel();
    expect(screen.queryByTestId("template-color-filter")).toBeNull();
  });
});

describe("TemplatesPanel image editor", () => {
  it("a row's edit button opens the editor on that template; the panel has no other way in", async () => {
    const user = userEvent.setup();
    await seedTemplates([makeTemplate({ id: "t1" })]);
    renderPanel();
    expect(screen.queryByRole("button", { name: "Image editor" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Edit image of / }));
    expect(state().editing).toMatchObject({ id: "t1" });
  });
});

describe("TemplatesPanel adding an image", () => {
  const file = () => new File(["png"], "My castle.final.png", { type: "image/png" });
  const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

  it("offers images and Aseprite files", async () => {
    await seedTemplates([]);
    renderPanel();
    expect(fileInput()).toHaveAttribute("accept", "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,.ase,.aseprite");
  });

  it("adds the image centred on the view and starts placing it", async () => {
    const user = userEvent.setup();
    const reading = deferred<{ image: string; w: number; h: number }>();
    imageFromFile.mockReturnValue(reading.promise);
    await seedTemplates([]);
    useMapUi.getState().setPaintMode(true);
    renderPanel();
    const picked = file();
    await user.upload(fileInput(), picked);
    expect(imageFromFile).toHaveBeenCalledWith(picked);
    // While the image is read the button says so and cannot be pressed twice.
    expect(screen.getByRole("button", { name: "Reading the image…" })).toBeDisabled();
    await act(async () => reading.resolve({ image: PNG, w: 40, h: 20 }));

    const [template] = state().templates;
    // Named after the file, without its extension; centred on the map centre (lng 0, lat 0).
    expect(template).toMatchObject({ name: "My castle.final", image: PNG, naturalW: 40, naturalH: 20, w: 40, h: 20, gx: 1_023_980, gy: 1_023_990 });
    expect(state().placing).toMatchObject({ id: template!.id, isNew: true, gx: 1_023_980, gy: 1_023_990, w: 40, h: 20 });
    expect(state().panelOpen).toBe(false);
    // Placing needs the pointer: paint mode is left.
    expect(useMapUi.getState().paintMode).toBe(false);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("the same file can be picked again after a failure", async () => {
    const user = userEvent.setup();
    imageFromFile.mockRejectedValueOnce(new ImageFileError("unreadable")).mockResolvedValueOnce({ image: PNG, w: 4, h: 4 });
    await seedTemplates([]);
    renderPanel();
    await user.upload(fileInput(), file());
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("That file is not an image the game can read."));
    expect(state().templates).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Add image" })).toBeEnabled();
    expect(fileInput().value).toBe("");
    await user.upload(fileInput(), file());
    await waitFor(() => expect(state().templates).toHaveLength(1));
  });

  it("says when the image is too large for a template", async () => {
    const user = userEvent.setup();
    imageFromFile.mockRejectedValue(new ImageFileError("tooLarge"));
    await seedTemplates([]);
    renderPanel();
    await user.upload(fileInput(), file());
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("That image is too large for a template."));
    expect(state().templates).toHaveLength(0);
    expect(state().placing).toBeNull();
    expect(state().panelOpen).toBe(true);
  });

  it("asks to wait when the map is not ready, without reading the file", async () => {
    const user = userEvent.setup();
    resetMapContext(null);
    await seedTemplates([]);
    renderPanel();
    await user.upload(fileInput(), file());
    expect(toastMock.error).toHaveBeenCalledWith("The map is still loading. Try again in a moment.");
    expect(imageFromFile).not.toHaveBeenCalled();
    expect(state().templates).toHaveLength(0);
  });
});
