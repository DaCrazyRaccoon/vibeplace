/** components/ui/switch.tsx: the on/off switch of the template screens. */
import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Switch } from "@/components/ui/switch";

describe("Switch", () => {
  it("is a switch that says whether it is on", () => {
    const { rerender } = render(<Switch checked={false} onCheckedChange={() => {}} label="Dots" />);
    const control = screen.getByRole("switch", { name: "Dots" });
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(control).not.toBeChecked();
    // A plain button: it never submits a form around it.
    expect(control).toHaveAttribute("type", "button");
    rerender(<Switch checked onCheckedChange={() => {}} label="Dots" />);
    expect(control).toHaveAttribute("aria-checked", "true");
    expect(control).toBeChecked();
  });

  it("asks for the opposite state on click and leaves the state to its owner", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    const { rerender } = render(<Switch checked={false} onCheckedChange={onCheckedChange} label="Dots" />);
    const control = screen.getByRole("switch");
    await user.click(control);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    // Controlled: nothing changes until the owner says so.
    expect(control).toHaveAttribute("aria-checked", "false");
    rerender(<Switch checked onCheckedChange={onCheckedChange} label="Dots" />);
    await user.click(control);
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(onCheckedChange).toHaveBeenCalledTimes(2);
  });

  it("toggles from the keyboard with Space and Enter", async () => {
    const user = userEvent.setup();
    function Owner() {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onCheckedChange={setOn} label="Dots" />;
    }
    render(<Owner />);
    const control = screen.getByRole("switch");
    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    expect(control).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{Enter}");
    expect(control).toHaveAttribute("aria-checked", "false");
  });

  it("does nothing while disabled", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onCheckedChange} label="Dots" disabled />);
    const control = screen.getByRole("switch");
    expect(control).toBeDisabled();
    await user.click(control);
    await user.tab();
    expect(control).not.toHaveFocus();
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("takes its name from `label`, or from a visible <label htmlFor>", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <>
        <label htmlFor="keep-shape">Keep shape</label>
        <Switch id="keep-shape" checked={false} onCheckedChange={onCheckedChange} />
        <Switch checked={false} onCheckedChange={() => {}} label="Easy paint" />
      </>,
    );
    const labelled = screen.getByRole("switch", { name: "Keep shape" });
    expect(labelled).toHaveAttribute("id", "keep-shape");
    expect(labelled).not.toHaveAttribute("aria-label");
    expect(screen.getByRole("switch", { name: "Easy paint" })).toBeInTheDocument();
    // Clicking the visible label flips the switch too.
    await user.click(screen.getByText("Keep shape"));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("keeps the caller's classes beside its own", () => {
    render(<Switch checked onCheckedChange={() => {}} label="Dots" className="ml-auto" />);
    expect(screen.getByRole("switch")).toHaveClass("ml-auto", "bg-primary");
  });
  it("off, the track stands out from the surface it sits on", () => {
    render(<Switch checked={false} onCheckedChange={() => {}} label="Dots" />);
    expect(screen.getByRole("switch")).toHaveClass("border-text-muted", "bg-surface-sunken");
    expect(screen.getByRole("switch")).not.toHaveClass("bg-primary");
  });
});
