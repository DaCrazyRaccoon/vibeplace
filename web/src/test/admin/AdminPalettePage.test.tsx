/**
 * src/pages/admin/AdminPalettePage.tsx: the owner's colours page. It lists
 * the custom and the built-in colours, adds a custom colour and edits one
 * colour in a dialog, sending only what changed.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { PaletteEntry, PaletteResponse } from "@/api/types";
import { PALETTE } from "@/game/palette";
import AdminPalettePage, { checkColorDraft, normalizeHex, type ColorDraft } from "@/pages/admin/AdminPalettePage";
import { type ApiMock, deferred, installRadixPolyfills, pending, resetApiMock } from "./helpers";
import { builtInColors, paletteWith } from "../helpers/palette";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

installRadixPolyfills();

const mockApi = api as unknown as ApiMock;
const response = (colors: PaletteEntry[]): PaletteResponse => ({ version: colors.length, colors });

const MINT: PaletteEntry = { id: 64, name: "Mint", hex: "#AAFFCC", paid: false, price: 0, enabled: true, custom: true };
const ROSE: PaletteEntry = { id: 65, name: "Rose", hex: "#FF0077", paid: true, price: 750, enabled: true, custom: true };
const GONE: PaletteEntry = { id: 66, name: "Gone", hex: "#010203", paid: false, price: 0, enabled: false, custom: true };

/** Renders the page with `colors` as the server's palette and waits for the lists. */
async function renderPage(colors: PaletteEntry[] = builtInColors()) {
  mockApi.getPalette.mockResolvedValue(response(colors));
  const view = render(
    <MemoryRouter initialEntries={["/admin/palette"]}>
      <AdminPalettePage />
    </MemoryRouter>,
  );
  await screen.findByText(/^Default colours \(/);
  return view;
}

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const premium = () => screen.getByRole("checkbox", { name: "Premium" });
const submitAdd = () => fireEvent.click(screen.getByRole("button", { name: "Add colour" }));

/** Opens the edit dialog of the colour called `name`; queries run inside it. */
async function openEdit(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));
  return within(await screen.findByRole("dialog"));
}

beforeEach(() => {
  resetApiMock(mockApi);
  vi.clearAllMocks();
});

