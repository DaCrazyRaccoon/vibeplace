import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminGameEvent } from "@/api/types";
import { lngLatToTilePixel } from "@/game/coords";
import AdminEventsPage from "@/pages/admin/AdminEventsPage";
import { type ApiMock, confirmDialog, deferred, makeEvent, pending, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as ApiMock;
const NOW = new Date("2026-09-04T12:00:00.000Z");

function renderPage(events: AdminGameEvent[] | null = []) {
  if (events) mockApi.getAdminGameEvents.mockResolvedValue({ events });
  return render(
    <MemoryRouter initialEntries={["/admin/events"]}>
      <AdminEventsPage />
    </MemoryRouter>,
  );
}

/** Renders the page with no events, waits until the empty list has loaded and opens the new-event form. */
async function renderLoadedPage() {
  const view = renderPage();
  await screen.findByText("No events yet");
  fireEvent.click(screen.getByRole("button", { name: "New event" }));
  return view;
}

/** The box of rows: the status chips above it carry the same words. */
const log = () => within(screen.getByRole("region", { name: "Events log" }));
const rowOf = (title: string) => log().getByText(title).closest("[data-slot=event-row]") as HTMLElement;
/** An ended event is one line until it is clicked. */
const openRow = (title: string) => fireEvent.click(log().getByText(title).closest("button") as HTMLElement);
/** Opens the one menu of a row and returns it. */
async function openMenu(title?: string) {
  const button = title
    ? within(rowOf(title)).getByRole("button", { name: `Actions for ${title}` })
    : await screen.findByRole("button", { name: /^Actions for / });
  fireEvent.click(button);
  return screen.findByRole("menu");
}
/** Picks an item of a row's menu: the action runs once the menu has closed. */
async function choose(item: string, title?: string) {
  const menu = await openMenu(title);
  await act(async () => {
    fireEvent.click(within(menu).getByRole("menuitem", { name: item }));
  });
}

const tileTitles = () => screen.getAllByTitle(/^\[\d+, \d+\]$/).map((tile) => tile.getAttribute("title"));
const firstTile = () => tileTitles()[0];
const jumpTo = (text: string) => {
  fireEvent.change(screen.getByLabelText("Jump to location"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Jump" }));
};
/** The pan buttons are labelled in words, not arrow glyphs (audit B-73). */
const MOVE_LABELS = {
  "←": "Move the grid left",
  "→": "Move the grid right",
  "↑": "Move the grid up",
  "↓": "Move the grid down",
} as const;
const move = (label: keyof typeof MOVE_LABELS, times = 1) => {
  for (let i = 0; i < times; i++) fireEvent.click(screen.getByRole("button", { name: MOVE_LABELS[label] }));
};
const selectedHint = () => screen.getByText(/selected\. Each tile/).textContent ?? "";

beforeEach(() => {
  resetApiMock(mockApi);
  vi.clearAllMocks();
  mockApi.getAntibotConfig.mockResolvedValue({ turnstileSiteKey: null, stepUp: true, paintTicket: true });
  // The polls section loads its own list (its tests: PollsSection.test.tsx).
  mockApi.getAdminEventPolls.mockResolvedValue({ polls: [] });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AdminEventsPage list", () => {
  it("loads the events once and shows the loading state meanwhile", async () => {
    mockApi.getAdminGameEvents.mockReturnValue(pending());
    render(
      <MemoryRouter>
        <AdminEventsPage />
      </MemoryRouter>,
    );
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading…")).toHaveTextContent("Loading…");
    // The polls section has its own list.
    expect(await screen.findByText("No polls yet")).toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    renderPage([]);
    expect(await screen.findByText("No events yet")).toBeInTheDocument();
  });

  it("shows the error state and retries", async () => {
    mockApi.getAdminGameEvents.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ events: [] });
    render(
      <MemoryRouter>
        <AdminEventsPage />
      </MemoryRouter>,
    );
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("No events yet")).toBeInTheDocument();
  });

  it("derives Active / Settling… / Ended from endedAt and endsAt", async () => {
    renderPage([
      makeEvent({ id: 1, title: "Future", endsAt: "2026-09-10T00:00:00.000Z" }),
      makeEvent({ id: 2, title: "Overdue", endsAt: "2026-09-03T00:00:00.000Z" }),
      makeEvent({ id: 3, title: "Done", endsAt: "2026-09-03T00:00:00.000Z", endedAt: "2026-09-03T00:00:01.000Z" }),
    ]);
    await screen.findByText("Future");
    expect(within(rowOf("Future")).getByText("Active")).toBeInTheDocument();
    expect(within(rowOf("Overdue")).getByText("Settling…")).toBeInTheDocument();
    expect(within(rowOf("Done")).getByText("Ended")).toBeInTheDocument();
    // "End event now" on everything that is not ended, including overdue events.
    const items = async (title: string) => {
      const menu = await openMenu(title);
      const names = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      return names;
    };
    expect(await items("Future")).toEqual(["Edit", "End event now"]);
    expect(await items("Overdue")).toEqual(["Edit", "End event now"]);
    expect(await items("Done")).toEqual(["Event page", "Delete"]);
  });

  it("treats an event ending exactly now as settling", async () => {
    renderPage([makeEvent({ id: 1, title: "Edge", endsAt: NOW.toISOString() })]);
    await screen.findByText("Edge");
    expect(log().getByText("Settling…")).toBeInTheDocument();
  });

  it("tints the status badge green for active, amber for settling and blue for ended", async () => {
    renderPage([
      makeEvent({ id: 1, title: "Future", endsAt: "2026-09-10T00:00:00.000Z" }),
      makeEvent({ id: 2, title: "Overdue", endsAt: "2026-09-03T00:00:00.000Z" }),
      makeEvent({ id: 3, title: "Done", endsAt: "2026-09-03T00:00:00.000Z", endedAt: "2026-09-03T00:00:01.000Z" }),
    ]);
    await screen.findByText("Future");
    const tint = (label: string) => (log().getByText(label).parentElement as HTMLElement).className;
    expect(tint("Active")).toContain("bg-success-bg");
    expect(tint("Settling…")).toContain("bg-warning-bg");
    expect(tint("Ended")).toContain("bg-info-bg");
  });

  it("shows the end time in the viewer's locale", async () => {
    renderPage([makeEvent({ endsAt: "2026-09-10T00:00:00.000Z" })]);
    await screen.findByText("Party");
    expect(screen.getByText(new Date("2026-09-10T00:00:00.000Z").toLocaleString())).toBeInTheDocument();
  });

  it("renders the meta line: id, reward, cooldown, tiles, template and map link", async () => {
    renderPage([
      makeEvent({
        id: 12,
        title: "Party",
        rewardDroplets: 100_000,
        lowerCooldown: true,
        tiles: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
          { x: 3, y: 1 },
        ],
        templateCode: "ABC123XYZ0",
        message: "Paint the thing",
        locationLat: 10.5,
        locationLng: -20.25,
      }),
    ]);
    await screen.findByText("Party");
    expect(screen.getByText("#12")).toBeInTheDocument();
    expect(screen.getByText((100_000).toLocaleString())).toBeInTheDocument();
    expect(screen.getByText("2s cooldown")).toBeInTheDocument();
    expect(screen.getByText("3 tile(s) · template ABC123XYZ0")).toBeInTheDocument();
    expect(screen.getByText("Paint the thing")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open location" })).toHaveAttribute(
      "href",
      "/?lat=10.5&lng=-20.25&zoom=12",
    );
  });

  it("omits the cooldown tag, template and message when absent", async () => {
    renderPage([makeEvent({ lowerCooldown: false, templateCode: null, message: null })]);
    await screen.findByText("Party");
    expect(screen.queryByText("2s cooldown")).toBeNull();
    expect(screen.getByText("1 tile(s)")).toBeInTheDocument();
  });

  it("renders payouts with server percentages or a computed fallback", async () => {
    renderPage([
      makeEvent({
        id: 3,
        endedAt: "2026-09-03T00:00:01.000Z",
        payouts: {
          totalPixels: 1000,
          participants: [
            { userId: 1, name: "Alice", pixels: 600, percent: 60, droplets: 6000 },
            { userId: 2, name: "Bob", pixels: 333, droplets: 3330 },
          ],
        },
      }),
    ]);
    await screen.findByText("Party");
    openRow("Party");
    expect(screen.getByText("Payout: 1,000 pixel(s) by 2 participant(s)")).toBeInTheDocument();
    expect(screen.getByText("600 px (60%) → 6,000 droplets")).toBeInTheDocument();
    expect(screen.getByText("333 px (33.3%) → 3,330 droplets")).toBeInTheDocument();
  });

  it("explains an empty payout", async () => {
    renderPage([
      makeEvent({ endedAt: "2026-09-03T00:00:01.000Z", payouts: { totalPixels: 0, participants: [] } }),
    ]);
    await screen.findByText("Party");
    openRow("Party");
    expect(screen.getByText("Payout: 0 pixel(s) by 0 participant(s)")).toBeInTheDocument();
    expect(screen.getByText("Nobody painted in the event area. No droplets were paid out.")).toBeInTheDocument();
  });

  it("uses 0% when the total is zero and no percent is given", async () => {
    renderPage([
      makeEvent({
        endedAt: "2026-09-03T00:00:01.000Z",
        payouts: { totalPixels: 0, participants: [{ userId: 1, name: "A", pixels: 0, droplets: 0 }] },
      }),
    ]);
    await screen.findByText("Party");
    openRow("Party");
    expect(screen.getByText("0 px (0%) → 0 droplets")).toBeInTheDocument();
  });
});

