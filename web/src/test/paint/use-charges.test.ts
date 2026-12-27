/**
 * src/components/paint/use-charges.ts — the shared recharge clock, the HUD
 * hook and the countdown formatter. Fake timers throughout: the clock
 * anchors on Date.now() when /me lands.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});

import { api } from "@/api";
import { formatCountdown, formatWait, getAvailableCharges, spendCharges, useCharges } from "@/components/paint/use-charges";
import { useAuthStore } from "@/stores/auth";
import type { Charges } from "@/api/types";
import { makeUser, resetPaintStores } from "./helpers";

function signIn(charges: Partial<Charges> = {}) {
  useAuthStore.setState({
    user: makeUser({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null, ...charges } }),
    status: "authenticated",
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-04T12:00:00Z"));
  resetPaintStores();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getAvailableCharges", () => {
  it("is null while signed out", () => {
    expect(getAvailableCharges()).toBeNull();
  });

  it("floors the server count at the moment /me landed", () => {
    signIn({ count: 3.9 });
    expect(getAvailableCharges()).toBe(3);
  });

  it("grows by one charge per cooldownMs", () => {
    signIn({ count: 1, cooldownMs: 10_000 });
    vi.advanceTimersByTime(9_999);
    expect(getAvailableCharges()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(getAvailableCharges()).toBe(2);
    vi.advanceTimersByTime(15_000);
    expect(getAvailableCharges()).toBe(3);
  });

  it("never exceeds max", () => {
    signIn({ count: 9, max: 10, cooldownMs: 1_000 });
    vi.advanceTimersByTime(100_000);
    expect(getAvailableCharges()).toBe(10);
  });

  it("clamps a negative server count to 0", () => {
    signIn({ count: -0.5 });
    expect(getAvailableCharges()).toBe(0);
  });

  it("re-anchors the clock whenever a NEW charges object lands, even with equal values", () => {
    signIn({ count: 2, cooldownMs: 10_000 });
    vi.advanceTimersByTime(15_000);
    expect(getAvailableCharges()).toBe(3);
    signIn({ count: 2, cooldownMs: 10_000 }); // fresh /me: count 2 again, anchored now
    expect(getAvailableCharges()).toBe(2);
    vi.advanceTimersByTime(5_000);
    expect(getAvailableCharges()).toBe(2);
  });

  it("keeps the clock when the profile changes but the charges object identity does not (patchUser)", () => {
    signIn({ count: 2, cooldownMs: 10_000 });
    vi.advanceTimersByTime(10_000);
    expect(getAvailableCharges()).toBe(3);
    useAuthStore.getState().patchUser({ droplets: 99 });
    expect(getAvailableCharges()).toBe(3);
    vi.advanceTimersByTime(10_000);
    expect(getAvailableCharges()).toBe(4);
  });

  it("returns null again after sign-out and anchors fresh on the next sign-in", () => {
    signIn({ count: 1, cooldownMs: 10_000 });
    vi.advanceTimersByTime(50_000);
    useAuthStore.setState({ user: null, status: "unauthenticated" });
    expect(getAvailableCharges()).toBeNull();
    signIn({ count: 1, cooldownMs: 10_000 });
    expect(getAvailableCharges()).toBe(1);
  });
});

describe("spendCharges (B-62)", () => {
  it("lowers the live value at once and keeps recharging from now", () => {
    signIn({ count: 4.5, max: 10, cooldownMs: 30_000 });
    vi.advanceTimersByTime(15_000); // 5.0
    spendCharges(3);
    expect(getAvailableCharges()).toBe(2);
    vi.advanceTimersByTime(30_000);
    expect(getAvailableCharges()).toBe(3);
  });

  it("starts from a full bar: the recharge restarts below max", () => {
    signIn({ count: 10, max: 10 });
    spendCharges(2);
    expect(getAvailableCharges()).toBe(8);
  });

  it("clamps at zero and ignores zero or negative amounts", () => {
    signIn({ count: 3 });
    spendCharges(0);
    spendCharges(-2);
    expect(getAvailableCharges()).toBe(3);
    spendCharges(7);
    expect(getAvailableCharges()).toBe(0);
  });

  it("does nothing while signed out", () => {
    spendCharges(2);
    expect(getAvailableCharges()).toBeNull();
  });

  it("a fresh /me value replaces the local spend", () => {
    signIn({ count: 10 });
    spendCharges(4);
    signIn({ count: 9 });
    expect(getAvailableCharges()).toBe(9);
  });
});

describe("useCharges", () => {
  it("returns null while signed out", () => {
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).toBeNull();
  });

  it("has the value before the first tick when signed in (no empty frame)", () => {
    signIn({ count: 2.5 });
    const { result } = renderHook(() => useCharges());
    expect(result.current).toMatchObject({ available: 2 });
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).toMatchObject({ available: 2 });
  });

  it("derives available / secondsToNext / full from the shared clock", () => {
    signIn({ count: 2.5, max: 10, cooldownMs: 30_000 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).toEqual({
      available: 2,
      max: 10,
      cooldownMs: 30_000,
      secondsToNext: 15,
      // 7.5 charges to go at 30 s each.
      secondsToFull: 225,
      full: false,
    });
  });

  it("reports full with secondsToNext 0 and available === max", () => {
    signIn({ count: 10, max: 10 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).toEqual({ available: 10, max: 10, cooldownMs: 30_000, secondsToNext: 0, secondsToFull: 0, full: true });
  });

  it("P-52a: a full bar keeps the same object every second (no re-render); a change makes a new one", () => {
    signIn({ count: 10, max: 10, cooldownMs: 30_000 });
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useCharges();
    });
    act(() => {
      vi.advanceTimersByTime(0);
    });
    const full = result.current;
    const rendersWhenFull = renders;
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(result.current).toBe(full);
    // Five ticks: at most one extra render call (React's own check before it
    // bails out); a new object each second used to render five times.
    expect(renders - rendersWhenFull).toBeLessThanOrEqual(1);
    // Spending restarts the countdown: the next tick shows new values.
    act(() => spendCharges(1));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).not.toBe(full);
    expect(result.current).toMatchObject({ available: 9, full: false });
  });

  it("treats a value within 1e-9 of max as full", () => {
    signIn({ count: 10 - 1e-12, max: 10 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current?.full).toBe(true);
    expect(result.current?.available).toBe(10);
  });

  it("never shows less than 1 second to the next charge", () => {
    signIn({ count: 2.99999, max: 10, cooldownMs: 30_000 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).toMatchObject({ available: 2, secondsToNext: 1 });
  });

  it("ticks once per second (with floating-point drift at exact second boundaries)", () => {
    signIn({ count: 2.5, max: 10, cooldownMs: 30_000 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current?.secondsToNext).toBe(15);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    // 2.5 + 1000/30000 → (1 − 0.5333…) × 30 = 14.000000000000002 → ceil → 15.
    // The countdown therefore shows 15 for two ticks (current behaviour).
    // LOCK-IN T-7: floating-point drift shows "15" twice; the fix rounds the drift away and shows 14 here.
    expect(result.current?.secondsToNext).toBe(15);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current?.secondsToNext).toBe(13);
    act(() => {
      vi.advanceTimersByTime(13_000);
    });
    expect(result.current).toMatchObject({ available: 3, secondsToNext: 30 });
  });

  it("re-polls /me every 60 s while the tab is visible", () => {
    const refresh = vi.fn().mockResolvedValue(null);
    signIn();
    useAuthStore.setState({ refresh });
    renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(refresh).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("skips the poll while the document is hidden", () => {
    const refresh = vi.fn().mockResolvedValue(null);
    signIn();
    useAuthStore.setState({ refresh });
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    try {
      renderHook(() => useCharges());
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
      if (descriptor) Object.defineProperty(Document.prototype, "visibilityState", descriptor);
    }
  });

  it("does not poll while signed out", () => {
    const refresh = vi.fn().mockResolvedValue(null);
    useAuthStore.setState({ refresh });
    renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(180_000);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops both timers on unmount", () => {
    const refresh = vi.fn().mockResolvedValue(null);
    signIn({ count: 2.5 });
    useAuthStore.setState({ refresh });
    const { result, unmount } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    const before = result.current;
    unmount();
    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(result.current).toBe(before);
  });

  it("returns null again when the user signs out while mounted", () => {
    signIn({ count: 2.5 });
    const { result } = renderHook(() => useCharges());
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current).not.toBeNull();
    act(() => {
      useAuthStore.setState({ user: null, status: "unauthenticated" });
    });
    expect(result.current).toBeNull();
  });
});

describe("formatWait", () => {
  it.each([
    [0, "0 s"],
    [45, "45 s"],
    [59.2, "1 min"],
    [60, "1 min"],
    [225, "4 min"],
    [3600, "1 h"],
    [3601, "1 h 1 min"],
    [7500, "2 h 5 min"],
    [86400, "1 d"],
    [97200, "1 d 3 h"],
    [-5, "0 s"],
  ])("formats %d s as %s", (seconds, expected) => {
    expect(formatWait(seconds)).toBe(expected);
  });
});

describe("formatCountdown", () => {
  it.each([
    [0, "0:00"],
    [5, "0:05"],
    [42, "0:42"],
    [60, "1:00"],
    [65, "1:05"],
    [599, "9:59"],
    [600, "10:00"],
    [3599, "59:59"],
    [3600, "1:00:00"],
    [3661, "1:01:01"],
    [7395, "2:03:15"],
    [36_000, "10:00:00"],
  ])("formats %i s as %s", (seconds, expected) => {
    expect(formatCountdown(seconds)).toBe(expected);
  });

  it("floors fractional seconds", () => {
    expect(formatCountdown(61.9)).toBe("1:01");
  });

  it("clamps negative input to 0:00", () => {
    expect(formatCountdown(-30)).toBe("0:00");
  });
});

describe("lazy anchor fallback (profile present before the module loads)", () => {
  it("anchors at first use, so time elapsed before the module loaded is not credited", async () => {
    vi.resetModules();
    const { useAuthStore: freshAuth } = await import("@/stores/auth");
    freshAuth.setState({
      user: makeUser({ charges: { count: 1, max: 10, cooldownMs: 10_000, boost: null } }),
      status: "authenticated",
    });
    vi.advanceTimersByTime(50_000);
    const fresh = await import("@/components/paint/use-charges");
    expect(fresh.getAvailableCharges()).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(fresh.getAvailableCharges()).toBe(2);
    freshAuth.setState({ user: null, status: "unauthenticated" });
  });
});

describe("useCharges: no empty first frame", () => {
  it("has the value at the first render, before a timer runs", () => {
    signIn({ count: 7 });
    const { result } = renderHook(() => useCharges());
    expect(result.current).toMatchObject({ available: 7, max: 10 });
  });

  it("has the value at the render in which the profile arrives", () => {
    const { result } = renderHook(() => useCharges());
    expect(result.current).toBeNull();
    act(() => signIn({ count: 4 }));
    expect(result.current).toMatchObject({ available: 4, max: 10 });
  });
});

describe("coming back to the tab", () => {
  const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));

  it("reads the count again after the tab was away, once", async () => {
    const getMe = vi.mocked(api.getMe);
    getMe.mockReset().mockResolvedValue(makeUser({ charges: { count: 2, max: 10, cooldownMs: 30_000, boost: null } }));
    signIn({ count: 10 });
    comeBack();
    expect(getMe).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    comeBack();
    expect(getMe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(getAvailableCharges()).toBe(2);
  });

  it("asks nothing while signed out", () => {
    vi.mocked(api.getMe).mockReset();
    vi.advanceTimersByTime(60_000);
    comeBack();
    expect(api.getMe).not.toHaveBeenCalled();
  });
});
