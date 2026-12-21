/**
 * The activity heatmap on the page: the top bar button, the panel
 * (components/map/HeatmapPanel) and the layer's fetching behind it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { ActivityHeatmap, HeatmapWindow } from "@/api/types";
import { HeatmapPanel } from "@/components/map/HeatmapPanel";
import { HeatmapToggle } from "@/components/map/HeatmapToggle";
import { useMapUi } from "@/components/map/map-ui-store";
import { HeatmapLayer } from "@/map/HeatmapLayer";
import { HEATMAP_RANGE_STORAGE_KEY, useHeatmap } from "@/map/heatmap";
import { useTemplates } from "@/templates/store";
import { useAuthStore } from "@/stores/auth";
import type { MeProfile } from "@/api/types";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installLocalStorage } from "./helpers/dom";
import { resetMapContext } from "./helpers/map-mock";
import { resetStores } from "./helpers/stores";
import { mobileState } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("@/map/MapProvider", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());

const TOTALS: Record<HeatmapWindow, number> = { "1h": 42, "24h": 1234, "7d": 98765 };

const answer = (window: HeatmapWindow, cells: [number, number, number][] = [[10, 10, 30]]): ActivityHeatmap => ({
  window,
  generatedAt: "2026-03-10T12:30:00.000Z",
  cellSize: 100,
  max: cells[0]?.[2] ?? 0,
  total: cells.length === 0 ? 0 : TOTALS[window],
  cells,
});

function renderHeatmap() {
  return render(
    <MemoryRouter>
      <HeatmapLayer />
      <HeatmapToggle />
      <HeatmapPanel />
    </MemoryRouter>,
  );
}

const railButton = () => screen.getByRole("button", { name: "Activity heatmap" });
const panel = () => screen.getByRole("dialog", { name: "Activity heatmap" });
const rangeButton = (name: string) => within(panel()).getByRole("button", { name });
/** Switch on and wait for the first answer on screen. */
async function switchOn() {
  fireEvent.click(railButton());
  await screen.findByText("1,234");
}

beforeEach(() => {
  installLocalStorage();
  window.localStorage.clear();
  resetStores();
  useHeatmap.setState({ range: "24h" });
  useTemplates.setState({ placing: null });
  resetMapContext();
  resetApiMock();
  mobileState.value = false;
  apiMock.getActivityHeatmap.mockImplementation(async (window) => answer(window));
});

describe("heatmap tool button", () => {
  it("is off on a visit and shows no panel", () => {
    renderHeatmap();
    expect(railButton()).toHaveAttribute("aria-pressed", "false");
    expect(railButton()).toHaveAttribute("title", "Activity heatmap");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiMock.getActivityHeatmap).not.toHaveBeenCalled();
  });

  it("switches the layer and the panel on and off", async () => {
    renderHeatmap();
    fireEvent.click(railButton());
    expect(railButton()).toHaveAttribute("aria-pressed", "true");
    expect(panel()).toHaveAttribute("data-map-panel");
    await waitFor(() => expect(within(panel()).getByText("1,234")).toBeInTheDocument());
    fireEvent.click(railButton());
    expect(railButton()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the panel's close button switches the layer off", async () => {
    renderHeatmap();
    await switchOn();
    fireEvent.click(within(panel()).getByRole("button", { name: "Close" }));
    expect(useHeatmap.getState().on).toBe(false);
    expect(railButton()).toHaveAttribute("aria-pressed", "false");
  });
});