describe("AdminEventsPage end now", () => {
  it("ends without rewards when the box is ticked", async () => {
    renderPage([makeEvent({ id: 6, title: "Oops" })]);
    mockApi.endGameEvent.mockResolvedValue({ success: true });
    await choose("End event now");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "End without rewards" }));
    expect(within(dialog).getByText(/nothing is paid out/)).not.toHaveClass("invisible");
    expect(within(dialog).getByText(/reward is split/)).toHaveClass("invisible");
    fireEvent.click(within(dialog).getByRole("button", { name: "End event now" }));
    expect(mockApi.endGameEvent).toHaveBeenCalledWith(6, { rewards: false });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Event ended. No rewards were paid."));
  });
  it("says so in the list when an event ended without rewards", async () => {
    renderPage([
      makeEvent({ id: 7, title: "Gone", endedAt: new Date().toISOString(), payouts: { totalPixels: 0, participants: [], noRewards: true } }),
    ]);
    await screen.findByText("Gone");
    openRow("Gone");
    expect(screen.getByText("Ended without rewards")).toBeInTheDocument();
    expect(screen.queryByText(/Nobody painted/)).not.toBeInTheDocument();
  });
  it("confirms, ends the event, toasts and reloads", async () => {
    renderPage([makeEvent({ id: 5, title: "Party" })]);
    mockApi.endGameEvent.mockResolvedValue({ success: true });
    await choose("End event now");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent('End "Party" now?');
    expect(dialog).toHaveTextContent("The event closes immediately");
    fireEvent.click(within(dialog).getByRole("button", { name: "End event now" }));
    expect(mockApi.endGameEvent).toHaveBeenCalledWith(5);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Event ended and rewards paid out."));
    await waitFor(() => expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("toasts the error and keeps the dialog when ending fails", async () => {
    renderPage([makeEvent({ id: 5 })]);
    mockApi.endGameEvent.mockRejectedValue(new ApiError(409, "already ended"));
    await choose("End event now");
    await confirmDialog("End event now");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("already ended"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(1);
  });

  it("an ended event links to its page and is deleted after a confirmation", async () => {
    renderPage([makeEvent({ id: 5, title: "Old one", endedAt: "2026-09-01T00:00:00.000Z", payouts: { totalPixels: 0, participants: [] } })]);
    mockApi.deleteGameEvent.mockResolvedValue({ success: true });
    const menu = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: "Event page" })).toHaveAttribute("href", "/events/5");
    expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveAttribute("data-variant", "destructive");
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent('Delete "Old one"?');
    expect(mockApi.deleteGameEvent).not.toHaveBeenCalled();
    await act(async () => void (await confirmDialog("Delete")));
    expect(mockApi.deleteGameEvent).toHaveBeenCalledWith(5);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Event deleted"));
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(2);
  });

  it("a running event has no delete item, and its end item is marked destructive", async () => {
    renderPage([makeEvent({ id: 5 })]);
    const menu = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: "End event now" })).toHaveAttribute("data-variant", "destructive");
    expect(within(menu).queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Event page" })).toBeNull();
  });

  it("cancelling leaves the event alone", async () => {
    renderPage([makeEvent({ id: 5 })]);
    await choose("End event now");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.endGameEvent).not.toHaveBeenCalled();
  });
});

