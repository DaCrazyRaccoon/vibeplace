/** pages/admin/events/TilePreview.tsx: the tile pictures of the event forms. */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { TemplateTile } from "@/game/event-template";
import { SpotPreview, TemplatePreview } from "@/pages/admin/events/TilePreview";

const tile = (tileX: number, tileY: number): TemplateTile => ({ tileX, tileY, grid: new Uint8Array(1_000_000), total: 1 });

describe("TemplatePreview", () => {
  it("lays the tiles out as on the map and numbers them when ordered", () => {
    render(<TemplatePreview ordered tiles={[tile(5, 7), tile(5, 8), tile(6, 7)]} />);
    const preview = screen.getByRole("img", { name: "Template preview, tiles: 3" });
    expect(preview.style.gridTemplateColumns).toBe("repeat(2, 72px)");
    const second = screen.getByTitle("[5, 8]");
    expect(second).toHaveTextContent("2");
    expect(second.parentElement!.style.gridRow).toBe("2");
    expect(screen.getByTitle("[6, 7]").parentElement!.style.gridColumn).toBe("2");
  });
  it("shows no numbers for a plain template and nothing without tiles", () => {
    const { container, rerender } = render(<TemplatePreview tiles={[tile(5, 7)]} />);
    expect(screen.getByTitle("[5, 7]").textContent).toBe("5,7");
    rerender(<TemplatePreview tiles={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SpotPreview", () => {
  it("marks the hidden pixel on its tile", () => {
    render(<SpotPreview tileX={3} tileY={4} x={499} y={249} />);
    const marker = screen.getByRole("img", { name: "Hidden spot on tile 3, 4" }).querySelector("span.rounded-full") as HTMLElement;
    expect(marker.style.left).toBe("49.95%");
    expect(marker.style.top).toBe("24.95%");
  });
});
