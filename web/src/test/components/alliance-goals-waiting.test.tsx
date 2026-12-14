import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeProfile } from "@/api/types";
import { GOALS_AFTER_PAINT_MS, GOALS_POLL_MS, useMyGoalsWaiting } from "@/components/map/alliance-goals-waiting";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";

const getAllianceProgress = vi.hoisted(() => vi.fn());
vi.mock("@/api", () => ({ api: { getAllianceProgress } }));
vi.mock("@/components/map/AlliancePerks", () => ({ claimableCount: (progress: { waiting: number }) => progress.waiting }));

const signIn = (pixelsPainted: number) =>
  useAuthStore.setState({ user: { id: 1, allianceId: 7, pixelsPainted } as MeProfile, status: "authenticated" });

describe("useMyGoalsWaiting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAllianceProgress.mockReset();
    useMapUi.setState({ allianceOpen: false });
    signIn(100);
  });
  afterEach(async () => {
    await act(async () => {});
    vi.useRealTimers();
    useAuthStore.setState({ user: null, status: "unauthenticated" });
  });

  it("reads again a few seconds after I paint, without a reload", async () => {
    getAllianceProgress.mockResolvedValue({ waiting: 0 });
    const { result, unmount } = renderHook(() => useMyGoalsWaiting());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current).toBe(0);
    expect(getAllianceProgress).toHaveBeenCalledTimes(1);

    getAllianceProgress.mockResolvedValue({ waiting: 2 });
    await act(async () => signIn(140));
    // Two paints in one stroke are one read.
    await act(() => vi.advanceTimersByTimeAsync(GOALS_AFTER_PAINT_MS - 1000));
    await act(async () => signIn(180));
    await act(() => vi.advanceTimersByTimeAsync(GOALS_AFTER_PAINT_MS - 1000));
    expect(getAllianceProgress).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(getAllianceProgress).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(2);
    unmount();
  });

  it("reads every minute for what other members reach, and not for a profile refresh without a paint", async () => {
    getAllianceProgress.mockResolvedValue({ waiting: 0 });
    const { result, unmount } = renderHook(() => useMyGoalsWaiting());
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => signIn(100));
    await act(() => vi.advanceTimersByTimeAsync(GOALS_AFTER_PAINT_MS));
    expect(getAllianceProgress).toHaveBeenCalledTimes(1);
    getAllianceProgress.mockResolvedValue({ waiting: 1 });
    await act(() => vi.advanceTimersByTimeAsync(GOALS_POLL_MS));
    expect(result.current).toBe(1);
    unmount();
  });
});
