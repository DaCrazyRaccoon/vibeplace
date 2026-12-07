/**
 * templates/TemplateDialogs.tsx: importing a shared template from its link
 * or code, and sharing one as a code and a link. The share service is a
 * stubbed fetch; decoding an image and drawing the preview (canvas work)
 * are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("../components/helpers/ui-mocks")).sonnerModule());
vi.mock("@/map", async () => (await import("../components/helpers/map-mock")).mapModule());

const raster = vi.hoisted(() => ({
  loadImage: vi.fn<(url: string) => Promise<HTMLImageElement>>(),
  gridCanvas: vi.fn(),
  previewDataUrl: vi.fn<() => string>(),
}));
vi.mock("@/templates/raster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/raster")>()),
  ...raster,
}));
const analysis = vi.hoisted(() => ({ templateGrid: vi.fn(), targetOf: vi.fn() }));
vi.mock("@/templates/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/analysis")>()),
  ...analysis,
}));
/* readShare runs for real unless a test replaces it; making a code needs the
   share service's human check. */
const share = vi.hoisted(() => ({ readShare: vi.fn(), createShareCode: vi.fn() }));
vi.mock("@/templates/share", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/templates/share")>()),
  ...share,
}));

import { useMapUi } from "@/components/map/map-ui-store";
import { globalPixelToLngLat } from "@/game/coords";
import { SHARE_SERVICE_ORIGIN } from "@/lib/template-preview";
import { ShareCheckCancelled } from "@/lib/template-share";
import { ShareCodeError, shareLinkFor, zoomToFit, type ShareCodeFailure } from "@/templates/share";
import { useTemplates } from "@/templates/store";
import { TemplateImportDialog, TemplateShareDialog } from "@/templates/TemplateDialogs";
import { deferred, resetApiMock } from "../components/helpers/api-mock";
import { installClipboard, installPointerPolyfills } from "../components/helpers/dom";
import { createFakeMap, mapContext, resetMapContext } from "../components/helpers/map-mock";
import { resetToastMock, toastMock } from "../components/helpers/ui-mocks";
import { PNG, makeTemplate, seedTemplates, templateById } from "./helpers";

installPointerPolyfills();

const state = () => useTemplates.getState();
const CODE = "ABCDEFGHIJ";