describe("heatmap panel", () => {
  it("shows the three windows, the legend and the total of the chosen window", async () => {
    renderHeatmap();
    fireEvent.click(railButton());
    const group = within(panel()).getByRole("group", { name: "Time" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["1 hour", "24 hours", "7 days"]);
    expect(rangeButton("24 hours")).toHaveAttribute("aria-pressed", "true");
    expect(rangeButton("7 days")).toHaveAttribute("aria-pressed", "false");
    expect(within(panel()).getByText("Less")).toBeInTheDocument();
    expect(within(panel()).getByText("More")).toBeInTheDocument();
    expect(within(panel()).getByText("Pixels painted")).toBeInTheDocument();
    await waitFor(() => expect(within(panel()).getByText("1,234")).toBeInTheDocument());
    expect(apiMock.getActivityHeatmap.mock.calls).toEqual([["24h"]]);
  });

  it("a window change asks again, hides the old total until the answer and remembers the choice", async () => {
    renderHeatmap();
    fireEvent.click(railButton());
    await waitFor(() => expect(within(panel()).getByText("1,234")).toBeInTheDocument());

    const week = deferred<ActivityHeatmap>();
    apiMock.getActivityHeatmap.mockReturnValueOnce(week.promise);
    fireEvent.click(rangeButton("7 days"));
    expect(rangeButton("7 days")).toHaveAttribute("aria-pressed", "true");
    expect(apiMock.getActivityHeatmap.mock.calls.at(-1)).toEqual(["7d"]);
    expect(within(panel()).queryByText("1,234")).toBeNull();
    expect(within(panel()).getByText("Less")).toBeInTheDocument();
    expect(window.localStorage.getItem(HEATMAP_RANGE_STORAGE_KEY)).toBe("7d");

    await act(async () => week.resolve(answer("7d")));
    expect(within(panel()).getByText("98,765")).toBeInTheDocument();
  });

  it("says so when nobody painted in the window", async () => {
    apiMock.getActivityHeatmap.mockImplementation(async (window) => answer(window, []));
    renderHeatmap();
    fireEvent.click(railButton());
    await waitFor(() => expect(within(panel()).getByText("No painting in this time")).toBeInTheDocument());
    expect(within(panel()).queryByText("Less")).toBeNull();
    expect(within(panel()).queryByText("Pixels painted")).toBeNull();
  });

  it("shows the error with Retry, and Retry loads", async () => {
    apiMock.getActivityHeatmap.mockRejectedValueOnce(new Error("down"));
    renderHeatmap();
    fireEvent.click(railButton());
    await waitFor(() => expect(within(panel()).getByText("Couldn't load the heatmap.")).toBeInTheDocument());
    // The window can still be changed from the error state.
    expect(rangeButton("1 hour")).toBeEnabled();
    fireEvent.click(within(panel()).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(panel()).getByText("1,234")).toBeInTheDocument());
    expect(within(panel()).queryByText("Couldn't load the heatmap.")).toBeNull();
    expect(apiMock.getActivityHeatmap).toHaveBeenCalledTimes(2);
  });

  it("opens on the window of the last visit", async () => {
    useHeatmap.setState({ range: "1h" });
    renderHeatmap();
    fireEvent.click(railButton());
    expect(rangeButton("1 hour")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(within(panel()).getByText("42")).toBeInTheDocument());
  });
});

describe("heatmap panel placement", () => {
  it("on a phone it sits above the paint bar, left of the tool rail", async () => {
    mobileState.value = true;
    renderHeatmap();
    await switchOn();
    expect(panel()).toHaveClass("bottom-40", "left-2", "right-14");
  });

  it("on a phone it makes room for the measure panel, which uses the same spot", async () => {
    mobileState.value = true;
    renderHeatmap();
    await switchOn();
    act(() => useMapUi.getState().setMeasureActive(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useHeatmap.getState().on).toBe(true);
    act(() => useMapUi.getState().setMeasureActive(false));
    expect(panel()).toBeInTheDocument();
  });

  it("on a wide screen it stays beside the measure panel", async () => {
    renderHeatmap();
    await switchOn();
    act(() => useMapUi.getState().setMeasureActive(true));
    expect(panel()).toBeInTheDocument();
  });

  it("hides while a template is placed", async () => {
    renderHeatmap();
    await switchOn();
    act(() => useTemplates.setState({ placing: {} as never }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("staff grief heat", () => {
  it("offers Grief to staff only, and asks the staff route for it", async () => {
    apiMock.getGriefHeatmap.mockResolvedValue({ window: "grief", generatedAt: "2026-12-21T12:00:00Z", cellSize: 1000, max: 4, total: 9, cells: [[400, 400, 4]] });
    useAuthStore.setState({ user: { id: 1, role: "moderator" } as MeProfile, status: "authenticated" });
    renderHeatmap();
    await switchOn();
    fireEvent.click(rangeButton("Grief"));
    await screen.findByText("Reports and rollbacks this week");
    await waitFor(() => expect(within(panel()).getByText("9")).toBeInTheDocument());
    expect(apiMock.getGriefHeatmap).toHaveBeenCalled();
  });

  it("players see the three time windows only", async () => {
    useAuthStore.setState({ user: { id: 2, role: "user" } as MeProfile, status: "authenticated" });
    renderHeatmap();
    await switchOn();
    expect(within(panel()).queryByRole("button", { name: "Grief" })).toBeNull();
  });
});