describe("TilePicker grid", () => {
  it("shows a 7×5 grid centred on the world with real-mode tile previews", async () => {
    await renderLoadedPage();
    const titles = tileTitles();
    expect(titles).toHaveLength(35);
    expect(titles[0]).toBe("[1021, 1022]");
    expect(titles[6]).toBe("[1027, 1022]");
    expect(titles[34]).toBe("[1027, 1026]");
    const tile = screen.getByTitle("[1021, 1022]");
    const img = within(tile).getByRole("presentation", { hidden: true });
    // One level-3 overview tile (8×8 native tiles) serves the 72 px preview (Batch 4, F5-6).
    expect(img).toHaveAttribute("src", "/files/s0/overview/3/127/127.png");
    expect(img).toHaveStyle({ width: "800%", height: "800%", left: "-500%", top: "-600%" });
    expect(within(tile).getByText("1021,1022")).toBeInTheDocument();
    expect(selectedHint()).toContain("0/100 selected");
  });

  it("hides a tile preview that fails to load", async () => {
    await renderLoadedPage();
    const img = within(screen.getByTitle("[1021, 1022]")).getByRole("presentation", { hidden: true });
    fireEvent.error(img);
    expect(img).toHaveStyle({ display: "none" });
  });


  it("moves two tiles per arrow press", async () => {
    await renderLoadedPage();
    move("←");
    expect(firstTile()).toBe("[1019, 1022]");
    move("↑");
    expect(firstTile()).toBe("[1019, 1020]");
    move("→", 2);
    expect(firstTile()).toBe("[1023, 1020]");
    move("↓", 3);
    expect(firstTile()).toBe("[1023, 1026]");
  });

  it("wraps left and right like the world, and stops at the top and bottom", async () => {
    await renderLoadedPage();
    jumpTo("[0, 0] · 0, 0");
    // Tile 0 sits in the middle column: the columns left of it are the world's last tiles.
    expect(tileTitles().slice(0, 7)).toEqual([
      "[2045, 0]", "[2046, 0]", "[2047, 0]", "[0, 0]", "[1, 0]", "[2, 0]", "[3, 0]",
    ]);
    move("←");
    move("↑");
    expect(firstTile()).toBe("[2043, 0]");
    jumpTo("[2047, 2047] · 999, 999");
    expect(firstTile()).toBe("[2044, 2043]");
    move("→", 3);
    move("↓");
    expect(firstTile()).toBe("[2, 2043]");
  });

  it("jumps to a pasted pixel-info copy", async () => {
    await renderLoadedPage();
    jumpTo("[1463, 854] · 214, 55");
    expect(firstTile()).toBe("[1460, 852]");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("jumps to a 'tile X,Y pixel X,Y' phrase and bare number pairs", async () => {
    await renderLoadedPage();
    jumpTo("tile 5,6 pixel 1,2");
    expect(firstTile()).toBe("[2, 4]");
    jumpTo("100 200 3 4");
    expect(firstTile()).toBe("[97, 198]");
  });

  it("rejects tile coordinates outside the world", async () => {
    await renderLoadedPage();
    jumpTo("[2048, 10] · 0, 0");
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't read that location. Paste a pixel copy, map link, or lat, lng.",
    );
    expect(firstTile()).toBe("[1021, 1022]");
  });

  it("jumps to a map link with lat/lng", async () => {
    await renderLoadedPage();
    const { tileX, tileY } = lngLatToTilePixel(-180, 0);
    jumpTo("https://openplace.test/?lat=0&lng=-180&zoom=12");
    expect(firstTile()).toBe(`[${(tileX - 3 + 2048) % 2048}, ${tileY - 2}]`);
  });

  it("jumps to a bare 'lat, lng' pair", async () => {
    await renderLoadedPage();
    const { tileX, tileY } = lngLatToTilePixel(30.25, 48.5);
    jumpTo("48.5, 30.25");
    expect(firstTile()).toBe(`[${tileX - 3}, ${tileY - 2}]`);
  });

  it("rejects latitudes beyond ±86, garbage and blank input", async () => {
    await renderLoadedPage();
    jumpTo("89, 0");
    jumpTo("hello world");
    jumpTo("   ");
    expect(toast.error).toHaveBeenCalledTimes(3);
    expect(firstTile()).toBe("[1021, 1022]");
  });

  it("T-7 (fixed in Batch 7): rejects a map link without lat/lng instead of jumping to 0,0", async () => {
    await renderLoadedPage();
    move("→", 5);
    expect(firstTile()).toBe("[1031, 1022]");
    jumpTo("https://openplace.test/");
    jumpTo("https://openplace.test/?lat=&lng=5");
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith("Couldn't read that location. Paste a pixel copy, map link, or lat, lng.");
    expect(firstTile()).toBe("[1031, 1022]");
  });

  it("reads a negative or bare number pair as lat, lng — so a tile pair without pixel coordinates is rejected", async () => {
    await renderLoadedPage();
    const { tileX, tileY } = lngLatToTilePixel(5, -1);
    jumpTo("-1, 5 · 0, 0");
    expect(toast.error).not.toHaveBeenCalled();
    expect(firstTile()).toBe(`[${tileX - 3}, ${tileY - 2}]`);
    jumpTo("[1463, 854]");
    jumpTo("1463, 854");
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(firstTile()).toBe(`[${tileX - 3}, ${tileY - 2}]`);
  });

  it("jumps on Enter without submitting anything", async () => {
    await renderLoadedPage();
    fireEvent.change(screen.getByLabelText("Jump to location"), { target: { value: "[10, 20] · 0, 0" } });
    const notPrevented = fireEvent.keyDown(screen.getByLabelText("Jump to location"), { key: "Enter" });
    expect(notPrevented).toBe(false);
    expect(firstTile()).toBe("[7, 18]");
  });
});

describe("TilePicker accessibility (audit B-73)", () => {
  it("labels the grid as a group and marks selected tiles as pressed", async () => {
    await renderLoadedPage();
    const group = screen.getByRole("group", { name: "Event tiles" });
    const tile = within(group).getByTitle("[1021, 1022]");
    expect(tile).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(tile);
    expect(tile).toHaveAttribute("aria-pressed", "true");
  });

  it("names the pan buttons in words", async () => {
    await renderLoadedPage();
    for (const name of Object.values(MOVE_LABELS)) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: "←" })).toBeNull();
  });
});