/** A share as the service stores it: "OPTT1J." and the payload as base64url JSON. */
function shareText(payload: Record<string, unknown> = {}): string {
  const json = JSON.stringify({ v: 3, n: "Castle", d: PNG, r: null, w: 40, h: 20, o: 0.5, a: true, x: [], p: [5000, 6000], ...payload });
  const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
  return `OPTT1J.${base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

/** The share service: answers every code in `shares`, 404 for the rest. */
function stubShareService(shares: Record<string, string | Promise<Response>> = { [CODE]: shareText() }) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    const code = url.slice(url.lastIndexOf("/") + 1);
    const answer = shares[code];
    if (answer === undefined) return Promise.resolve(new Response("not found", { status: 404 }));
    return typeof answer === "string" ? Promise.resolve(new Response(answer, { status: 200 })) : answer;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const imageOf = (naturalWidth: number, naturalHeight: number) => ({ naturalWidth, naturalHeight }) as HTMLImageElement;

beforeEach(async () => {
  resetApiMock();
  resetToastMock();
  resetMapContext(createFakeMap({ center: { lng: 0, lat: 0 } }));
  const actual = await vi.importActual<typeof import("@/templates/share")>("@/templates/share");
  share.readShare.mockReset().mockImplementation(actual.readShare);
  share.createShareCode.mockReset();
  raster.loadImage.mockReset().mockResolvedValue(imageOf(40, 20));
  raster.gridCanvas.mockReset().mockReturnValue({ width: 40, height: 20 });
  raster.previewDataUrl.mockReset().mockReturnValue("data:image/png;base64,PREVIEW");
  analysis.templateGrid.mockReset().mockResolvedValue({ image: PNG, w: 40, h: 20, indices: new Int16Array(800) });
  analysis.targetOf.mockReset().mockReturnValue(new Int16Array(800));
});

describe("TemplateImportDialog", () => {
  const dialog = () => screen.getByRole("dialog", { name: "Import template" });
  const field = () => within(dialog()).getByRole("textbox", { name: "Link or code" });
  const importButton = () => within(dialog()).getByRole("button", { name: "Import" });

  async function openImport(code?: string) {
    await seedTemplates([]);
    render(<TemplateImportDialog />);
    act(() => state().openImport(code));
  }

  it("stays closed until asked for", async () => {
    await seedTemplates([]);
    render(<TemplateImportDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens on an empty field: it says what to paste, once, and cannot import yet", async () => {
    const fetchMock = stubShareService();
    await openImport();
    expect(dialog()).toHaveAccessibleDescription("Paste a template link or its 10-character code.");
    expect(within(dialog()).getAllByText("Paste a template link or its 10-character code.")).toHaveLength(1);
    expect(field()).toHaveValue("");
    expect(importButton()).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pasting a code reads the share and shows its picture, name, size and place", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    await user.click(field());
    await user.paste(CODE);
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${SHARE_SERVICE_ORIGIN}/v1/share/${CODE}`, { credentials: "omit", cache: "no-store" });
    expect(dialog()).toHaveTextContent("40 × 20");
    expect(dialog()).toHaveTextContent("[5, 6] · 0, 0");
    expect(dialog().querySelector("img")).toHaveAttribute("src", PNG);
    expect(importButton()).toBeEnabled();
  });

  it("pasting a template link reads the code in it", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    await user.click(field());
    const link = `https://example.test/?lat=45.50000&lng=-73.50000&zoom=14.00&template=${CODE}`;
    await user.paste(link);
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`${SHARE_SERVICE_ORIGIN}/v1/share/${CODE}`, expect.anything());
    // The field keeps what was pasted.
    expect(field()).toHaveValue(link);
  });

  it("a code with spaces or dashes around it still reads", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    await user.click(field());
    await user.paste(" ABCDE-FGHIJ ");
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`${SHARE_SERVICE_ORIGIN}/v1/share/${CODE}`, expect.anything());
  });

  it("opened on a code (a template link, an event, a notification): reads it at once", async () => {
    const fetchMock = stubShareService();
    await openImport(CODE);
    expect(field()).toHaveValue(CODE);
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says it is reading while the service answers", async () => {
    const answer = deferred<Response>();
    stubShareService({ [CODE]: answer.promise });
    await openImport(CODE);
    expect(dialog()).toHaveTextContent("Reading the template…");
    expect(importButton()).toBeDisabled();
    await act(async () => answer.resolve(new Response(shareText(), { status: 200 })));
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent("Reading the template…");
  });

  it("shows the share's own preview picture when it has one", async () => {
    const preview = "data:image/png;base64,UFJFVklFVw==";
    stubShareService({ [CODE]: shareText({ r: preview }) });
    await openImport(CODE);
    await within(dialog()).findByText("Castle");
    expect(dialog().querySelector("img")).toHaveAttribute("src", preview);
  });

  it("reads a share the service answers as a JSON string", async () => {
    stubShareService({ [CODE]: JSON.stringify(shareText()) });
    await openImport(CODE);
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
  });

  it("a share without a size takes the image's own size; one without a name or place says so", async () => {
    raster.loadImage.mockResolvedValue(imageOf(64, 32));
    stubShareService({ [CODE]: shareText({ n: "", w: null, h: null, p: null }) });
    await openImport(CODE);
    expect(await within(dialog()).findByText("Shared template")).toBeInTheDocument();
    expect(raster.loadImage).toHaveBeenCalledWith(PNG);
    expect(dialog()).toHaveTextContent("64 × 32");
    expect(dialog()).toHaveTextContent("No saved place: you place it yourself.");
  });

  it("does not complain while a code is still being typed, only once it cannot become one", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    await user.type(field(), "ABCDE");
    expect(dialog()).not.toHaveTextContent("That is not a template code.");
    expect(fetchMock).not.toHaveBeenCalled();
    await user.type(field(), "FGHIJK");
    expect(dialog()).toHaveTextContent("That is not a template code.");
    expect(importButton()).toBeDisabled();
    // Taking the extra letter away makes it a code again: it is read.
    await user.type(field(), "{Backspace}");
    expect(await within(dialog()).findByText("Castle")).toBeInTheDocument();
    expect(within(dialog()).queryByText("That is not a template code.")).toBeNull();
  });

  it("says once that text which is plainly not a code is not one", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    // Three code characters only, but far too long to be a code being typed.
    await user.click(field());
    await user.paste("abc!!!!!!!!!!");
    expect(within(dialog()).getAllByText("That is not a template code.")).toHaveLength(1);
    expect(importButton()).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("short junk, and spaces around it, are still 'being typed'", async () => {
    const user = userEvent.setup();
    const fetchMock = stubShareService();
    await openImport();
    await user.click(field());
    await user.paste("   abc!!!!!!!!!     ");
    expect(dialog()).not.toHaveTextContent("That is not a template code.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clearing the field goes back to the empty state", async () => {
    const user = userEvent.setup();
    stubShareService();
    await openImport(CODE);
    await within(dialog()).findByText("Castle");
    await user.clear(field());
    expect(within(dialog()).queryByText("Castle")).toBeNull();
    expect(importButton()).toBeDisabled();
    expect(dialog()).not.toHaveTextContent("That is not a template code.");
  });

  describe("errors", () => {
    const UNREACHABLE = "The share service could not be reached. Try again in a moment.";

    it("no template has that code (404)", async () => {
      stubShareService({});
      await openImport(CODE);
      expect(await within(dialog()).findByText("No template has that code.")).toBeInTheDocument();
      expect(importButton()).toBeDisabled();
    });

    it("the share service cannot be reached (network error)", async () => {
      vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
      await openImport(CODE);
      expect(await within(dialog()).findByText(UNREACHABLE)).toBeInTheDocument();
    });

    it("the share service fails (500)", async () => {
      stubShareService({ [CODE]: Promise.resolve(new Response("oops", { status: 500 })) });
      await openImport(CODE);
      expect(await within(dialog()).findByText(UNREACHABLE)).toBeInTheDocument();
    });

    it("the stored text is not a template", async () => {
      stubShareService({ [CODE]: "hello" });
      await openImport(CODE);
      expect(await within(dialog()).findByText("That is not a template code.")).toBeInTheDocument();
    });

    it("the share's image cannot be decoded", async () => {
      raster.loadImage.mockRejectedValue(new Error("image could not be decoded"));
      stubShareService();
      await openImport(CODE);
      expect(await within(dialog()).findByText("The template's image could not be read.")).toBeInTheDocument();
      expect(importButton()).toBeDisabled();
    });

    it("a compressed share in a browser that cannot unpack it", async () => {
      vi.stubGlobal("DecompressionStream", undefined);
      stubShareService({ [CODE]: "OPTT1G.AAAA" });
      await openImport(CODE);
      expect(await within(dialog()).findByText("This browser cannot open that code.")).toBeInTheDocument();
    });

    it.each<[ShareCodeFailure, string]>([
      ["invalid", "That is not a template code."],
      ["notFound", "No template has that code."],
      ["unreachable", UNREACHABLE],
      ["unsupported", "This browser cannot open that code."],
      ["tooLarge", "That template is too large."],
    ])("has a text for the reason '%s'", async (reason, text) => {
      share.readShare.mockRejectedValue(new ShareCodeError(reason));
      await openImport(CODE);
      expect(await within(dialog()).findByText(text)).toBeInTheDocument();
      expect(share.readShare).toHaveBeenCalledWith(CODE);
    });

    it("anything unexpected reads as 'could not be reached'", async () => {
      share.readShare.mockRejectedValue(new Error("boom"));
      await openImport(CODE);
      expect(await within(dialog()).findByText(UNREACHABLE)).toBeInTheDocument();
    });

    it("an error goes away when another code reads fine", async () => {
      const user = userEvent.setup();
      stubShareService({ KLMNOPQRST: shareText({ n: "Dragon" }) });
      await openImport(CODE);
      await within(dialog()).findByText("No template has that code.");
      await user.clear(field());
      await user.paste("KLMNOPQRST");
      expect(await within(dialog()).findByText("Dragon")).toBeInTheDocument();
      expect(within(dialog()).queryByText("No template has that code.")).toBeNull();
    });
  });

  it("the newest code wins when an older answer arrives late", async () => {
    const user = userEvent.setup();
    const slow = deferred<Response>();
    stubShareService({ [CODE]: slow.promise, KLMNOPQRST: shareText({ n: "Dragon" }) });
    await openImport(CODE);
    await user.clear(field());
    await user.paste("KLMNOPQRST");
    expect(await within(dialog()).findByText("Dragon")).toBeInTheDocument();
    await act(async () => slow.resolve(new Response(shareText({ n: "Castle" }), { status: 200 })));
    await act(async () => {});
    expect(within(dialog()).getByText("Dragon")).toBeInTheDocument();
    expect(within(dialog()).queryByText("Castle")).toBeNull();
  });

  it("'Import' adds a shared template at its place, locked, and shows it in the list", async () => {
    const user = userEvent.setup();
    stubShareService({ [CODE]: shareText({ o: 0.5, a: false, x: [7, 19] }) });
    await openImport(CODE);
    await within(dialog()).findByText("Castle");
    await user.click(importButton());

    const [template] = state().templates;
    expect(template).toMatchObject({
      name: "Castle",
      image: PNG,
      gx: 5000,
      gy: 6000,
      w: 40,
      h: 20,
      naturalW: 40,
      naturalH: 20,
      opacity: 0.5,
      aspectLock: false,
      disabled: [7, 19],
      // A shared template sits where its maker put it.
      locked: true,
      visible: true,
    });
    expect(state().importCode).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toastMock.success).toHaveBeenCalledWith("Castle imported.");
    expect(mapContext.flyTo).toHaveBeenCalledWith(globalPixelToLngLat(5020, 6010), zoomToFit(40, 20));
    expect(state()).toMatchObject({ panelOpen: true, expandedId: template!.id, placing: null });
  });

  it("'Import' on a share without a place puts it at the view centre and starts placing it", async () => {
    const user = userEvent.setup();
    stubShareService({ [CODE]: shareText({ p: null }) });
    await openImport(CODE);
    await within(dialog()).findByText("Castle");
    act(() => {
      useMapUi.getState().setPaintMode(true);
      state().setPanelOpen(true);
    });
    await user.click(importButton());

    const [template] = state().templates;
    // Map centre (lng 0, lat 0) is world pixel (1 024 000, 1 024 000).
    expect(template).toMatchObject({ gx: 1_023_980, gy: 1_023_990, w: 40, h: 20, locked: false });
    expect(state().placing).toMatchObject({ id: template!.id, isNew: true, gx: 1_023_980, gy: 1_023_990 });
    expect(state().panelOpen).toBe(false);
    expect(state().importCode).toBeNull();
    // Placing needs the pointer: paint mode is left.
    expect(useMapUi.getState().paintMode).toBe(false);
    expect(mapContext.flyTo).not.toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("Castle imported.");
  });

  it("an unnamed share is imported as 'Shared template'", async () => {
    const user = userEvent.setup();
    stubShareService({ [CODE]: shareText({ n: "" }) });
    await openImport(CODE);
    await within(dialog()).findByText("Shared template");
    await user.click(importButton());
    expect(state().templates[0]!.name).toBe("Shared template");
    expect(toastMock.success).toHaveBeenCalledWith("Shared template imported.");
  });

  it("Enter in the field imports once the preview is there, and does nothing before", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    stubShareService({ [CODE]: answer.promise });
    await openImport(CODE);
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(state().templates).toHaveLength(0);
    expect(state().importCode).toBe(CODE);
    await act(async () => answer.resolve(new Response(shareText(), { status: 200 })));
    await within(dialog()).findByText("Castle");
    await user.keyboard("{Enter}");
    expect(state().templates).toHaveLength(1);
    expect(state().importCode).toBeNull();
  });

  it("'Cancel' closes without adding anything, and the next opening starts clean", async () => {
    const user = userEvent.setup();
    stubShareService();
    await openImport(CODE);
    await within(dialog()).findByText("Castle");
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(state().importCode).toBeNull();
    expect(state().templates).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toastMock.success).not.toHaveBeenCalled();

    act(() => state().openImport());
    expect(field()).toHaveValue("");
    expect(within(dialog()).queryByText("Castle")).toBeNull();
    expect(importButton()).toBeDisabled();
  });

  it("Escape closes the dialog", async () => {
    const user = userEvent.setup();
    stubShareService();
    await openImport();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(state().importCode).toBeNull());
  });

  it("an answer that arrives after the dialog was closed is dropped", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    stubShareService({ [CODE]: answer.promise });
    await openImport(CODE);
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await act(async () => answer.resolve(new Response(shareText(), { status: 200 })));
    act(() => state().openImport());
    expect(within(dialog()).queryByText("Castle")).toBeNull();
    expect(importButton()).toBeDisabled();
  });
});

