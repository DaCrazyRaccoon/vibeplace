import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Flag } from "@/components/map/Flag";

describe("Flag", () => {
  it("renders the SVG asset for a known country id with the country name as alt", () => {
    render(<Flag id={21} />);
    const img = screen.getByRole("img", { name: "Belgium" });
    expect(img).toHaveAttribute("src", "/flags/BE.svg");
    expect(img).toHaveAttribute("loading", "lazy");
    expect(img).toHaveAttribute("alt", "Belgium");
  });

  it("uses the provided label as the accessible name", () => {
    render(<Flag id={21} label="Belgian flag" />);
    expect(screen.getByRole("img", { name: "Belgian flag" })).toHaveAttribute("alt", "Belgian flag");
  });

  it("passes className through to the image", () => {
    const { container } = render(<Flag id={21} className="extra" />);
    expect(container.querySelector("img")).toHaveClass("extra");
  });

  it("renders a decorative globe (aria-hidden) for id 0", () => {
    const { container } = render(<Flag id={0} />);
    expect(container.querySelector("img")).toBeNull();
    const globe = container.querySelector("svg");
    expect(globe).not.toBeNull();
    expect(globe).toHaveAttribute("aria-hidden", "true");
    expect(globe).not.toHaveAttribute("role");
  });

  it("renders a decorative globe for undefined", () => {
    const { container } = render(<Flag id={undefined} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders a decorative globe for an unknown id", () => {
    const { container } = render(<Flag id={9999} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("gives the globe an img role + label when a label is supplied", () => {
    render(<Flag id={0} label="No flag" />);
    const globe = screen.getByRole("img", { name: "No flag" });
    expect(globe.tagName.toLowerCase()).toBe("svg");
    expect(globe).not.toHaveAttribute("aria-hidden");
  });

  it("falls back to a labelled globe when the asset fails to load", () => {
    const { container } = render(<Flag id={21} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Belgium" }).tagName.toLowerCase()).toBe("svg");
  });

  it("tries the new country's asset after an error when the id changes (Batch 4)", () => {
    const { container, rerender } = render(<Flag id={21} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    rerender(<Flag id={235} />);
    expect(container.querySelector("img")).not.toBeNull();
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("United States");
  });

});