describe("TilePicker selection", () => {
  it("toggles tiles and counts them in the hint", async () => {
    await renderLoadedPage();
    const tile = screen.getByTitle("[1021, 1022]");
    fireEvent.click(tile);
    expect(selectedHint()).toContain("1/100 selected");
    expect(tile.className).toContain("ring-primary");
    fireEvent.click(screen.getByTitle("[1022, 1022]"));
    expect(selectedHint()).toContain("2/100 selected");
    fireEvent.click(tile);
    expect(selectedHint()).toContain("1/100 selected");
    expect(tile.className).not.toContain("ring-2");
  });

  it("keeps selections while the grid moves and offers Clear selection", async () => {
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    move("→", 5);
    expect(screen.queryByTitle("[1021, 1022]")).toBeNull();
    expect(selectedHint()).toContain("1/100 selected");
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(selectedHint()).toContain("0/100 selected");
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
  });

  it("caps the selection at 100 tiles but still allows deselecting", async () => {
    await renderLoadedPage();
    jumpTo("[100, 100] · 0, 0");
    for (const title of tileTitles()) fireEvent.click(screen.getByTitle(title!));
    jumpTo("[300, 300] · 0, 0");
    for (const title of tileTitles()) fireEvent.click(screen.getByTitle(title!));
    jumpTo("[500, 500] · 0, 0");
    const third = tileTitles();
    for (const title of third.slice(0, 30)) fireEvent.click(screen.getByTitle(title!));
    expect(selectedHint()).toContain("100/100 selected");
    fireEvent.click(screen.getByTitle(third[30]!));
    expect(selectedHint()).toContain("100/100 selected");
    fireEvent.click(screen.getByTitle(third[0]!));
    expect(selectedHint()).toContain("99/100 selected");
  });
});