describe("TemplateShareDialog", () => {
  const FAILED = "The code could not be made. Try again in a moment.";
  const dialog = () => screen.getByRole("dialog", { name: "Share template" });
  const createButton = () => within(dialog()).getByRole("button", { name: "Create code" });
  /* Codes made in a visit are remembered per template (module state in the
     dialog): every test shares a template at its own place. */
  let place = 0;

  async function openShare(overrides: Parameters<typeof makeTemplate>[0] = {}) {
    place += 1000;
    await seedTemplates([makeTemplate({ gx: 100_000 + place, gy: 200_000, ...overrides })]);
    render(<TemplateShareDialog />);
    act(() => state().setSharing("t1"));
    // The look-up of a code made earlier settles.
    await act(async () => {});
  }

  it("stays closed until a template is shared", async () => {
    await seedTemplates([makeTemplate()]);
    render(<TemplateShareDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => state().setSharing("nobody"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens with the template's name and one action: Create code", async () => {
    await openShare({ name: "Castle" });
    expect(dialog()).toHaveAccessibleDescription("Anyone with the code can import Castle at the same place.");
    expect(createButton()).toBeEnabled();
    expect(within(dialog()).queryByRole("button", { name: /^Copy template/ })).toBeNull();
    expect(share.createShareCode).not.toHaveBeenCalled();
  });

  it("'Create code' makes the code and shows the code and the link as copy buttons", async () => {
    const user = userEvent.setup();
    const writeText = installClipboard();
    const made = deferred<string>();
    share.createShareCode.mockReturnValue(made.promise);
    await openShare();
    const template = templateById("t1")!;
    await user.click(createButton());
    expect(dialog()).toHaveTextContent("Making the code…");
    expect(within(dialog()).queryByRole("button", { name: "Create code" })).toBeNull();
    await act(async () => made.resolve("CODE123456"));

    const link = shareLinkFor(template, "CODE123456");
    const codeButton = await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" });
    const linkButton = within(dialog()).getByRole("button", { name: `Copy template link: ${link}` });
    expect(codeButton).toHaveTextContent("CODE123456");
    expect(linkButton).toHaveTextContent(link);
    expect(link).toContain("&template=CODE123456");
    expect(link.startsWith(`${window.location.origin}/?lat=`)).toBe(true);
    expect(dialog()).not.toHaveTextContent("Making the code…");
    expect(within(dialog()).queryByRole("button", { name: "Create code" })).toBeNull();

    // The share carries the template as drawn (left-out colours removed) and the human-check labels.
    expect(analysis.templateGrid).toHaveBeenCalledWith(template);
    expect(raster.gridCanvas).toHaveBeenCalledWith(analysis.targetOf.mock.results[0]!.value, 40, 20);
    expect(share.createShareCode).toHaveBeenCalledTimes(1);
    expect(share.createShareCode).toHaveBeenCalledWith(
      template,
      "data:image/png;base64,PREVIEW",
      { title: "Share check", cancel: "Cancel" },
      expect.any(Function),
    );

    await user.click(codeButton);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Template code copied."));
    expect(writeText).toHaveBeenLastCalledWith("CODE123456");
    await user.click(linkButton);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Template link copied."));
    expect(writeText).toHaveBeenLastCalledWith(link);
  });

  it("says when the share service is busy and it is waiting", async () => {
    const user = userEvent.setup();
    const made = deferred<string>();
    let busy!: () => void;
    share.createShareCode.mockImplementation((_t: unknown, _p: unknown, _l: unknown, onBusy: () => void) => {
      busy = onBusy;
      return made.promise;
    });
    await openShare();
    await user.click(createButton());
    await waitFor(() => expect(share.createShareCode).toHaveBeenCalled());
    act(() => busy());
    expect(within(dialog()).getByText("The share service is busy. Waiting a minute…")).toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent("Making the code…");
    await act(async () => made.resolve("CODE123456"));
    expect(await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" })).toBeInTheDocument();
  });

  it("a failure says so and offers Create code again", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValueOnce("CODE123456");
    await openShare();
    await user.click(createButton());
    expect(await within(dialog()).findByText(FAILED)).toBeInTheDocument();
    await user.click(createButton());
    expect(await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" })).toBeInTheDocument();
    expect(within(dialog()).queryByText(FAILED)).toBeNull();
  });

  it("a template too large for a code says so, not 'try again in a moment'", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockRejectedValue(new ShareCodeError("tooLarge"));
    await openShare();
    await user.click(createButton());
    expect(await within(dialog()).findByText("This template is too large to share.")).toBeInTheDocument();
    expect(within(dialog()).queryByText(FAILED)).toBeNull();
    expect(createButton()).toBeEnabled();
  });

  it("any other share failure reads as the general one", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockRejectedValue(new ShareCodeError("unreachable"));
    await openShare();
    await user.click(createButton());
    expect(await within(dialog()).findByText(FAILED)).toBeInTheDocument();
    expect(within(dialog()).queryByText("This template is too large to share.")).toBeNull();
  });

  it("a template whose image cannot be read fails the same way, without asking the service", async () => {
    const user = userEvent.setup();
    analysis.templateGrid.mockRejectedValue(new Error("image could not be decoded"));
    await openShare();
    await user.click(createButton());
    expect(await within(dialog()).findByText(FAILED)).toBeInTheDocument();
    expect(share.createShareCode).not.toHaveBeenCalled();
  });

  it("cancelling the human check goes back to the start without an error", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockRejectedValue(new ShareCheckCancelled());
    await openShare();
    await user.click(createButton());
    await waitFor(() => expect(share.createShareCode).toHaveBeenCalled());
    expect(await within(dialog()).findByRole("button", { name: "Create code" })).toBeEnabled();
    expect(within(dialog()).queryByText(FAILED)).toBeNull();
  });

  it("the dialog's close button closes it", async () => {
    const user = userEvent.setup();
    await openShare();
    await user.click(within(dialog()).getByRole("button", { name: "Close" }));
    expect(state().sharingId).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cannot be closed while the code is being made", async () => {
    const user = userEvent.setup();
    const made = deferred<string>();
    share.createShareCode.mockReturnValue(made.promise);
    await openShare();
    await user.click(createButton());
    await within(dialog()).findByText("Making the code…");
    await user.keyboard("{Escape}");
    expect(state().sharingId).toBe("t1");
    expect(dialog()).toBeInTheDocument();
    await act(async () => made.resolve("CODE123456"));
    await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(state().sharingId).toBeNull());
  });

  it("sharing the same template again in this visit shows its code at once", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockResolvedValue("CODE123456");
    await openShare();
    await user.click(createButton());
    await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => state().setSharing("t1"));
    expect(await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" })).toBeInTheDocument();
    expect(share.createShareCode).toHaveBeenCalledTimes(1);
  });

  it("a template that changed since (moved) has no code yet", async () => {
    const user = userEvent.setup();
    share.createShareCode.mockResolvedValue("CODE123456");
    await openShare();
    await user.click(createButton());
    await within(dialog()).findByRole("button", { name: "Copy template code: CODE123456" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => state().update("t1", { gy: 300_000 }));
    act(() => state().setSharing("t1"));
    await act(async () => {});
    expect(createButton()).toBeEnabled();
    expect(within(dialog()).queryByRole("button", { name: /^Copy template code/ })).toBeNull();
  });

  it("a code that arrives after the dialog moved on to another template is not shown there", async () => {
    const user = userEvent.setup();
    const made = deferred<string>();
    share.createShareCode.mockReturnValue(made.promise);
    place += 1000;
    await seedTemplates([makeTemplate({ gx: 100_000 + place }), makeTemplate({ id: "t2", name: "Dragon", gx: 100_500 + place })]);
    render(<TemplateShareDialog />);
    act(() => state().setSharing("t1"));
    await act(async () => {});
    await user.click(createButton());
    await within(dialog()).findByText("Making the code…");
    // The first template goes away meanwhile (deleted on another device), then another is shared.
    act(() => state().remove("t1"));
    act(() => state().setSharing("t2"));
    await act(async () => {});
    await act(async () => made.resolve("CODE123456"));
    await act(async () => {});
    expect(dialog()).toHaveAccessibleDescription("Anyone with the code can import Dragon at the same place.");
    expect(within(dialog()).queryByRole("button", { name: /^Copy template code/ })).toBeNull();
    expect(createButton()).toBeEnabled();
  });
});
