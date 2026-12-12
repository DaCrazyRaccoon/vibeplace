import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/api";
import { AreaRollback } from "@/components/map/AreaRollback";
import { MeasureTool } from "@/components/map/MeasureTool";
import { useMapUi } from "@/components/map/map-ui-store";
import { globalPixelToLngLat } from "@/game/coords";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { makeAreaPainter, makeUserWithRole } from "./helpers/fixtures";
import { createFakeMap, mapContext, resetMapContext } from "./helpers/map-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const BOX: [number, number, number, number] = [10, 20, 30, 40];
const PAINTERS = [makeAreaPainter({ userId: 7, name: "griefer", count: 5 })];
const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function renderTool(onDone = vi.fn()) {
  render(<AreaRollback season="s0" boxes={[BOX]} painters={PAINTERS} onDone={onDone} />);
  fireEvent.click(screen.getByRole("button", { name: "Roll back a time window" }));
  return onDone;
}

const preview = (painted: number, extra: { kept?: number; max?: number } = {}) => ({
  painted,
  painters: 1,
  kept: extra.kept ?? 0,
  max: extra.max ?? 250_000,
});

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  vi.useRealTimers();
  // The staff outline of the measure tool (AreaOutline) asks for pixel positions.
  apiMock.getAreaPixels.mockResolvedValue({ painters: [], count: 0, truncated: false });
});

describe("AreaRollback", () => {
  it("stays closed until asked and calls nothing", () => {
    render(<AreaRollback season="s0" boxes={[BOX]} painters={PAINTERS} onDone={vi.fn()} />);
    expect(screen.queryByLabelText("Player")).toBeNull();
    expect(apiMock.previewAreaRollback).not.toHaveBeenCalled();
  });

  it("counts first, says what cannot come back, and removes only after the confirm", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    apiMock.previewAreaRollback.mockResolvedValue(preview(1234, { kept: 2 }));
    apiMock.rollbackArea.mockResolvedValue({ removed: 1234, batchId: "b1", kept: 2 });
    const onDone = renderTool();

    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(await screen.findByText("1,234 pixels painted in this window")).toBeInTheDocument();
    expect(screen.getByText("2 owner pixels stay.")).toBeInTheDocument();
    expect(screen.getByText("These spots become empty.")).toBeInTheDocument();
    const from = "2026-12-06T11:00:00.000Z";
    const to = "2026-12-06T12:00:00.000Z";
    expect(apiMock.previewAreaRollback).toHaveBeenCalledWith("s0", ...BOX, from, to, undefined);
    expect(apiMock.rollbackArea).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove 1,234 pixels" }));
    expect(apiMock.rollbackArea).not.toHaveBeenCalled();
    // The confirm says what cannot come back.
    expect(await screen.findByText(/are not stored and do not come back/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    // The same window the preview counted, not a new "now".
    expect(apiMock.rollbackArea).toHaveBeenCalledWith("s0", ...BOX, from, to, undefined);
    expect(toastMock.success).toHaveBeenCalledWith("1,234 pixels moved to the recycle bin.");
  });

  it("uses the singular and goes back to all players after a rollback", async () => {
    apiMock.previewAreaRollback.mockResolvedValue(preview(1, { kept: 1 }));
    apiMock.rollbackArea.mockResolvedValue({ removed: 1, batchId: "b1", kept: 1 });
    renderTool();
    fireEvent.change(screen.getByLabelText("Player"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(await screen.findByText("1 owner pixel stays.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove 1 pixel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("1 pixel moved to the recycle bin."));
    expect(screen.getByLabelText("Player")).toHaveValue("");
  });

  it("hides the count when an input changes, and sends the chosen player", async () => {
    apiMock.previewAreaRollback.mockResolvedValue(preview(1));
    renderTool();
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(await screen.findByText("1 pixel painted in this window")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Player"), { target: { value: "7" } });
    expect(screen.queryByText("1 pixel painted in this window")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove pixels" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    await waitFor(() => expect(apiMock.previewAreaRollback).toHaveBeenCalledTimes(2));
    expect(apiMock.previewAreaRollback.mock.calls[1]![7]).toBe(7);
  });

  it("offers no removal for zero pixels or above the limit", async () => {
    apiMock.previewAreaRollback.mockResolvedValueOnce(preview(0));
    renderTool();
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(await screen.findByText("0 pixels painted in this window")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove pixels" })).toBeDisabled();

    apiMock.previewAreaRollback.mockResolvedValueOnce(preview(300_000));
    fireEvent.click(screen.getByRole("button", { name: "Count again" }));
    expect(await screen.findByText(/More than the limit of 250,000/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove pixels" })).toBeDisabled();
  });

  it("checks custom times before it asks the server", async () => {
    apiMock.previewAreaRollback.mockResolvedValue(preview(3));
    renderTool();
    fireEvent.change(screen.getByLabelText("Time window"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-05T10:00" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-05T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The end must be after the start.");
    expect(apiMock.previewAreaRollback).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-05T11:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    await screen.findByText("3 pixels painted in this window");
    const [, , , , , from, to] = apiMock.previewAreaRollback.mock.calls[0]!;
    expect([from, to]).toEqual([new Date("2026-12-05T10:00").toISOString(), new Date("2026-12-05T11:00").toISOString()]);
  });

  it("shows the server's reason for a refusal and a short text for other failures", async () => {
    apiMock.previewAreaRollback.mockRejectedValueOnce(new ApiError(400, "Area too large (max 1000000 pixels)"));
    renderTool();
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Area too large (max 1000000 pixels)");

    apiMock.previewAreaRollback.mockRejectedValueOnce(new ApiError(403, "Forbidden"));
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Only the owner can roll back these pixels."));

    apiMock.previewAreaRollback.mockResolvedValueOnce(preview(1));
    apiMock.rollbackArea.mockRejectedValueOnce(new Error("network"));
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove 1 pixel" }));
    expect(await screen.findByText("Remove 1 pixel?")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Rollback failed. Retry.");
  });
});

describe("MeasureTool area rollback", () => {
  const A = { globalX: 1000, globalY: 2000 };
  const B = { globalX: 1010, globalY: 2010 };

  function measureAs(role: "moderator" | "admin") {
    const map = createFakeMap();
    resetMapContext(map);
    signIn(makeUserWithRole(role));
    apiMock.getAreaPainters.mockResolvedValue({ painters: PAINTERS });
    useMapUi.setState({ measureActive: true, measureA: null, measureB: null });
    render(<MeasureTool />);
    for (const point of [A, B]) {
      act(() => map.emit("click", { lngLat: globalPixelToLngLat(point.globalX + 0.5, point.globalY + 0.5) }));
    }
  }

  it("is not offered to a moderator", async () => {
    measureAs("moderator");
    expect(await screen.findByText("griefer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Roll back a time window" })).toBeNull();
  });

  it("is offered to an admin, and a rollback redraws the tiles and reloads the painters", async () => {
    measureAs("admin");
    apiMock.previewAreaRollback.mockResolvedValue(preview(5));
    apiMock.rollbackArea.mockResolvedValue({ removed: 5, batchId: "b", kept: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Roll back a time window" }));
    fireEvent.click(screen.getByRole("button", { name: "Count the pixels" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove 5 pixels" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(mapContext.refreshPixelTiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apiMock.getAreaPainters).toHaveBeenCalledTimes(2));
    expect(apiMock.rollbackArea.mock.calls[0]!.slice(0, 5)).toEqual(["s0", 1000, 2000, 1010, 2010]);
  });
});
