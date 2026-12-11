/** src/map/map-style.ts and MapStylePicker.tsx: the choice, its storage and the picker. */
import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MAP_STYLE_DARK, MAP_STYLE_LIGHT } from "@/map/constants";
import { MAP_STYLE_CHOICES, MAP_STYLE_STORAGE_KEY, MAP_STYLES, readStoredMapStyle, resolveMapStyle, useMapStyle } from "@/map/map-style";
import { MapStylePicker } from "@/map/MapStylePicker";
import { installLocalStorage } from "../components/helpers/dom";

beforeEach(() => {
  installLocalStorage();
  useMapStyle.setState({ choice: "auto" });
});

describe("map styles", () => {
  it("auto follows the theme; every other choice pins one style", () => {
    expect(resolveMapStyle("auto", "light")).toEqual({ id: "light", url: MAP_STYLE_LIGHT, look: "light" });
    expect(resolveMapStyle("auto", "dark")).toEqual({ id: "dark", url: MAP_STYLE_DARK, look: "dark" });
    expect(resolveMapStyle("light", "dark").url).toBe(MAP_STYLE_LIGHT);
    expect(resolveMapStyle("dark", "light").url).toBe(MAP_STYLE_DARK);
    expect(resolveMapStyle("night", "light")).toMatchObject({ look: "dark", url: "https://tiles.openfreemap.org/styles/dark" });
    expect(resolveMapStyle("bright", "dark")).toMatchObject({ look: "light", url: "https://tiles.openfreemap.org/styles/bright" });
    expect(resolveMapStyle("positron", "dark")).toMatchObject({ look: "light", url: "https://tiles.openfreemap.org/styles/positron" });
  });

  it("every style is a different OpenFreeMap style", () => {
    const urls = Object.values(MAP_STYLES).map((style) => style.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) expect(url).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\/[a-z]+$/);
    expect(MAP_STYLE_CHOICES).toEqual(["auto", "light", "dark", "bright", "positron", "night"]);
  });

  it("the choice is kept on this device; a bad stored value is auto", () => {
    expect(readStoredMapStyle()).toBe("auto");
    useMapStyle.getState().setChoice("bright");
    expect(window.localStorage.getItem(MAP_STYLE_STORAGE_KEY)).toBe("bright");
    expect(readStoredMapStyle()).toBe("bright");
    window.localStorage.setItem(MAP_STYLE_STORAGE_KEY, "neon");
    expect(readStoredMapStyle()).toBe("auto");
  });
});

describe("MapStylePicker", () => {
  it("names the style in use and lists the six choices", async () => {
    const user = userEvent.setup();
    render(<MapStylePicker />);
    await user.click(screen.getByRole("button", { name: "Map style: Auto" }));
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Auto", "Light", "Dark", "Bright", "Minimal", "Night"]);
    expect(screen.getByRole("menuitemradio", { name: "Auto" })).toHaveAttribute("aria-checked", "true");
  });

  it("picking one sets the choice and marks the button", async () => {
    const user = userEvent.setup();
    render(<MapStylePicker />);
    await user.click(screen.getByRole("button", { name: "Map style: Auto" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Night" }));
    expect(useMapStyle.getState().choice).toBe("night");
    const button = screen.getByRole("button", { name: "Map style: Night" });
    expect(button).toHaveClass("border-primary");
  });
});
