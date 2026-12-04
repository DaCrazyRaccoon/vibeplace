import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeSelector } from "@/components/ThemeSelector";
import { THEME_STORAGE_KEY, ThemeProvider } from "@/lib/theme";
import { installLocalStorage } from "./helpers/dom";

installLocalStorage();

function renderSelector(props: { className?: string } = {}) {
  return render(
    <ThemeProvider>
      <ThemeSelector {...props} />
    </ThemeProvider>,
  );
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = "";
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe("ThemeSelector", () => {
  it("renders a radiogroup labelled Theme with three radios", () => {
    renderSelector();
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("title"))).toEqual(["Light", "Dark", "System"]);
  });

  it("defaults to system when nothing is stored", () => {
    renderSelector();
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "false");
  });

  it("reads the stored mode on mount", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "light");
    renderSelector();
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("ignores an invalid stored value and falls back to system", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    renderSelector();
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
  });

  it("selecting Dark persists the mode and applies data-theme + color-scheme", async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("system mode resolves to dark when the OS prefers dark", () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("dark"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    renderSelector();
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("switching back to System after Dark follows the (light) OS preference", async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await user.click(screen.getByRole("radio", { name: "System" }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("applies className to the group container", () => {
    renderSelector({ className: "ml-2" });
    expect(screen.getByRole("radiogroup")).toHaveClass("ml-2");
  });

  it("throws outside a ThemeProvider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<ThemeSelector />)).toThrow("useTheme must be used within <ThemeProvider>");
    spy.mockRestore();
  });
});
