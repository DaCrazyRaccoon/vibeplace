/**
 * src/game/palette-cache.ts and src/game/PaletteSync.tsx: the palette the
 * server sends is applied, kept on the device for the next visit and read
 * again every five minutes while the tab is visible.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { PaletteResponse } from "@/api/types";
import { FREE_INDICES, PALETTE, paletteVersion } from "@/game/palette";
import { receivePalette, restoreCachedPalette } from "@/game/palette-cache";
import { PaletteSync, refreshPalette } from "@/game/PaletteSync";
import { resetApiMock, type ApiMock } from "../helpers/api-fake";
import { builtInColors, paletteWith } from "../helpers/palette";
import { installLocalStorage } from "../components/helpers/dom";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});

installLocalStorage();

const mockApi = api as unknown as ApiMock;
const KEY = "openplace:palette:v1";
const response = (colors: PaletteResponse["colors"]): PaletteResponse => ({ version: colors.length, colors });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  resetApiMock(mockApi);
});

describe("receivePalette", () => {
  it("applies the list and stores it under openplace:palette:v1", () => {
    const colors = paletteWith([{ name: "Mint" }]);
    expect(receivePalette(colors)).toBe(true);
    expect(PALETTE[64].name).toBe("Mint");
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(colors);
  });

  it("returns false for a list that changes nothing, and still stores it", () => {
    expect(receivePalette(builtInColors())).toBe(false);
    expect(PALETTE).toHaveLength(64);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(builtInColors());
  });

  it("applies the list when storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
      clear: () => {},
    });
    expect(receivePalette(paletteWith([{ name: "Mint" }]))).toBe(true);
    expect(PALETTE[64].name).toBe("Mint");
  });

  it("does not apply a list the palette refuses", () => {
    expect(receivePalette(builtInColors().slice(0, 10))).toBe(false);
    expect(PALETTE).toHaveLength(64);
  });

  // Source bug (src/game/palette-cache.ts:23): the list is stored even when
  // applyPalette refused it, so one bad answer replaces the good stored copy
  // and the next visit starts with the built-in colours.
  it("keeps the stored copy when the new list is refused", () => {
    const good = paletteWith([{ name: "Mint" }]);
    receivePalette(good);
    receivePalette(builtInColors().slice(0, 10));
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(good);
  });
});

describe("restoreCachedPalette", () => {
  it("applies the stored list", () => {
    window.localStorage.setItem(KEY, JSON.stringify(paletteWith([{ name: "Mint" }, { name: "Rose", paid: true, price: 40 }])));
    restoreCachedPalette();
    expect(PALETTE).toHaveLength(66);
    expect(PALETTE[64].name).toBe("Mint");
    expect(PALETTE[65]).toMatchObject({ name: "Rose", access: "paid", price: 40 });
    expect(FREE_INDICES).toContain(64);
  });

  it("does nothing without a stored list", () => {
    const before = paletteVersion();
    restoreCachedPalette();
    expect(paletteVersion()).toBe(before);
    expect(PALETTE).toHaveLength(64);
  });

  it.each([
    ["text that is not JSON", "{not json"],
    ["a JSON object", '{"colors":[]}'],
    ["a JSON number", "42"],
    ["null", "null"],
    ["a list of other things", '[1,2,3,"x"]'],
    ["a list that is too short", JSON.stringify(builtInColors().slice(0, 5))],
  ])("survives %s and keeps the built-in colours", (_what, raw) => {
    window.localStorage.setItem(KEY, raw);
    const before = paletteVersion();
    expect(() => restoreCachedPalette()).not.toThrow();
    expect(paletteVersion()).toBe(before);
    expect(PALETTE).toHaveLength(64);
  });

  it("survives storage that throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => restoreCachedPalette()).not.toThrow();
    expect(PALETTE).toHaveLength(64);
  });

  it("what receivePalette stored is what the next visit restores", async () => {
    receivePalette(paletteWith([{ name: "Mint" }]));
    const { resetPalette } = await import("@/game/palette");
    resetPalette();
    expect(PALETTE).toHaveLength(64);
    restoreCachedPalette();
    expect(PALETTE[64].name).toBe("Mint");
  });
});

describe("refreshPalette", () => {
  it("reads the palette, applies it and stores it", async () => {
    const colors = paletteWith([{ name: "Mint" }]);
    mockApi.getPalette.mockResolvedValue(response(colors));
    await refreshPalette();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    expect(PALETTE[64].name).toBe("Mint");
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(colors);
  });

  it("shares one request while it is in flight, then asks again", async () => {
    const first = deferred<PaletteResponse>();
    mockApi.getPalette.mockReturnValueOnce(first.promise);
    const a = refreshPalette();
    const b = refreshPalette();
    expect(a).toBe(b);
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    first.resolve(response(paletteWith([{ name: "Mint" }])));
    await a;
    expect(PALETTE[64].name).toBe("Mint");
    mockApi.getPalette.mockResolvedValueOnce(response(paletteWith([{ name: "Rose" }])));
    await refreshPalette();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(2);
    expect(PALETTE[64].name).toBe("Rose");
  });

  it("a rejected request resolves, leaves the colours as they are and does not block the next one", async () => {
    receivePalette(paletteWith([{ name: "Mint" }]));
    mockApi.getPalette.mockRejectedValueOnce(new Error("offline"));
    await expect(refreshPalette()).resolves.toBeUndefined();
    expect(PALETTE[64].name).toBe("Mint");
    mockApi.getPalette.mockResolvedValueOnce(response(builtInColors()));
    await refreshPalette();
    expect(PALETTE).toHaveLength(64);
  });

  it("an answer without a colour list leaves the colours as they are", async () => {
    mockApi.getPalette.mockResolvedValueOnce({} as PaletteResponse);
    await expect(refreshPalette()).resolves.toBeUndefined();
    expect(PALETTE).toHaveLength(64);
  });
});

describe("<PaletteSync />", () => {
  it("asks for the palette once on mount and applies it", async () => {
    mockApi.getPalette.mockResolvedValue(response(paletteWith([{ name: "Mint" }])));
    const view = render(<PaletteSync />);
    expect(view.container).toBeEmptyDOMElement();
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(PALETTE[64].name).toBe("Mint");
    view.rerender(<PaletteSync />);
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
  });

  it("a rejected request leaves the built-in colours", async () => {
    mockApi.getPalette.mockRejectedValue(new Error("404"));
    render(<PaletteSync />);
    await act(async () => {});
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    expect(PALETTE).toHaveLength(64);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("asks again every five minutes while the tab is visible, not while it is hidden, and stops on unmount", async () => {
    vi.useFakeTimers();
    mockApi.getPalette.mockResolvedValue(response(builtInColors()));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const view = render(<PaletteSync />);
    await act(async () => {});
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    });
    expect(mockApi.getPalette).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mockApi.getPalette).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(mockApi.getPalette).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(mockApi.getPalette).toHaveBeenCalledTimes(3);
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(mockApi.getPalette).toHaveBeenCalledTimes(3);
  });
});