describe("AdminEventsPage event types", () => {
  const pick = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
  const startButton = () => screen.getAllByRole("button", { name: "Start event", hidden: true })[0];
  const basics = () => {
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Hunt" } });
    fireEvent.change(screen.getByLabelText("Event ends"), { target: { value: "2026-09-10T12:00" } });
  };

  it("offers the eight types, classic first and chosen", async () => {
    await renderLoadedPage();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      expect.stringContaining("Classic"),
      expect.stringContaining("Community mosaic"),
      expect.stringContaining("World tour"),
      expect.stringContaining("Tile build"),
      expect.stringContaining("Colour clash"),
      expect.stringContaining("Treasure hunt"),
      expect.stringContaining("King of the hill"),
      expect.stringContaining("Blind canvas"),
    ]);
    expect(radios[0]).toHaveAttribute("aria-checked", "true");
  });

  it("shows each type its own fields", async () => {
    await renderLoadedPage();
    pick(/Treasure hunt/);
    expect(screen.getByLabelText("Clue")).toBeInTheDocument();
    expect(screen.queryByLabelText("Reward pool (droplets)")).toBeNull();
    expect(screen.queryByLabelText("Jump to location")).toBeNull();
    pick(/Colour clash/);
    expect(screen.getByLabelText("Prize per winner (droplets)")).toBeInTheDocument();
    expect(screen.getByLabelText("Jump to location")).toBeInTheDocument();
    pick(/Community mosaic/);
    expect(screen.getByLabelText("Final pool (droplets, optional)")).toBeInTheDocument();
    expect(screen.getByText("Milestones")).toBeInTheDocument();
    pick(/Tile build/);
    expect(screen.getByLabelText("Extra for finishing everything (droplets, optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Droplets shared per tile")).toBeInTheDocument();
    pick(/World tour/);
    expect(screen.getByText("Stop 2")).toBeInTheDocument();
  });

  it("creates a treasure hunt from its spots", async () => {
    mockApi.createGameEvent.mockResolvedValue({ success: true, id: 4 });
    await renderLoadedPage();
    pick(/Treasure hunt/);
    basics();
    fireEvent.click(startButton());
    expect(toast.error).toHaveBeenLastCalledWith("Couldn't read a spot's position.");
    fireEvent.change(screen.getByLabelText("Hidden pixel"), { target: { value: "[1463, 854] · 214, 55" } });
    fireEvent.click(startButton());
    expect(toast.error).toHaveBeenLastCalledWith("Each spot needs a clue.");
    fireEvent.change(screen.getByLabelText("Clue"), { target: { value: " Under the bridge " } });
    fireEvent.change(screen.getByLabelText("Prize each (droplets)"), { target: { value: "250" } });
    fireEvent.click(startButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Type: Treasure hunt.");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Start event" }));
    });
    expect(mockApi.uploadGameEventTarget).not.toHaveBeenCalled();
    expect(mockApi.createGameEvent).toHaveBeenCalledWith({
      type: "treasure",
      title: "Hunt",
      message: undefined,
      config: {
        spots: [{ tileX: 1463, tileY: 854, x: 214, y: 55, radius: 3, clue: "Under the bridge", winners: 3, droplets: 250 }],
      },
      endsAt: new Date("2026-09-10T12:00").toISOString(),
      templateCode: undefined,
      rewardDroplets: 0,
      lowerCooldown: false,
    });
  });

  it("limits an event to the picked colours, and offers none on a treasure hunt", async () => {
    mockApi.createGameEvent.mockResolvedValue({ success: true, id: 4 });
    await renderLoadedPage();
    pick(/Treasure hunt/);
    expect(screen.queryByText(/Any colour can be painted/)).toBeNull();
    pick(/King of the hill/);
    basics();
    fireEvent.change(screen.getByLabelText("Any pixel in the tile"), { target: { value: "[1463, 854] · 214, 55" } });
    fireEvent.change(screen.getByLabelText(/Prize pool/), { target: { value: "250" } });
    expect(screen.getByText(/Any colour can be painted/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Red" }));
    fireEvent.click(screen.getByRole("button", { name: "White" }));
    expect(screen.getByText(/Only these 2 colours/)).toBeInTheDocument();
    fireEvent.click(startButton());
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Start event" }));
    });
    expect(mockApi.createGameEvent.mock.calls[0]![0].config).toMatchObject({ paintColors: [5, 7] });
  });

  it("says so when the server could not make every share code", async () => {
    mockApi.getAdminGameEvents.mockResolvedValue({ events: [], shareCodes: "server" });
    mockApi.createGameEvent.mockResolvedValue({ success: true, id: 5, shareCodes: { made: 1, wanted: 3 } });
    render(
      <MemoryRouter initialEntries={["/admin/events"]}>
        <AdminEventsPage />
      </MemoryRouter>,
    );
    await screen.findByText("No events yet");
    fireEvent.click(screen.getByRole("button", { name: "New event" }));
    pick(/Treasure hunt/);
    basics();
    fireEvent.change(screen.getByLabelText("Hidden pixel"), { target: { value: "[1463, 854] · 214, 55" } });
    fireEvent.change(screen.getByLabelText("Clue"), { target: { value: "Under the bridge" } });
    fireEvent.change(screen.getByLabelText("Prize each (droplets)"), { target: { value: "250" } });
    fireEvent.click(startButton());
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Start event" }));
    });
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Some share codes were not made. The event runs without them."));
    expect(toast.success).toHaveBeenCalled();
  });

  it("clash: teams are picked from the ten named palettes, at most eight", async () => {
    await renderLoadedPage();
    pick(/Colour clash/);
    const group = screen.getByRole("group", { name: "Teams (0/8, pick 2 or more)" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Red (premium)", "Yellow", "Green", "Teal", "Blue", "Indigo (premium)", "Purple", "Pink", "Brown", "Gray",
    ]);
    expect(buttons[0]).toHaveAttribute("title", "Deep Red, Red, Dark Red");
    expect(screen.queryByText(/^Premium:/)).toBeNull();
    fireEvent.click(buttons[4]);
    fireEvent.click(buttons[0]);
    expect(screen.getByRole("group", { name: "Teams (2/8, pick 2 or more)" })).toBeInTheDocument();
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Premium: Dark Red. Each team can paint its colours inside the area without owning them.")).toBeInTheDocument();
    fireEvent.click(buttons[0]);
    expect(buttons[0]).toHaveAttribute("aria-pressed", "false");
    for (const button of buttons) fireEvent.click(button);
    // Blue was on: the click turned it off, then eight of the other nine fit.
    expect(buttons.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(8);
    expect(buttons[9]).toHaveAttribute("aria-pressed", "false");
  });

  it("warns about bots on clash and treasure when the server's checks are off", async () => {
    mockApi.getAntibotConfig.mockResolvedValue({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
    await renderLoadedPage();
    const warning = /anti-bot checks are off/;
    expect(screen.queryByText(warning)).toBeNull();
    pick(/Colour clash/);
    expect(await screen.findByText(warning)).toBeInTheDocument();
    pick(/Community mosaic/);
    expect(screen.queryByText(warning)).toBeNull();
  });
});

describe("AdminEventsPage create", () => {
  function fillForm(overrides: Partial<Record<"title" | "endsAt" | "reward" | "template" | "message", string>> = {}) {
    const values = { title: "  Party  ", endsAt: "2026-09-10T12:00", reward: "5000", template: "", message: "", ...overrides };
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: values.title } });
    fireEvent.change(screen.getByLabelText("Event ends"), { target: { value: values.endsAt } });
    fireEvent.change(screen.getByLabelText("Reward pool (droplets)"), { target: { value: values.reward } });
    fireEvent.change(screen.getByLabelText("Template share code (optional)"), { target: { value: values.template } });
    fireEvent.change(screen.getByLabelText("Description (optional)"), { target: { value: values.message } });
  }
  // The form's own button (the first "Start event"; the confirmation portals after it).
  const startButton = () => screen.getAllByRole("button", { name: "Start event", hidden: true })[0];
  const INCOMPLETE = "An event needs a title, at least one tile, an end date and a reward amount.";
  /** Creating an event broadcasts to every player: it waits for this confirmation (audit B-46). */
  async function confirmCreate() {
    const dialog = await screen.findByRole("alertdialog");
    // The click starts the request: an answer that is already there lands
    // inside this act scope, not after the helper returns.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Start event" }));
    });
    return dialog;
  }

  it("keeps Start event disabled until a tile is selected", async () => {
    await renderLoadedPage();
    fillForm();
    expect(startButton()).toBeDisabled();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    expect(startButton()).toBeEnabled();
  });

  it("refuses an incomplete form with a toast and no request", async () => {
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm({ title: "   " });
    fireEvent.click(startButton());
    fillForm({ endsAt: "" });
    fireEvent.click(startButton());
    fillForm({ reward: "" });
    fireEvent.click(startButton());
    fillForm({ reward: "abc" });
    fireEvent.click(startButton());
    expect(toast.error).toHaveBeenCalledTimes(4);
    expect(toast.error).toHaveBeenNthCalledWith(3, INCOMPLETE);
    expect(toast.error).toHaveBeenLastCalledWith("The reward must be a whole number of droplets.");
    expect(mockApi.createGameEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("creates the event with trimmed fields, optional blanks dropped and the tiles", async () => {
    await renderLoadedPage();
    mockApi.createGameEvent.mockResolvedValue({ success: true, id: 9 });
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fireEvent.click(screen.getByTitle("[1023, 1024]"));
    fillForm({ template: "  ABC123XYZ0 ", message: "  Go  " });
    fireEvent.click(screen.getByRole("checkbox", { name: /Lower cooldown/ }));
    fireEvent.click(startButton());
    // B-46: the broadcast waits for the confirmation, which names title, reward, tiles and end.
    expect(mockApi.createGameEvent).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Start the event “Party”?");
    expect(dialog).toHaveTextContent(`Reward pool: ${(5000).toLocaleString()} droplets for 2 tiles.`);
    expect(dialog).toHaveTextContent(new Date("2026-09-10T12:00").toLocaleString());
    await confirmCreate();
    expect(mockApi.createGameEvent).toHaveBeenCalledWith({
      type: "classic",
      title: "Party",
      message: "Go",
      tiles: [
        { x: 1021, y: 1022 },
        { x: 1023, y: 1024 },
      ],
      endsAt: new Date("2026-09-10T12:00").toISOString(),
      templateCode: "ABC123XYZ0",
      rewardDroplets: 5000,
      lowerCooldown: true,
      cooldownMs: 2000,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Event created. The outline is live on the map."),
    );
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Title")).toHaveValue("");
    expect(screen.getByLabelText("Event ends")).toHaveValue("");
    expect(screen.getByLabelText("Reward pool (droplets)")).toHaveValue("");
    expect(screen.getByLabelText("Template share code (optional)")).toHaveValue("");
    expect(screen.getByLabelText("Description (optional)")).toHaveValue("");
    // The emptied form closes behind its button.
    expect(screen.getByRole("button", { name: "New event" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Title")).not.toBeVisible();
    expect(screen.queryByText("Draft kept")).toBeNull();
    expect(screen.getByRole("checkbox", { hidden: true })).not.toBeChecked();
    expect(selectedHint()).toContain("0/100 selected");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("B-46: cancelling the confirmation creates nothing and keeps the draft", async () => {
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(startButton());
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.createGameEvent).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toHaveValue("  Party  ");
  });

  it("sends undefined for a blank message and template code", async () => {
    mockApi.createGameEvent.mockReturnValue(pending());
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(startButton());
    await confirmCreate();
    const payload = mockApi.createGameEvent.mock.calls[0]![0];
    expect(payload.message).toBeUndefined();
    expect(payload.templateCode).toBeUndefined();
    expect(payload.lowerCooldown).toBe(false);
    expect(payload).not.toHaveProperty("cooldownMs");
    expect(screen.queryByLabelText("Cooldown (1 to 30 seconds)")).toBeNull();
  });

  it("sends the chosen recharge with the boost, and refuses one outside 1 to 30 whole seconds", async () => {
    mockApi.createGameEvent.mockReturnValue(pending());
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(screen.getByRole("checkbox"));
    const seconds = screen.getByLabelText("Cooldown (1 to 30 seconds)");
    expect(seconds).toHaveValue("2");
    for (const bad of ["0", "31", "2.5", "", "abc"]) {
      fireEvent.change(seconds, { target: { value: bad } });
      fireEvent.click(startButton());
      expect(toast.error).toHaveBeenLastCalledWith("The cooldown must be 1 to 30 whole seconds.");
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }
    fireEvent.change(seconds, { target: { value: "10" } });
    fireEvent.click(startButton());
    await confirmCreate();
    expect(mockApi.createGameEvent.mock.calls[0]![0]).toMatchObject({ lowerCooldown: true, cooldownMs: 10_000 });
  });

  it.each(["12.9", "12abc"])("T-7 (fixed in Batch 7): refuses the reward %j instead of truncating it", async (reward) => {
    mockApi.createGameEvent.mockReturnValue(pending());
    await renderLoadedPage();
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm({ reward });
    fireEvent.click(startButton());
    expect(toast.error).toHaveBeenCalledWith("The reward must be a whole number of droplets.");
    expect(mockApi.createGameEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows the api error and keeps the draft", async () => {
    await renderLoadedPage();
    mockApi.createGameEvent.mockRejectedValue(new ApiError(400, "bad tiles"));
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(startButton());
    await confirmCreate();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("bad tiles"));
    expect(screen.getByLabelText("Title")).toHaveValue("  Party  ");
    expect(selectedHint()).toContain("1/100 selected");
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(1);
  });

  it("shows the generic error for non-Api failures", async () => {
    await renderLoadedPage();
    mockApi.createGameEvent.mockRejectedValue(new Error("net"));
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(startButton());
    await confirmCreate();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"));
  });

  it("disables Start event and Clear selection while creating", async () => {
    await renderLoadedPage();
    const pending = deferred<{ success: true; id: number }>();
    mockApi.createGameEvent.mockReturnValue(pending.promise);
    fireEvent.click(screen.getByTitle("[1021, 1022]"));
    fillForm();
    fireEvent.click(startButton());
    await confirmCreate();
    expect(startButton()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear selection", hidden: true })).toBeDisabled();
    pending.resolve({ success: true, id: 1 });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });
});

describe("AdminEventsPage events log", () => {
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-slot=event-row]"));
  const visibleTitles = () =>
    rows()
      .filter((row) => !row.hidden)
      .map((row) => row.querySelector("[data-slot=event-title]")?.textContent);
  const search = (text: string) =>
    act(async () => {
      fireEvent.change(screen.getByRole("searchbox", { name: "Search events" }), { target: { value: text } });
    });
  // Ids that no clock time can contain: the search also reads the shown dates,
  // and "12:00 AM" would match an id of 12 in some time zones.
  const LOG = [
    makeEvent({ id: 47, title: "Été à Montréal", message: "Paint the big lake", endsAt: "2026-09-10T00:00:00.000Z" }),
    makeEvent({
      id: 478,
      title: "Harbour clash",
      type: "clash",
      endsAt: "2026-09-03T00:00:00.000Z",
      endedAt: "2026-09-03T00:00:01.000Z",
      templateCode: "ABC478XYZ0",
      config: { teams: [{ colorId: 1, name: "Red Foxes" }, { colorId: 2, name: "Blue Jays" }], prize: 1, participation: 1, minPixels: 1 },
      payouts: { totalPixels: 10, participants: [{ userId: 77, name: "Zoé", pixels: 10, droplets: 5 }] },
    }),
    makeEvent({ id: 5, title: "Overdue", endsAt: "2026-09-03T00:00:00.000Z" }),
  ];

  it("puts the polls above the events log", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const polls = screen.getByText("Template polls");
    const log = screen.getByText("Events log");
    expect(polls.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the rows in a box that scrolls by itself", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const box = screen.getByRole("region", { name: "Events log" });
    expect(box.className).toContain("overflow-y-auto");
    expect(box.className).toContain("overscroll-contain");
    expect(box.className).toMatch(/max-h-\[min\(60dvh/);
    expect(within(box).getAllByRole("listitem").filter((li) => li.dataset.slot === "event-row")).toHaveLength(3);
    // The search field is outside the box, so it stays in view.
    expect(box.contains(screen.getByRole("searchbox"))).toBe(false);
    expect(screen.getByRole("status")).toHaveTextContent("3 of 3");
  });

  it("opens on the polls and the log: the event form waits behind New event", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const button = screen.getByRole("button", { name: "New event" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Event ends")).toBeNull();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("radiogroup", { name: "Event type" })).toBeVisible();
    expect(document.getElementById(button.getAttribute("aria-controls") ?? "")).toHaveFocus();
  });

  it("keeps what was typed when the event form is closed", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const button = screen.getByRole("button", { name: "New event" });
    fireEvent.click(button);
    expect(screen.queryByText("Draft kept")).toBeNull();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Half done" } });
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Title")).not.toBeVisible();
    expect(screen.getByText("Draft kept")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByLabelText("Title")).toHaveValue("Half done");
    expect(screen.queryByText("Draft kept")).toBeNull();
  });

  it("edits a running event in the same form, and asks before it drops changes", async () => {
    mockApi.editGameEvent.mockResolvedValue({ success: true });
    renderPage(LOG);
    await screen.findByText("Overdue");
    await choose("Edit", "Overdue");
    const form = document.getElementById("event-form") as HTMLElement;
    expect(await within(form).findByRole("heading", { name: "Edit “Overdue”" })).toBeInTheDocument();
    expect(form).toHaveFocus();
    expect(within(form).getByLabelText("Title")).toHaveValue("Overdue");
    // The fields of the new-event form, without what a running event cannot change.
    expect(within(form).getByLabelText("Event ends")).toBeInTheDocument();
    expect(within(form).getByLabelText("Reward pool (droplets)")).toBeInTheDocument();
    expect(within(form).queryByRole("radiogroup", { name: "Event type" })).toBeNull();
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Renamed" } });

    // Another row's Edit, New event and Cancel all ask first.
    await choose("Edit", "Été à Montréal");
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("Discard changes to “Overdue”?");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(form).getByLabelText("Title")).toHaveValue("Renamed");

    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    });
    expect(mockApi.editGameEvent).toHaveBeenCalledWith(5, { title: "Renamed" });
    await waitFor(() => expect(form).not.toBeVisible());
    expect(mockApi.getAdminGameEvents).toHaveBeenCalledTimes(2);
  });

  it("leaves the edit form without a question when nothing was changed", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    await choose("Edit", "Overdue");
    const form = document.getElementById("event-form") as HTMLElement;
    fireEvent.click(await within(form).findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(form).not.toBeVisible();
  });

  it("shows an ended event as one line that opens on click, and a running one open", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const toggle = (title: string) => log().getByText(title).closest("button") as HTMLElement;
    expect(toggle("Été à Montréal")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Overdue")).toHaveAttribute("aria-expanded", "true");
    const ended = toggle("Harbour clash");
    expect(ended).toHaveAttribute("aria-expanded", "false");
    expect(ended).toHaveTextContent("Ended");
    expect(ended).toHaveTextContent("#478");
    expect(ended).toHaveTextContent(new Date("2026-09-03T00:00:00.000Z").toLocaleDateString(undefined, { dateStyle: "medium" }));
    expect(within(rowOf("Harbour clash")).queryByText(/Payout:/)).toBeNull();
    fireEvent.click(ended);
    expect(ended).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(ended.getAttribute("aria-controls") ?? "")).toHaveTextContent("Payout: 10 pixel(s) by 1 participant(s)");
    fireEvent.click(ended);
    expect(within(rowOf("Harbour clash")).queryByText(/Payout:/)).toBeNull();
    // A running event closes the same way.
    fireEvent.click(toggle("Overdue"));
    expect(toggle("Overdue")).toHaveAttribute("aria-expanded", "false");
  });

  it("shows where a search found a closed row when that is not on its line", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const snippet = () => rowOf("Harbour clash").querySelector("[data-slot=event-snippet]");
    await search("zoe");
    expect(snippet()).toHaveTextContent("Zoé #77");
    expect(snippet()?.querySelector("mark")).toHaveTextContent("Zoé");
    await search("harbour red foxes");
    expect(snippet()).toHaveTextContent("Red Foxes");
    // Found on the line itself: nothing to add.
    await search("harbour");
    expect(snippet()).toBeNull();
    // An open row shows the text itself.
    await search("zoe");
    openRow("Harbour clash");
    expect(snippet()).toBeNull();
    expect(within(rowOf("Harbour clash")).getByText("Zoé")).toBeInTheDocument();
  });

  it("filters by status with chips that count and combine with the search", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    const chips = within(screen.getByRole("group", { name: "Filter by status" }));
    const chip = (name: string) => chips.getByRole("button", { name: new RegExp(`^${name}`) });
    expect(chips.getAllByRole("button").map((button) => button.textContent)).toEqual(["All3", "Active1", "Settling…1", "Ended1"]);
    expect(chip("All")).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      fireEvent.click(chip("Ended"));
    });
    expect(chip("Ended")).toHaveAttribute("aria-pressed", "true");
    expect(chip("All")).toHaveAttribute("aria-pressed", "false");
    expect(visibleTitles()).toEqual(["Harbour clash"]);
    expect(screen.getByRole("status")).toHaveTextContent("1 of 3");
    // The counts follow the text search; the chosen chip stays.
    await search("47");
    expect(chips.getAllByRole("button").map((button) => button.textContent)).toEqual(["All2", "Active1", "Settling…0", "Ended1"]);
    expect(visibleTitles()).toEqual(["Harbour clash"]);
    await act(async () => {
      fireEvent.click(chip("Settling"));
    });
    expect(visibleTitles()).toEqual([]);
    expect(screen.getByText("No event matches")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(chip("All"));
    });
    expect(visibleTitles()).toEqual(["Été à Montréal", "Harbour clash"]);
    // One line that scrolls sideways.
    expect(screen.getByRole("group", { name: "Filter by status" }).parentElement?.className).toContain("overflow-x-auto");
  });

  it("has no search field while there is nothing to search", async () => {
    await renderLoadedPage();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("finds by title without minding case or accents", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    await search("ETE montreal");
    expect(visibleTitles()).toEqual(["Été à Montréal"]);
    expect(screen.getByRole("status")).toHaveTextContent("1 of 3");
  });

  it("finds by id: #47 is that event alone, 47 is found anywhere", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    await search("#47");
    expect(visibleTitles()).toEqual(["Été à Montréal"]);
    await search("47");
    expect(visibleTitles()).toEqual(["Été à Montréal", "Harbour clash"]);
  });

  it.each([
    ["description", "big lake", ["Été à Montréal"]],
    ["type", "colour clash", ["Harbour clash"]],
    ["status", "settling", ["Overdue"]],
    ["status", "ended", ["Harbour clash"]],
    ["team name", "red foxes", ["Harbour clash"]],
    ["player name", "zoe", ["Harbour clash"]],
    ["player id", "#77", ["Harbour clash"]],
    ["template code", "abc478", ["Harbour clash"]],
    ["the date as shown", new Date("2026-09-10T00:00:00.000Z").toLocaleString(), ["Été à Montréal"]],
  ])("finds by %s", async (_what, text, expected) => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    await search(text);
    expect(visibleTitles()).toEqual(expected);
  });

  it("needs every word to match", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    await search("harbour ended");
    expect(visibleTitles()).toEqual(["Harbour clash"]);
    await search("harbour active");
    expect(visibleTitles()).toEqual([]);
    expect(screen.getByText("No event matches")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("0 of 3");
  });

  it("clears the search with the button or Escape", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await search("overdue");
    expect(visibleTitles()).toEqual(["Overdue"]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    });
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(visibleTitles()).toHaveLength(3);
    await search("overdue");
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    });
    expect(visibleTitles()).toHaveLength(3);
  });

  it("says that search covers only the 1,000 events the server lists", async () => {
    renderPage(Array.from({ length: 1000 }, (_, i) => makeEvent({ id: i + 1, title: `Event ${i + 1}` })));
    await screen.findByText("Event 1");
    expect(screen.getByText("The server lists its newest 1,000 events. Search covers these only.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/1,?000 of 1,?000/);
  });

  it("does not say so for a shorter list", async () => {
    renderPage(LOG);
    await screen.findByText("Overdue");
    expect(screen.queryByText(/Search covers these only/)).toBeNull();
  });
});