describe("AdminPalettePage lists", () => {
  it("shows skeletons while the palette loads, and asks for it once", () => {
    mockApi.getPalette.mockReturnValue(pending());
    const { container } = render(<AdminPalettePage />);
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[aria-busy]")).not.toBeNull();
    expect(screen.queryByText("Add a colour")).toBeNull();
  });

  it("with the built-in palette: Custom colours (0) with its empty text and Default colours (63)", async () => {
    await renderPage();
    expect(screen.getByText("Custom colours (0)")).toBeInTheDocument();
    expect(screen.getByText("No custom colours yet.")).toBeInTheDocument();
    expect(screen.getByText("Default colours (63)")).toBeInTheDocument();
    expect(screen.getByText("Their colour values are fixed.")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(63);
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(63);
  });

  it("each row shows the name, the colour value and Free, the price or Retired", async () => {
    await renderPage([...builtInColors({ 33: { price: 1234 } }), MINT, ROSE, GONE]);
    expect(screen.getByText("Custom colours (3)")).toBeInTheDocument();
    expect(screen.queryByText("No custom colours yet.")).toBeNull();
    const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    expect(row("Mint")).toHaveTextContent("#AAFFCC · Free");
    expect(row("Rose")).toHaveTextContent("#FF0077 · 750 droplets");
    expect(row("Gone")).toHaveTextContent("#010203 · Retired");
    expect(row("Black")).toHaveTextContent("#000000 · Free");
    expect(row("Medium Gray")).toHaveTextContent("#AAAAAA · 2,000 droplets");
    expect(row("Dark Red")).toHaveTextContent("#A50E1E · 1,234 droplets");
    expect(row("Mint").querySelector("span[aria-hidden]")).toHaveStyle({ backgroundColor: "#AAFFCC" });
  });

  it("lists custom colours in the custom card and built-in ones in the default card", async () => {
    await renderPage([...builtInColors(), MINT, ROSE]);
    const card = (title: string) => within(screen.getByText(title).closest("[data-slot=card]") as HTMLElement);
    expect(card("Custom colours (2)").getAllByRole("listitem")).toHaveLength(2);
    expect(card("Custom colours (2)").getByText("Rose")).toBeInTheDocument();
    expect(card("Default colours (63)").getAllByRole("listitem")).toHaveLength(63);
    expect(card("Default colours (63)").queryByText("Mint")).toBeNull();
  });

  it("a failed load shows the error with Retry, and Retry loads the lists", async () => {
    mockApi.getPalette.mockRejectedValueOnce(new Error("offline"));
    render(<AdminPalettePage />);
    expect(await screen.findByText("The colours could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("Add a colour")).toBeNull();
    mockApi.getPalette.mockResolvedValue(response(builtInColors()));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Default colours (63)")).toBeInTheDocument();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(2);
  });

  it("a full palette (255 colours) shows the limit in place of the form", async () => {
    await renderPage(paletteWith(Array.from({ length: 192 }, () => ({}))));
    expect(screen.getByText("The palette holds 255 colours at most.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add colour" })).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.getByText("Custom colours (192)")).toBeInTheDocument();
  });

  it("at 254 colours the form is still there", async () => {
    await renderPage(paletteWith(Array.from({ length: 191 }, () => ({}))));
    expect(screen.getByRole("button", { name: "Add colour" })).toBeInTheDocument();
  });
});

describe("AdminPalettePage: adding a colour", () => {
  it("starts with empty name and colour, Premium off and the price field switched off", async () => {
    await renderPage();
    expect(field("Name")).toHaveValue("");
    expect(field("Colour (hex)")).toHaveValue("");
    expect(premium()).toHaveAttribute("aria-checked", "false");
    expect(field("Price (droplets)")).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Players can paint with it" })).toBeNull();
    // The empty swatch and the placeholder show the same colour.
    expect(screen.getByLabelText("Pick a colour")).toHaveValue("#000000");
    expect(field("Colour (hex)")).toHaveAttribute("placeholder", "#000000");
    // The edit hints are not part of the add form.
    expect(screen.queryByText("Players who own it keep it.")).toBeNull();
    expect(screen.queryByText("Can change until the colour is on the canvas.")).toBeNull();
  });

  it("the price field is always there (nothing moves) and works only while Premium is ticked, with 2000 filled in", async () => {
    await renderPage();
    fireEvent.click(premium());
    expect(field("Price (droplets)")).toBeEnabled();
    expect(field("Price (droplets)")).toHaveValue("2000");
    fireEvent.click(premium());
    expect(field("Price (droplets)")).toBeDisabled();
  });

  it("takes a hex value without # and in lower case, and shows it as #RRGGBB", async () => {
    await renderPage();
    type("Colour (hex)", "ff0077");
    expect(field("Colour (hex)")).toHaveValue("#FF0077");
    expect(screen.getByLabelText("Pick a colour")).toHaveValue("#ff0077");
    type("Colour (hex)", "#aabbcc");
    expect(field("Colour (hex)")).toHaveValue("#AABBCC");
    // An unfinished value stays as typed until it is complete.
    type("Colour (hex)", "ab");
    expect(field("Colour (hex)")).toHaveValue("ab");
    type("Name", "Rose");
    type("Colour (hex)", "ff0077");
    mockApi.addPaletteColor.mockResolvedValue({ color: { ...ROSE, id: 64 } });
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), { ...ROSE, id: 64 }]));
    submitAdd();
    expect(mockApi.addPaletteColor).toHaveBeenCalledWith({ name: "Rose", hex: "#FF0077", paid: false, price: 0 });
    await screen.findByText("Custom colours (1)");
  });

  it("sends the trimmed name, the hex value in upper case, paid and price, then reads the palette again", async () => {
    await renderPage();
    type("Name", "  Rose  ");
    type("Colour (hex)", "#ff0077");
    fireEvent.click(premium());
    type("Price (droplets)", "750");
    mockApi.addPaletteColor.mockResolvedValue({ color: { ...ROSE, id: 64 } });
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), { ...ROSE, id: 64 }]));
    submitAdd();
    expect(mockApi.addPaletteColor).toHaveBeenCalledTimes(1);
    expect(mockApi.addPaletteColor).toHaveBeenCalledWith({ name: "Rose", hex: "#FF0077", paid: true, price: 750 });
    expect(await screen.findByText("Custom colours (1)")).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Rose added.");
    expect(toast.error).not.toHaveBeenCalled();
    // Once for the first load, once for this list, once for the palette the app paints with.
    await waitFor(() => expect(mockApi.getPalette).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(PALETTE[64]).toMatchObject({ name: "Rose", access: "paid", price: 750 }));
  });

  it("a free colour goes out with paid false and price 0, whatever the switched-off price field held", async () => {
    await renderPage();
    type("Name", "Mint");
    type("Colour (hex)", "#AAFFCC");
    fireEvent.click(premium());
    type("Price (droplets)", "999");
    fireEvent.click(premium());
    mockApi.addPaletteColor.mockResolvedValue({ color: MINT });
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), MINT]));
    submitAdd();
    expect(mockApi.addPaletteColor).toHaveBeenCalledWith({ name: "Mint", hex: "#AAFFCC", paid: false, price: 0 });
    expect(await screen.findByText("Custom colours (1)")).toBeInTheDocument();
  });

  it("empties the form after a colour was added", async () => {
    await renderPage();
    type("Name", "Rose");
    type("Colour (hex)", "#FF0077");
    fireEvent.click(premium());
    mockApi.addPaletteColor.mockResolvedValue({ color: { ...ROSE, id: 64 } });
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), { ...ROSE, id: 64 }]));
    submitAdd();
    await screen.findByText("Custom colours (1)");
    expect(field("Name")).toHaveValue("");
    expect(field("Colour (hex)")).toHaveValue("");
    expect(premium()).toHaveAttribute("aria-checked", "false");
  });

  it("the colour picker fills the hex field in upper case and follows a valid typed value", async () => {
    await renderPage();
    const picker = screen.getByLabelText("Pick a colour") as HTMLInputElement;
    expect(picker).toHaveValue("#000000");
    fireEvent.change(picker, { target: { value: "#aabbcc" } });
    expect(field("Colour (hex)")).toHaveValue("#AABBCC");
    type("Colour (hex)", "#112233");
    expect(picker).toHaveValue("#112233");
    type("Colour (hex)", "#11");
    expect(picker).toHaveValue("#000000");
  });

  it.each<[string, { name: string; hex: string; price?: string }, string, string]>([
    ["an empty name", { name: "   ", hex: "#FF0077" }, "Name", "Use 1 to 32 characters."],
    ["a hex value with a wrong digit", { name: "Rose", hex: "FF007G" }, "Colour (hex)", "Use a hex value like #1A2B3C."],
    ["a short hex value", { name: "Rose", hex: "#F07" }, "Colour (hex)", "Use a hex value like #1A2B3C."],
    ["an empty hex value", { name: "Rose", hex: "" }, "Colour (hex)", "Use a hex value like #1A2B3C."],
    ["a price of 0", { name: "Rose", hex: "#FF0077", price: "0" }, "Price (droplets)", "Use 1 to 1,000,000 droplets."],
    ["a price that is not a number (the letters are dropped)", { name: "Rose", hex: "#FF0077", price: "lots" }, "Price (droplets)", "Use 1 to 1,000,000 droplets."],
    ["an empty price", { name: "Rose", hex: "#FF0077", price: "" }, "Price (droplets)", "Use 1 to 1,000,000 droplets."],
    ["a price above 1,000,000", { name: "Rose", hex: "#FF0077", price: "1000001" }, "Price (droplets)", "Use 1 to 1,000,000 droplets."],
  ])("%s shows its error under the field and sends nothing", async (_what, draft, label, message) => {
    await renderPage();
    type("Name", draft.name);
    if (draft.hex) type("Colour (hex)", draft.hex);
    if (draft.price !== undefined) {
      fireEvent.click(premium());
      type("Price (droplets)", draft.price);
    }
    // Every field keeps one line for its note: an error moves nothing.
    const notes = ["add-color-name-note", "add-color-hex-note", "add-color-price-note"].map((id) => document.getElementById(id)!);
    for (const note of notes) expect(note).toHaveClass("min-h-4");
    expect(screen.queryByRole("alert")).toBeNull();
    submitAdd();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(message);
    expect(field(label)).toHaveAttribute("aria-invalid", "true");
    expect(field(label)).toHaveAttribute("aria-describedby", alert.id);
    expect(notes).toContain(alert);
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockApi.addPaletteColor).not.toHaveBeenCalled();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    expect(field("Name")).toHaveValue(draft.name);
    // Typing in the field again clears its error.
    type(label, label === "Name" ? "Rose 2" : label === "Colour (hex)" ? "#112233" : "5");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field(label)).toHaveAttribute("aria-invalid", "false");
  });

  it("the name field stops at 32 characters and the hex field at 7", async () => {
    await renderPage();
    expect(field("Name")).toHaveAttribute("maxlength", "32");
    expect(field("Colour (hex)")).toHaveAttribute("maxlength", "7");
  });

  it("the button is disabled while the request is in flight", async () => {
    await renderPage();
    type("Name", "Mint");
    type("Colour (hex)", "#AAFFCC");
    const request = deferred<{ color: PaletteEntry }>();
    mockApi.addPaletteColor.mockReturnValue(request.promise);
    submitAdd();
    expect(screen.getByRole("button", { name: "Add colour" })).toBeDisabled();
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), MINT]));
    await act(async () => request.resolve({ color: MINT }));
    expect(await screen.findByText("Custom colours (1)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add colour" })).toBeEnabled();
  });

  it("shows the server's message in a toast, keeps what was typed and does not reload", async () => {
    await renderPage();
    type("Name", "Red again");
    type("Colour (hex)", "#ED1C24");
    mockApi.addPaletteColor.mockRejectedValue(new ApiError(409, "This colour is in the palette already"));
    submitAdd();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This colour is in the palette already"));
    expect(toast.success).not.toHaveBeenCalled();
    expect(field("Name")).toHaveValue("Red again");
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Add colour" })).toBeEnabled());
  });

  it.each<[string, unknown]>([
    ["a 500", new ApiError(500, "Internal Server Error")],
    ["a network error", new Error("Failed to fetch")],
    ["an error without a message", new ApiError(400, "")],
  ])("%s shows the general save error", async (_what, error) => {
    await renderPage();
    type("Name", "Mint");
    type("Colour (hex)", "#AAFFCC");
    mockApi.addPaletteColor.mockRejectedValue(error);
    submitAdd();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The colour could not be saved."));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add colour" })).toBeEnabled());
  });
});

