/**
 * The theme context object and a provider-optional reader. Kept apart from
 * theme.tsx so that file keeps exporting components (React Fast Refresh).
 */
import { createContext, useContext } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export interface ThemeContextValue {
  /** User-selected mode. */
  mode: ThemeMode;
  /** Effective theme after resolving "system". */
  resolvedTheme: ResolvedTheme;
  setThemeMode: (mode: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

/**
 * The effective in-app theme, or null outside <ThemeProvider> (for kit
 * components that must also render in isolation, e.g. the toaster, audit L-27).
 */
export function useResolvedThemeOptional(): ResolvedTheme | null {
  return useContext(ThemeContext)?.resolvedTheme ?? null;
}
