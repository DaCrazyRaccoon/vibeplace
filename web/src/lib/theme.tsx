/**
 * Theme engine.
 *
 * - Modes: "light" | "dark" | "system".
 * - Persisted in localStorage (`openplace:theme`) as a pre-login fallback;
 *   index.html applies it before first paint via an inline script.
 * - Applies `data-theme="light"|"dark"` + `color-scheme` on <html>.
 * - In "system" mode, follows `prefers-color-scheme` live.
 *
 * The mode lives in this browser only (there is no per-account setting);
 * `setThemeMode()` keeps localStorage in sync.
 */
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ThemeContext, type ResolvedTheme, type ThemeContextValue, type ThemeMode } from "./theme-context";

export type { ResolvedTheme, ThemeMode } from "./theme-context";

export const THEME_STORAGE_KEY = "openplace:theme";

function systemTheme(): ResolvedTheme {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function readStoredThemeMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    /* localStorage unavailable (private mode etc.) */
  }
  return "system";
}

function applyResolvedTheme(resolved: ResolvedTheme) {
  const root = document.documentElement;
  if (root.dataset.theme !== resolved) {
    root.dataset.theme = resolved;
  }
  root.style.colorScheme = resolved;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>(() => readStoredThemeMode());
  // OS preference tracked separately; only re-read on media change events.
  const [systemPreference, setSystemPreference] = useState<ResolvedTheme>(() => systemTheme());
  const resolved: ResolvedTheme = mode === "system" ? systemPreference : mode;

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => {
      setSystemPreference(event.matches ? "dark" : "light");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(
    () => ({ mode, resolvedTheme: resolved, setThemeMode }),
    [mode, resolved, setThemeMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within <ThemeProvider>");
  return ctx;
}
