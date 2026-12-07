import { describe, expect, it, beforeEach } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { useToolHotkeys } from "@/components/paint/use-tool-hotkeys";
import { useBrush } from "@/map/brush";
import { useAuthStore } from "@/stores/auth";

const pressed: string[] = [];

function Toolbar() {
  const ref = useRef<HTMLDivElement>(null);
  useToolHotkeys(ref);
  return (
    <>
      <input aria-label="field" />
      <div ref={ref}>
        {["brush", "palette", "line", "bucket", "easy", "discard"].map((name) => (
          <button key={name} data-hotkey={name} onClick={() => pressed.push(name)} />
        ))}
        <button data-hotkey="submit" disabled onClick={() => pressed.push("submit")} />
      </div>
    </>
  );
}

describe("tool hotkeys", () => {
  beforeEach(() => {
    pressed.length = 0;
  });

  it("presses the button of each key", () => {
    render(<Toolbar />);
    for (const key of ["b", "C", "l", "g", "t", "Delete"]) fireEvent.keyDown(window, { key });
    expect(pressed).toEqual(["brush", "palette", "line", "bucket", "easy", "discard"]);
  });

  it("leaves a disabled button, a modifier and a text field alone", () => {
    const { getByLabelText } = render(<Toolbar />);
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "g", ctrlKey: true });
    fireEvent.keyDown(getByLabelText("field"), { key: "g" });
    expect(pressed).toEqual([]);
  });

  it("steps the brush size with the bracket keys, within the level", () => {
    useAuthStore.setState({ user: { pixelsPainted: 0 } as never });
    useBrush.setState({ size: 1 });
    render(<Toolbar />);
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    expect(useBrush.getState().size).toBe(1);
    useAuthStore.setState({ user: { pixelsPainted: 1e9 } as never });
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    expect(useBrush.getState().size).toBe(3);
    fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
    expect(useBrush.getState().size).toBe(1);
  });
});
