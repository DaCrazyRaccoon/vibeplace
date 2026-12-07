/** src/components/paint/BrushSizePicker.tsx: the sizes, their locks and the pick. */
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BrushSizePicker } from "@/components/paint/BrushSizePicker";
import { useBrush } from "@/map/brush";
import { pixelsForLevel } from "@/game/levels";
import { installLocalStorage } from "../components/helpers/dom";

/** The first pixel count that shows as this level. */
const atLevel = (level: number) => Math.ceil(pixelsForLevel(level));

beforeEach(() => {
  installLocalStorage();
  window.localStorage.clear();
  useBrush.setState({ size: 1 });
});

function open(pixelsPainted: number) {
  render(<BrushSizePicker pixelsPainted={pixelsPainted} />);
  fireEvent.click(screen.getByRole("button", { name: /Brush size/ }));
  return screen.getAllByRole("radio");
}

describe("BrushSizePicker", () => {
  it("a new player sees 3×3 and 5×5 locked with their levels", () => {
    const [one, three, five] = open(0);
    expect(one).toHaveAttribute("aria-checked", "true");
    expect(one).toBeEnabled();
    expect(three).toBeDisabled();
    expect(three).toHaveTextContent("Level 150");
    expect(five).toBeDisabled();
    expect(five).toHaveTextContent("Level 250");
  });

  it("level 150 unlocks 3×3 only", () => {
    const [, three, five] = open(atLevel(150));
    expect(three).toBeEnabled();
    expect(three).not.toHaveTextContent("Level");
    expect(five).toBeDisabled();
  });

  it("a pick sets the size, closes the list and shows on the button", () => {
    const [, , five] = open(atLevel(250));
    fireEvent.click(five);
    expect(useBrush.getState().size).toBe(5);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("button", { name: "Brush size: 5×5 ([ and ])" })).toBeInTheDocument();
  });

  it("arrow keys move the pick among the unlocked sizes; the group is one Tab stop", () => {
    const [one, three, five] = open(atLevel(150));
    expect(one).toHaveAttribute("tabindex", "0");
    expect(three).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(one!, { key: "ArrowRight" });
    expect(useBrush.getState().size).toBe(3);
    expect(three).toHaveFocus();
    // 5×5 is locked: the next step wraps to 1×1.
    fireEvent.keyDown(three!, { key: "ArrowRight" });
    expect(useBrush.getState().size).toBe(1);
    fireEvent.keyDown(one!, { key: "End" });
    expect(useBrush.getState().size).toBe(3);
    expect(five).toBeDisabled();
  });

  it("shows the size in use when the saved size is above the level", () => {
    useBrush.setState({ size: 5 });
    const [one] = open(0);
    expect(screen.getByRole("button", { name: "Brush size: 1×1 ([ and ])", hidden: true })).toBeInTheDocument();
    expect(one).toHaveAttribute("aria-checked", "true");
  });
});
