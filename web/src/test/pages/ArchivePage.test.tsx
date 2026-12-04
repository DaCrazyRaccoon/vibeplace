import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate as t } from "@/i18n";
import type { ArchiveSnapshot } from "@/api/types";
import ArchivePage from "@/pages/ArchivePage";
import { api } from "@/api";
import { pending, renderAt, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

// The map pulls maplibre-gl (WebGL): the page test shows which snapshot it was given.
vi.mock("@/map/ArchiveMapView", () => ({
  default: ({ snapshotId }: { snapshotId: string }) => <div data-testid="archive-map">{snapshotId}</div>,
}));

const mockApi = api as unknown as MockApi;

const SNAPSHOTS: ArchiveSnapshot[] = [
  { id: "20261201-0001", takenAt: "2026-12-01T00:01:00.000Z", tiles: 10 },
  { id: "20261202-0001", takenAt: "2026-12-02T00:01:00.000Z", tiles: 11 },
  { id: "20261203-0001", takenAt: "2026-12-03T00:01:00.000Z", tiles: 12 },
];

const slider = () => screen.getByRole("slider", { name: t("archive.slider") });

describe("ArchivePage", () => {
  beforeEach(() => {
    mockApi.getArchiveSnapshots.mockResolvedValue({ snapshots: SNAPSHOTS });
  });

  it("shows a loading state and no map until the list arrives", async () => {
    mockApi.getArchiveSnapshots.mockReturnValue(pending());
    renderAt(<ArchivePage />, "/archive");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByTestId("archive-map")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("archive.live") })).toHaveAttribute("href", "/");
    await act(async () => {});
  });

  it("opens the newest snapshot by default", async () => {
    renderAt(<ArchivePage />, "/archive");
    expect(await screen.findByTestId("archive-map")).toHaveTextContent("20261203-0001");
    expect(screen.getByRole("heading", { name: t("archive.title") })).toBeInTheDocument();
    expect(slider()).toHaveValue("2");
    expect(slider()).toHaveAttribute("max", "2");
  });

  it("opens the snapshot named by ?date, and the newest one for an unknown date", async () => {
    const first = renderAt(<ArchivePage />, "/archive?date=20261201-0001");
    expect(await screen.findByTestId("archive-map")).toHaveTextContent("20261201-0001");
    expect(slider()).toHaveValue("0");
    first.unmount();
    renderAt(<ArchivePage />, "/archive?date=19990101-0000");
    expect(await screen.findByTestId("archive-map")).toHaveTextContent("20261203-0001");
  });

  it("moves the map and writes ?date once the slider rests, keeping the position", async () => {
    renderAt(<ArchivePage />, "/archive?lat=45.5&lng=-73.5&zoom=9");
    await screen.findByTestId("archive-map");
    fireEvent.change(slider(), { target: { value: "1" } });
    // The label follows at once; the map waits for the slider to rest.
    expect(slider()).toHaveValue("1");
    expect(screen.getByTestId("archive-map")).toHaveTextContent("20261203-0001");
    await waitFor(() => expect(screen.getByTestId("archive-map")).toHaveTextContent("20261202-0001"));
    expect(screen.getByTestId("location")).toHaveTextContent("/archive?lat=45.5&lng=-73.5&zoom=9&date=20261202-0001");
  });

  it("links back to the live map at the same place, without the date", async () => {
    renderAt(<ArchivePage />, "/archive?date=20261202-0001&lat=45.5&lng=-73.5&zoom=9");
    await screen.findByTestId("archive-map");
    expect(screen.getByRole("link", { name: t("archive.live") })).toHaveAttribute("href", "/?lat=45.5&lng=-73.5&zoom=9");
  });

  it("has no slider when there is one snapshot", async () => {
    mockApi.getArchiveSnapshots.mockResolvedValue({ snapshots: [SNAPSHOTS[0]] });
    renderAt(<ArchivePage />, "/archive");
    expect(await screen.findByTestId("archive-map")).toHaveTextContent("20261201-0001");
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("says so when there is no snapshot yet", async () => {
    mockApi.getArchiveSnapshots.mockResolvedValue({ snapshots: [] });
    renderAt(<ArchivePage />, "/archive");
    expect(await screen.findByText(t("archive.empty.title"))).toBeInTheDocument();
    expect(screen.getByText(t("archive.empty.body"))).toBeInTheDocument();
    expect(screen.queryByTestId("archive-map")).not.toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("shows an error with a retry that loads the list again", async () => {
    mockApi.getArchiveSnapshots.mockClear();
    mockApi.getArchiveSnapshots.mockRejectedValueOnce(new Error("down"));
    renderAt(<ArchivePage />, "/archive");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: t("common.retry") }));
    expect(await screen.findByTestId("archive-map")).toHaveTextContent("20261203-0001");
    expect(mockApi.getArchiveSnapshots).toHaveBeenCalledTimes(2);
  });
});
