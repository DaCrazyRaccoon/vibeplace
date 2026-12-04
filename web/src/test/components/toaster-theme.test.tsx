/**
 * The toaster follows the in-app theme (audit L-27): before Batch 7 it was
 * fixed to "system", so a player with the in-app Dark theme on a light OS
 * saw light toasts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ToasterProps } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from "@/lib/theme";

vi.mock("sonner", () => ({
  Toaster: (props: ToasterProps) => <div data-testid="toaster" data-theme={props.theme} />,
}));

/** Switches the in-app theme like the theme selector does. */
function ModeButtons() {
  const { setThemeMode } = useTheme();
  return (
    <>
      <button type="button" onClick={() => setThemeMode("dark")}>
        dark
      </button>
      <button type="button" onClick={() => setThemeMode("light")}>
        light
      </button>
    </>
  );
}

afterEach(() => {
  try {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    /* no storage in this environment */
  }
});

describe("Toaster theme", () => {
  it("uses the resolved in-app theme and follows a switch", () => {
    render(
      <ThemeProvider>
        <ModeButtons />
        <Toaster />
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "dark" }));
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-theme", "dark");
    fireEvent.click(screen.getByRole("button", { name: "light" }));
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-theme", "light");
  });

  it("falls back to the OS setting outside the ThemeProvider", () => {
    render(<Toaster />);
    expect(screen.getByTestId("toaster")).toHaveAttribute("data-theme", "system");
  });
});
