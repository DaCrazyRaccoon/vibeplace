/** `/events` and `/events/:id`: the past events list and one past event. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { ApiError, type PastGameEvent, type PastGameEventDetail } from "@/api/types";
import EventsPage from "@/pages/EventsPage";
import EventDetailPage from "@/pages/EventDetailPage";
import { api } from "@/api";
import { pending, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;

const row = (rank: number, userId: number, name: string, pixels: number) => ({ rank, userId, name, pixels, percent: Math.round(pixels / 10), droplets: pixels * 2 });

const MOSAIC: PastGameEvent = {
  id: 7,
  title: "Winter mosaic",
  type: "mosaic",
  startsAt: "2026-12-01T10:00:00.000Z",
  endedAt: "2026-12-05T10:00:00.000Z",
  rewardDroplets: 50_000,
  noRewards: false,
  totalPixels: 1000,
  participants: 12,
  winners: [row(1, 1, "Ann", 500), row(2, 2, "Bo", 300), row(3, 3, "Cy", 200)],
  result: { kind: "mosaic", percent: 96.4, correct: 964, total: 1000 },
  hasImage: true,
  imageUrl: "/event/history/7/image.png?v=abc",
  imageWidth: 640,
  imageHeight: 480,
  hasTimelapse: true,
  timelapseUrl: "/files/events/7/timelapse.mp4?v=1",
};

const HUNT: PastGameEvent = {
  ...MOSAIC,
  id: 6,
  title: "Hunt",
  type: "treasure",
  winners: [],
  participants: 0,
  totalPixels: 0,
  result: { kind: "treasure", found: 1, spots: 3 },
  hasImage: false,
  imageUrl: null,
  imageWidth: null,
  imageHeight: null,
  hasTimelapse: false,
  timelapseUrl: null,
};

const DETAIL: PastGameEventDetail = {
  ...MOSAIC,
  message: "Build the fox together.",
  location: { lat: 52.5, lng: 13.4, zoom: 12 },
  leaderboard: Array.from({ length: 12 }, (_, index) => row(index + 1, index + 1, `Player ${index + 1}`, 500 - index * 10)),
  me: row(40, 99, "Me", 3),
};

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

beforeEach(() => {
  resetMockApi(mockApi);
});

describe("EventsPage", () => {
  it("holds the layout with skeleton cards while the list loads", () => {
    mockApi.getEventHistory.mockReturnValue(pending());
    const { container } = renderAt(<EventsPage />, "/events");
    expect(screen.getByRole("heading", { level: 1, name: "Past events" })).toBeInTheDocument();
    expect(container.querySelectorAll("[data-slot=skeleton]").length).toBe(18);
  });

  it("lists each event as one link with its picture, result and first three players", async () => {
    mockApi.getEventHistory.mockResolvedValue({ events: [MOSAIC, HUNT], nextBefore: null });
    renderAt(<EventsPage />, "/events");
    const card = await screen.findByRole("link", { name: /Winter mosaic/ });
    expect(card).toHaveAttribute("href", "/events/7");
    expect(within(card).getByRole("img", { name: "Final picture of Winter mosaic" })).toHaveAttribute("src", MOSAIC.imageUrl);
    expect(card).toHaveTextContent(`Community mosaic. Ended ${day(MOSAIC.endedAt)}.`);
    expect(card).toHaveTextContent("Timelapse");
    expect(card).toHaveTextContent("Template 96.4% complete");
    expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["1Ann500 px", "2Bo300 px", "3Cy200 px"]);
    // A card is the only control: no button inside or beside it.
    expect(screen.queryByRole("button")).toBeNull();

    const hunt = screen.getByRole("link", { name: /Hunt/ });
    expect(hunt).toHaveTextContent("No picture");
    expect(hunt).toHaveTextContent("1 of 3 treasures found");
    expect(hunt).toHaveTextContent("Nobody took part");
  });

  it("loads the next page under the first", async () => {
    mockApi.getEventHistory.mockResolvedValueOnce({ events: [MOSAIC], nextBefore: MOSAIC.endedAt }).mockResolvedValueOnce({ events: [HUNT], nextBefore: null });
    renderAt(<EventsPage />, "/events");
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    expect(await screen.findByRole("link", { name: /Hunt/ })).toBeInTheDocument();
    expect(mockApi.getEventHistory).toHaveBeenLastCalledWith(MOSAIC.endedAt);
    expect(screen.getByRole("link", { name: /Winter mosaic/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("says when no event has ended", async () => {
    mockApi.getEventHistory.mockResolvedValue({ events: [], nextBefore: null });
    renderAt(<EventsPage />, "/events");
    expect(await screen.findByText("No event has ended yet.")).toBeInTheDocument();
  });

  it("offers a retry when the list fails", async () => {
    mockApi.getEventHistory.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ events: [HUNT], nextBefore: null });
    renderAt(<EventsPage />, "/events");
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("link", { name: /Hunt/ })).toBeInTheDocument();
  });
});

describe("EventDetailPage", () => {
  const show = (path = "/events/7") =>
    renderAt(
      <Routes>
        <Route path="/events/:id" element={<EventDetailPage />} />
      </Routes>,
      path,
    );

  it("shows the picture, the map link, the video with its download, the result and the leaderboard", async () => {
    mockApi.getEventHistoryDetail.mockResolvedValue(DETAIL);
    const { container } = show();
    expect(await screen.findByRole("heading", { level: 1, name: "Winter mosaic" })).toBeInTheDocument();
    expect(mockApi.getEventHistoryDetail).toHaveBeenCalledWith(7);
    expect(screen.getByRole("link", { name: "Past events" })).toHaveAttribute("href", "/events");
    expect(screen.getByText("Build the fox together.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Final picture of Winter mosaic" })).toHaveAttribute("src", MOSAIC.imageUrl);
    expect(screen.getByRole("link", { name: "Open on map" })).toHaveAttribute("href", "/?lat=52.5&lng=13.4&zoom=12");

    const video = container.querySelector("video")!;
    expect(video).toHaveAttribute("src", MOSAIC.timelapseUrl);
    expect(video).toHaveAttribute("preload", "metadata");
    expect(video.controls).toBe(true);
    expect(screen.getByRole("link", { name: "Download video" })).toHaveAttribute("href", "/files/events/7/timelapse.mp4?v=1&download=1");

    expect(screen.getByText("Template 96.4% complete")).toBeInTheDocument();
    expect(screen.getByText("Players").nextElementSibling).toHaveTextContent("12");
    expect(screen.getByText("Reward pool").nextElementSibling).toHaveTextContent((50_000).toLocaleString());

    const table = screen.getByRole("table");
    // Ten rows of the list, the own row pinned under them, and the header.
    expect(within(table).getAllByRole("row")).toHaveLength(12);
    expect(within(table).getByRole("link", { name: "Player 1" })).toHaveAttribute("href", "/u/1");
    const own = within(table).getByRole("rowgroup", { name: "Your rank" });
    expect(within(own).getByRole("row")).toHaveTextContent(/^40Me3/);
    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(within(table).getAllByRole("row")).toHaveLength(14);
  });

  it("shows King of the hill results by points, with the pixels beside them", async () => {
    const hill = (rank: number, userId: number, name: string, pixels: number, points: number, percent: number) => ({ ...row(rank, userId, name, pixels), points, percent });
    mockApi.getEventHistoryDetail.mockResolvedValue({
      ...DETAIL,
      type: "hill",
      result: { kind: "hill", leader: "Ann", top: [] },
      leaderboard: [hill(1, 1, "Ann", 100, 63_655_946_844, 77.1), hill(2, 2, "Bo", 900, 18_900_000_000, 22.9)],
      me: null,
    });
    show();
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["#", "Player", "Pixels", "Points", "Share", "Droplets"]);
    const [, ann, bo] = within(table).getAllByRole("row");
    expect(ann).toHaveTextContent(/^1Ann10063\.7B.*77\.1%/);
    expect(bo).toHaveTextContent(/^2Bo90018\.9B.*22\.9%/);
  });

  it("leaves out what the event does not have", async () => {
    mockApi.getEventHistoryDetail.mockResolvedValue({ ...HUNT, message: null, location: null, leaderboard: [], me: null, noRewards: true });
    const { container } = show("/events/6");
    expect(await screen.findByRole("heading", { level: 1, name: "Hunt" })).toBeInTheDocument();
    expect(container.querySelector("video")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open on map" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Download video" })).toBeNull();
    expect(screen.getByText("Ended without the final rewards.")).toBeInTheDocument();
    expect(screen.queryByText("Reward pool")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Nobody took part")).toBeInTheDocument();
  });

  it("names the teams of a colour clash with the winner", async () => {
    mockApi.getEventHistoryDetail.mockResolvedValue({
      ...DETAIL,
      type: "clash",
      result: { kind: "clash", teams: [{ name: "Red", colorId: 7, score: 3100, members: 2, winner: true }, { name: "Blue", colorId: 19, score: 1000, members: 1, winner: false }] },
    });
    show();
    expect(await screen.findByText("Red (winner)")).toBeInTheDocument();
    // The team list marks the winner; the page does not say it a second time.
    expect(screen.queryByText("Winner: Red")).toBeNull();
    expect(screen.getByText(`${(3100).toLocaleString()} px, team of 2`)).toBeInTheDocument();
  });

  it("says when the event does not exist, without asking for a bad id", async () => {
    mockApi.getEventHistoryDetail.mockRejectedValue(new ApiError(404, "Event not found", { error: "Event not found" }));
    show();
    expect(await screen.findByText("This event does not exist.")).toBeInTheDocument();
    mockApi.getEventHistoryDetail.mockClear();
    show("/events/abc");
    expect(screen.getAllByText("This event does not exist.")).toHaveLength(2);
    expect(mockApi.getEventHistoryDetail).not.toHaveBeenCalled();
  });

  it("offers a retry when the server fails", async () => {
    mockApi.getEventHistoryDetail.mockRejectedValueOnce(new Error("down")).mockResolvedValue(DETAIL);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Winter mosaic" })).toBeInTheDocument();
  });
});