describe("AdminPalettePage: editing a built-in colour", () => {
  it("shows the name and Premium with its price, but no hex field and no 'Players can paint with it' box", async () => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    expect(dialog.getByRole("heading", { name: "Edit Medium Gray" })).toBeInTheDocument();
    expect(dialog.getByLabelText("Name")).toHaveValue("Medium Gray");
    expect(dialog.getByRole("checkbox", { name: "Premium" })).toHaveAttribute("aria-checked", "true");
    expect(dialog.getByLabelText("Price (droplets)")).toHaveValue("2000");
    expect(dialog.queryByLabelText("Colour (hex)")).toBeNull();
    expect(dialog.queryByLabelText("Pick a colour")).toBeNull();
    expect(dialog.queryByRole("checkbox", { name: "Players can paint with it" })).toBeNull();
    expect(dialog.getByText("Players who own it keep it.")).toBeInTheDocument();
  });

  it("a free built-in colour opens with Premium off, the price switched off and no word about owners", async () => {
    await renderPage();
    const dialog = await openEdit("Black");
    expect(dialog.getByRole("checkbox", { name: "Premium" })).toHaveAttribute("aria-checked", "false");
    expect(dialog.getByLabelText("Price (droplets)")).toBeDisabled();
    // Nobody owns a colour that was never premium.
    expect(dialog.queryByText("Players who own it keep it.")).toBeNull();
    // The title swatch has a border that shows on the dialog (black on dark, white on light).
    expect(screen.getByRole("heading", { name: "Edit Black" }).querySelector("span")).toHaveClass("border", "border-text/40");
  });

  it("on a touch device the dialog takes the focus, not the name field (no keyboard)", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
    try {
      await renderPage();
      const dialog = await openEdit("Medium Gray");
      await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
      expect(dialog.getByLabelText("Name")).not.toHaveFocus();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it("unticking Premium sends only { paid: false }, then closes and reads the palette again", async () => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    fireEvent.click(dialog.getByRole("checkbox", { name: "Premium" }));
    expect(dialog.getByLabelText("Price (droplets)")).toBeDisabled();
    // It was premium when the dialog opened: the owners' line stays.
    expect(dialog.getByText("Players who own it keep it.")).toBeInTheDocument();
    const saved = builtInColors({ 32: { paid: false } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: saved[31] });
    mockApi.getPalette.mockResolvedValue(response(saved));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledTimes(1);
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(32, { paid: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith("Medium Gray saved.");
    await waitFor(() => expect(mockApi.getPalette).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByText("Medium Gray").closest("li")).toHaveTextContent("#AAAAAA · Free"));
    await waitFor(() => expect(PALETTE[32].access).toBe("default"));
  });

  it("a new price sends only { price }", async () => {
    await renderPage();
    const dialog = await openEdit("Dark Red");
    fireEvent.change(dialog.getByLabelText("Price (droplets)"), { target: { value: "1234" } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: builtInColors({ 33: { price: 1234 } })[32] });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(33, { price: 1234 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("making a free colour premium sends { paid: true, price } with the price as typed", async () => {
    await renderPage();
    const dialog = await openEdit("White");
    fireEvent.click(dialog.getByRole("checkbox", { name: "Premium" }));
    expect(dialog.getByLabelText("Price (droplets)")).toHaveValue("2000");
    fireEvent.change(dialog.getByLabelText("Price (droplets)"), { target: { value: "300" } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: builtInColors({ 5: { paid: true, price: 300 } })[4] });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(5, { paid: true, price: 300 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a new name sends only the trimmed { name }", async () => {
    await renderPage();
    const dialog = await openEdit("White");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: " Snow " } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: builtInColors({ 5: { name: "Snow" } })[4] });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(5, { name: "Snow" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Snow saved."));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Save with nothing changed closes the dialog without a call", async () => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a name that only gained spaces around it counts as nothing changed", async () => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "  Medium Gray " } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
  });

  it("Cancel closes the dialog without a call, and the next Edit starts from the stored values", async () => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Changed" } });
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
    const again = await openEdit("Medium Gray");
    expect(again.getByLabelText("Name")).toHaveValue("Medium Gray");
  });

  it.each<[string, string, string, string]>([
    ["an empty name", "Name", "", "Use 1 to 32 characters."],
    ["a price of 0", "Price (droplets)", "0", "Use 1 to 1,000,000 droplets."],
    ["an empty price", "Price (droplets)", "", "Use 1 to 1,000,000 droplets."],
  ])("%s shows its error under the field, sends nothing and keeps the dialog open", async (_what, label, value, message) => {
    await renderPage();
    const dialog = await openEdit("Medium Gray");
    fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(dialog.getByRole("alert")).toHaveTextContent(message);
    expect(dialog.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("AdminPalettePage: editing a custom colour", () => {
  const withCustoms = () => renderPage([...builtInColors(), MINT, ROSE, GONE]);

  it("shows the hex field, the picker and the 'Players can paint with it' box, ticked", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    expect(dialog.getByLabelText("Colour (hex)")).toHaveValue("#AAFFCC");
    expect(dialog.getByLabelText("Pick a colour")).toHaveValue("#aaffcc");
    expect(dialog.getByRole("checkbox", { name: "Players can paint with it" })).toHaveAttribute("aria-checked", "true");
    // Each hint sits with the control it is about.
    expect(document.getElementById("edit-color-hex-note")).toHaveTextContent("Can change until the colour is on the canvas.");
    const retire = dialog.getByRole("checkbox", { name: "Players can paint with it" });
    expect(retire.parentElement!.nextElementSibling).toHaveTextContent("Pixels of a retired colour stay.");
    // Mint was never premium.
    expect(dialog.queryByText("Players who own it keep it.")).toBeNull();
  });

  it("unticking 'Players can paint with it' retires the colour with only { enabled: false }", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.click(dialog.getByRole("checkbox", { name: "Players can paint with it" }));
    mockApi.updatePaletteColor.mockResolvedValue({ color: { ...MINT, enabled: false } });
    mockApi.getPalette.mockResolvedValue(response([...builtInColors(), { ...MINT, enabled: false }, ROSE, GONE]));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(64, { enabled: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByText("Mint").closest("li")).toHaveTextContent("#AAFFCC · Retired"));
    await waitFor(() => expect(PALETTE[64]?.enabled).toBe(false));
  });

  it("a retired colour opens unticked and ticking the box sends { enabled: true }", async () => {
    await withCustoms();
    const dialog = await openEdit("Gone");
    const box = dialog.getByRole("checkbox", { name: "Players can paint with it" });
    expect(box).toHaveAttribute("aria-checked", "false");
    fireEvent.click(box);
    mockApi.updatePaletteColor.mockResolvedValue({ color: { ...GONE, enabled: true } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(66, { enabled: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a new colour value goes out in upper case as only { hex }", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Colour (hex)"), { target: { value: "#00aabb" } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: { ...MINT, hex: "#00AABB" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(64, { hex: "#00AABB" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("the same colour value in lower case counts as nothing changed", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Colour (hex)"), { target: { value: "#aaffcc" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
  });

  it("a bad colour value shows its error under the field and sends nothing", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Colour (hex)"), { target: { value: "#00AAB" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Use a hex value like #1A2B3C.");
    expect(dialog.getByLabelText("Colour (hex)")).toHaveAttribute("aria-invalid", "true");
    expect(mockApi.updatePaletteColor).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("several changes go out together, without the fields that stayed", async () => {
    await withCustoms();
    const dialog = await openEdit("Rose");
    expect(dialog.getByLabelText("Price (droplets)")).toHaveValue("750");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Ruby" } });
    fireEvent.change(dialog.getByLabelText("Price (droplets)"), { target: { value: "900" } });
    mockApi.updatePaletteColor.mockResolvedValue({ color: { ...ROSE, name: "Ruby", price: 900 } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(65, { name: "Ruby", price: 900 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("making a premium colour free sends only { paid: false }, not its old price", async () => {
    await withCustoms();
    const dialog = await openEdit("Rose");
    fireEvent.click(dialog.getByRole("checkbox", { name: "Premium" }));
    mockApi.updatePaletteColor.mockResolvedValue({ color: { ...ROSE, paid: false } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(mockApi.updatePaletteColor).toHaveBeenCalledWith(65, { paid: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the server's message in a toast and keeps the dialog open with what was typed", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Colour (hex)"), { target: { value: "#00AABB" } });
    const message = "This colour is on the canvas already, its value can no longer change";
    mockApi.updatePaletteColor.mockRejectedValue(new ApiError(409, message));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(dialog.getByLabelText("Colour (hex)")).toHaveValue("#00AABB");
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled());
  });

  it("a 500 shows the general save error", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Sea" } });
    mockApi.updatePaletteColor.mockRejectedValue(new ApiError(500, "Internal Server Error"));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The colour could not be saved."));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled());
  });

  it("Save and Cancel are disabled while the request is in flight, and Escape does not close the dialog", async () => {
    await withCustoms();
    const dialog = await openEdit("Mint");
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Sea" } });
    const request = deferred<{ color: PaletteEntry }>();
    mockApi.updatePaletteColor.mockReturnValue(request.promise);
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await act(async () => request.resolve({ color: { ...MINT, name: "Sea" } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("AdminPalettePage: all problems at once", () => {
  it("shows every wrong field after one submit, puts the focus in the first, and clears each as it is fixed", async () => {
    await renderPage();
    fireEvent.click(premium());
    type("Price (droplets)", "0");
    submitAdd();
    expect(screen.getAllByRole("alert").map((alert) => alert.id)).toEqual(["add-color-name-note", "add-color-hex-note", "add-color-price-note"]);
    expect(field("Name")).toHaveFocus();
    type("Name", "Rose");
    expect(screen.getAllByRole("alert").map((alert) => alert.id)).toEqual(["add-color-hex-note", "add-color-price-note"]);
    // A free colour has no price to be wrong.
    fireEvent.click(premium());
    expect(screen.getAllByRole("alert").map((alert) => alert.id)).toEqual(["add-color-hex-note"]);
    expect(mockApi.addPaletteColor).not.toHaveBeenCalled();
  });

  it("the price field takes digits only", async () => {
    await renderPage();
    fireEvent.click(premium());
    type("Price (droplets)", "2,5a0.9");
    expect(field("Price (droplets)")).toHaveValue("2509");
    expect(field("Price (droplets)")).toHaveAttribute("pattern", "[0-9]*");
  });

  it("a price of 1 reads '1 droplet'", async () => {
    await renderPage([...builtInColors(), { ...ROSE, price: 1 }]);
    expect(screen.getByText(/1 droplet$/)).toBeInTheDocument();
  });
});

describe("checkColorDraft", () => {
  const draft = (overrides: Partial<ColorDraft> = {}): ColorDraft => ({
    name: "Mint",
    hex: "#AAFFCC",
    paid: false,
    price: "2000",
    enabled: true,
    ...overrides,
  });

  it("a free colour: trimmed name, upper-case hex, price 0 whatever was typed", () => {
    expect(checkColorDraft(draft({ name: "  Mint ", hex: " #aaffcc ", price: "nonsense" }))).toEqual({
      ok: true,
      values: { name: "Mint", hex: "#AAFFCC", paid: false, price: 0, enabled: true },
    });
  });

  it("a premium colour carries its typed price", () => {
    expect(checkColorDraft(draft({ paid: true, price: " 750 " }))).toEqual({
      ok: true,
      values: { name: "Mint", hex: "#AAFFCC", paid: true, price: 750, enabled: true },
    });
  });

  it("passes enabled through", () => {
    const checked = checkColorDraft(draft({ enabled: false }));
    expect(checked.ok && checked.values.enabled).toBe(false);
  });

  it.each([
    ["", false],
    ["   ", false],
    ["x", true],
    ["x".repeat(32), true],
    ["x".repeat(33), false],
    [` ${"x".repeat(32)} `, true],
  ])("name %j is valid: %s", (name, ok) => {
    const checked = checkColorDraft(draft({ name }));
    expect(checked.ok).toBe(ok);
    if (!checked.ok) expect(checked.problem).toBe("admin.palette.badName");
  });

  it.each([
    ["#000000", true],
    ["#abcdef", true],
    ["#ABCDEF", true],
    ["", false],
    ["#ABC", false],
    ["ABCDEF", true],
    ["abcdef", true],
    [" abcdef ", true],
    ["#ABCDEG", false],
    ["#ABCDEF0", false],
    ["# ABCDE", false],
  ])("hex %j is valid: %s", (hex, ok) => {
    const checked = checkColorDraft(draft({ hex }));
    expect(checked.ok).toBe(ok);
    if (!checked.ok) expect(checked.problem).toBe("admin.palette.badHex");
    if (checked.ok) expect(checked.values.hex).toMatch(/^#[0-9A-F]{6}$/);
  });

  it.each([
    ["1a2b3c", "#1A2B3C"],
    ["#1a2b3c", "#1A2B3C"],
    [" #1A2B3C ", "#1A2B3C"],
    ["1a2", "1a2"],
    ["#1a2b3", "#1a2b3"],
    ["", ""],
  ])("normalizeHex(%j) is %j", (typed, shown) => {
    expect(normalizeHex(typed)).toBe(shown);
  });

  it.each([
    ["1", true],
    ["1000000", true],
    ["0", false],
    ["-5", false],
    ["1000001", false],
    ["1.5", false],
    ["1e3", false],
    ["", false],
    ["abc", false],
    ["2,000", false],
  ])("premium price %j is valid: %s", (price, ok) => {
    const checked = checkColorDraft(draft({ paid: true, price }));
    expect(checked.ok).toBe(ok);
    if (!checked.ok) expect(checked.problem).toBe("admin.palette.badPrice");
  });

  it("reports every wrong field at once; the first is the name, then the hex value, then the price", () => {
    expect(checkColorDraft(draft({ name: "", hex: "x", paid: true, price: "0" }))).toEqual({
      ok: false,
      field: "name",
      problem: "admin.palette.badName",
      problems: { name: "admin.palette.badName", hex: "admin.palette.badHex", price: "admin.palette.badPrice" },
    });
    expect(checkColorDraft(draft({ hex: "x", paid: true, price: "0" }))).toMatchObject({
      field: "hex",
      problems: { hex: "admin.palette.badHex", price: "admin.palette.badPrice" },
    });
    expect(checkColorDraft(draft({ paid: true, price: "0" }))).toMatchObject({ field: "price", problems: { price: "admin.palette.badPrice" } });
  });
});
