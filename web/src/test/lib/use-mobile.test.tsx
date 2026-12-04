/**
 * Locks src/hooks/use-mobile.ts: the 768px breakpoint, the media query it
 * subscribes to, the innerWidth-based change handler and the
 * undefined-then-measured first render.
 */
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIsMobile } from "@/hooks/use-mobile";

type ChangeListener = (event: MediaQueryListEvent) => void;

function installMatchMedia() {
  const listeners = new Set<ChangeListener>();
  const queries: string[] = [];
  const mql = {
    matches: false,
    media: "",
    onchange: null,
    addEventListener: vi.fn((_type: string, listener: ChangeListener) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: string, listener: ChangeListener) => {
      listeners.delete(listener);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  };
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    queries.push(query);
    mql.media = query;
    return mql as unknown as MediaQueryList;
  });
  return {
    mql,
    listeners,
    queries,
    fire(matches: boolean) {
      mql.matches = matches;
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
    },
  };
}

const originalWidth = window.innerWidth;

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

beforeEach(() => {
  setWidth(1024);
});

afterEach(() => {
  setWidth(originalWidth);
});

describe("useIsMobile", () => {
  it("subscribes to (max-width: 767px) changes", () => {
    const media = installMatchMedia();
    renderHook(() => useIsMobile());
    expect(media.queries).toEqual(["(max-width: 767px)"]);
    expect(media.mql.addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("is false on a desktop-wide viewport", () => {
    installMatchMedia();
    setWidth(1024);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(false);
  });

  it("is true on a narrow viewport", () => {
    installMatchMedia();
    setWidth(500);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);
  });

  it("treats 767px as mobile and 768px as desktop", () => {
    installMatchMedia();
    setWidth(767);
    expect(renderHook(() => useIsMobile()).result.current).toBe(true);
    setWidth(768);
    expect(renderHook(() => useIsMobile()).result.current).toBe(false);
  });

  it("re-measures innerWidth on a change event", () => {
    const media = installMatchMedia();
    setWidth(1024);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(false);
    setWidth(400);
    act(() => media.fire(true));
    expect(result.current).toBe(true);
    setWidth(900);
    act(() => media.fire(false));
    expect(result.current).toBe(false);
  });

  it("ignores event.matches and trusts innerWidth only", () => {
    const media = installMatchMedia();
    setWidth(1024);
    const { result } = renderHook(() => useIsMobile());
    act(() => media.fire(true));
    expect(result.current).toBe(false);
  });

  it("removes the change listener on unmount", () => {
    const media = installMatchMedia();
    const { unmount } = renderHook(() => useIsMobile());
    expect(media.listeners.size).toBe(1);
    unmount();
    expect(media.mql.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    expect(media.listeners.size).toBe(0);
  });

  it("renders true on the first frame on a phone (Batch 4, F1-22)", () => {
    installMatchMedia();
    setWidth(400);
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useIsMobile());
      return null;
    }
    render(<Probe />);
    expect(seen).toEqual([true]);
  });

});
