import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import MapPage from "@/pages/MapPage";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

// The map module pulls maplibre-gl; the smoke test must never load it.
vi.mock("maplibre-gl", () => {
  throw new Error("maplibre-gl must not be imported by the MapPage smoke test");
});

vi.mock("@/map", () => ({
  MapProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="map-provider">{children}</div>
  ),
}));

vi.mock("@/components/map/MapChrome", () => ({
  default: () => <div data-testid="map-chrome">chrome</div>,
}));

describe("MapPage (smoke)", () => {
  it("wraps the chrome in the MapProvider", () => {
    render(<MapPage />);
    const provider = screen.getByTestId("map-provider");
    expect(provider).toContainElement(screen.getByTestId("map-chrome"));
  });

  it("renders a full-viewport, relatively positioned .openplace-map container", () => {
    render(<MapPage />);
    const container = document.querySelector(".openplace-map") as HTMLElement;
    expect(container).not.toBeNull();
    expect(container.style.position).toBe("relative");
    expect(container.style.width).toBe("100%");
    expect(container.style.height).toBe("100dvh");
    expect(container.style.overflow).toBe("hidden");
    expect(container).toContainElement(screen.getByTestId("map-chrome"));
  });
});
