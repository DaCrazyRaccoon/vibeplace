/**
 * Locks the theme engine (src/lib/theme.tsx): stored-mode reading,
 * ThemeProvider/useTheme resolution of "system", the data-theme attribute
 * and color-scheme on <html>, localStorage persistence and the live
 * prefers-color-scheme listener.
 *
 * Node's experimental web-storage global shadows jsdom's Storage in this
 * harness (no methods), so every test installs an in-memory localStorage.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { THEME_STORAGE_KEY, ThemeProvider, readStoredThemeMode, useTheme } from "@/lib/theme";

type ChangeListener = (event: MediaQueryListEvent) => void;

function installStorage() {
  const store = new Map<string, string>();
  const fake = {
    getItem: vi.fn((key: string) => (store.has(key) ? (store.get(key) as string) : null)),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, String(value));
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => store.clear()),
    key: vi.fn((index: number) => [...store.keys()][index] ?? null),
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal("localStorage", fake);
  return fake;
}

function installMatchMedia(matches: boolean) {
  const listeners = new Set<ChangeListener>();
  const queries: string[] = [];
  const mql = {
    matches,
    media: "(prefers-color-scheme: dark)",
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
  const spy = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    queries.push(query);
    return mql as unknown as MediaQueryList;
  });
  return {
    mql,
    listeners,
    queries,
    spy,
    fire(next: boolean) {
      mql.matches = next;
      for (const listener of listeners) listener({ matches: next } as MediaQueryListEvent);
    },
  };
}

const wrapper = ({ children }: { children: ReactNode }) => <ThemeProvider>{children}</ThemeProvider>;

function root() {
  return document.documentElement;
}

let storage: ReturnType<typeof installStorage>;

beforeEach(() => {
  storage = installStorage();
  delete root().dataset.theme;
  root().style.colorScheme = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete root().dataset.theme;
  root().style.colorScheme = "";
});

describe("readStoredThemeMode", () => {
  it("uses the storage key openplace:theme", () => {
    expect(THEME_STORAGE_KEY).toBe("openplace:theme");
  });

  it.each(["light", "dark", "system"] as const)("returns a stored %s", (mode) => {
    storage.setItem(THEME_STORAGE_KEY, mode);
    expect(readStoredThemeMode()).toBe(mode);
    expect(storage.getItem).toHaveBeenCalledWith(THEME_STORAGE_KEY);
  });

  it("falls back to system when nothing is stored", () => {
    expect(readStoredThemeMode()).toBe("system");
  });

  it.each(["Dark", "auto", "", "null"])("falls back to system for the unknown value %j", (value) => {
    storage.setItem(THEME_STORAGE_KEY, value);
    expect(readStoredThemeMode()).toBe("system");
  });

  it("falls back to system when localStorage throws", () => {
    storage.getItem.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readStoredThemeMode()).toBe("system");
  });

  it("falls back to system when localStorage is missing entirely", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readStoredThemeMode()).toBe("system");
  });
});

describe("ThemeProvider", () => {
  it("defaults to system mode resolved from prefers-color-scheme (light)", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.mode).toBe("system");
    expect(result.current.resolvedTheme).toBe("light");
    expect(root().dataset.theme).toBe("light");
    expect(root().style.colorScheme).toBe("light");
    expect(media.queries).toContain("(prefers-color-scheme: dark)");
  });

  it("resolves system mode to dark when the OS prefers dark", () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.mode).toBe("system");
    expect(result.current.resolvedTheme).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
  });

  it("starts from the stored mode and ignores the OS preference for an explicit mode", () => {
    storage.setItem(THEME_STORAGE_KEY, "light");
    installMatchMedia(true);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.mode).toBe("light");
    expect(result.current.resolvedTheme).toBe("light");
    expect(root().dataset.theme).toBe("light");
  });

  it("starts dark when dark is stored", () => {
    storage.setItem(THEME_STORAGE_KEY, "dark");
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.mode).toBe("dark");
    expect(result.current.resolvedTheme).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
  });

  it("does not write to localStorage at mount", () => {
    installMatchMedia(false);
    renderHook(() => useTheme(), { wrapper });
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("setThemeMode updates the context, the DOM and localStorage", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => result.current.setThemeMode("dark"));
    expect(result.current.mode).toBe("dark");
    expect(result.current.resolvedTheme).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
    expect(storage.setItem).toHaveBeenCalledWith(THEME_STORAGE_KEY, "dark");
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("setThemeMode('system') goes back to the OS preference", () => {
    storage.setItem(THEME_STORAGE_KEY, "light");
    installMatchMedia(true);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.resolvedTheme).toBe("light");
    act(() => result.current.setThemeMode("system"));
    expect(result.current.mode).toBe("system");
    expect(result.current.resolvedTheme).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("system");
  });

  it("setThemeMode still applies the mode when localStorage rejects the write", () => {
    installMatchMedia(false);
    storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(() => act(() => result.current.setThemeMode("dark"))).not.toThrow();
    expect(result.current.mode).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
  });

  it("follows prefers-color-scheme changes live while in system mode", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(media.mql.addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    act(() => media.fire(true));
    expect(result.current.resolvedTheme).toBe("dark");
    expect(root().dataset.theme).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
    act(() => media.fire(false));
    expect(result.current.resolvedTheme).toBe("light");
    expect(root().dataset.theme).toBe("light");
  });

  it("ignores prefers-color-scheme changes for the resolved theme in an explicit mode, but remembers them", () => {
    storage.setItem(THEME_STORAGE_KEY, "light");
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => media.fire(true));
    expect(result.current.resolvedTheme).toBe("light");
    expect(root().dataset.theme).toBe("light");
    act(() => result.current.setThemeMode("system"));
    expect(result.current.resolvedTheme).toBe("dark");
  });

  it("removes the media listener on unmount", () => {
    const media = installMatchMedia(false);
    const { unmount } = renderHook(() => useTheme(), { wrapper });
    expect(media.listeners.size).toBe(1);
    unmount();
    expect(media.mql.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    expect(media.listeners.size).toBe(0);
  });

  it("keeps the same setThemeMode identity across renders", () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper });
    const first = result.current.setThemeMode;
    act(() => first("dark"));
    expect(result.current.setThemeMode).toBe(first);
  });

  it("reads the stored mode only once at mount", () => {
    installMatchMedia(false);
    const { result, rerender } = renderHook(() => useTheme(), { wrapper });
    storage.setItem(THEME_STORAGE_KEY, "dark");
    rerender();
    expect(result.current.mode).toBe("system");
  });

  it("leaves the html attribute alone when the resolved theme does not change", () => {
    installMatchMedia(false);
    root().dataset.theme = "light";
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(root().dataset.theme).toBe("light");
    expect(result.current.resolvedTheme).toBe("light");
  });
});

describe("useTheme", () => {
  it("throws outside a ThemeProvider", () => {
    expect(() => renderHook(() => useTheme())).toThrow(
      "useTheme must be used within <ThemeProvider>",
    );
  });
});
