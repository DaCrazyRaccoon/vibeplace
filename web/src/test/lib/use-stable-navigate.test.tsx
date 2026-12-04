/**
 * src/lib/use-stable-navigate.ts — navigate without re-rendering on every
 * navigation (audit P-30). The map writes ?lat&lng&zoom with a replace
 * navigation after each camera move; components that only navigate from
 * event handlers must not re-render for it.
 */
import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { useStableNavigate, type StableNavigate } from "@/lib/use-stable-navigate";

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function WithStable({ onRender, onReady }: { onRender: () => void; onReady: (navigate: StableNavigate) => void }) {
  onRender();
  const [navigate, bridge] = useStableNavigate();
  useEffect(() => {
    onReady(navigate);
  });
  return bridge;
}

function WithPlain({ onRender, onReady }: { onRender: () => void; onReady: (navigate: NavigateFunction) => void }) {
  onRender();
  const navigate = useNavigate();
  useEffect(() => {
    onReady(navigate);
  });
  return null;
}

function setup() {
  const stableRenders = vi.fn();
  const plainRenders = vi.fn();
  const latest: { stable?: StableNavigate; plain?: NavigateFunction } = {};
  render(
    <MemoryRouter initialEntries={["/"]}>
      <WithStable onRender={stableRenders} onReady={(navigate) => (latest.stable = navigate)} />
      <WithPlain onRender={plainRenders} onReady={(navigate) => (latest.plain = navigate)} />
      <LocationProbe />
    </MemoryRouter>,
  );
  return { stableRenders, plainRenders, stable: () => latest.stable!, router: () => latest.plain! };
}

describe("useStableNavigate", () => {
  it("does not re-render its component on a navigation; useNavigate does", () => {
    const { stableRenders, plainRenders, router } = setup();
    const stableBefore = stableRenders.mock.calls.length;
    const plainBefore = plainRenders.mock.calls.length;
    // What MapView's camera write does after each moveend.
    act(() => {
      void router()("/?lat=1&lng=2&zoom=3", { replace: true });
    });
    act(() => {
      void router()("/?lat=4&lng=5&zoom=6", { replace: true });
    });
    expect(screen.getByTestId("location")).toHaveTextContent("/?lat=4&lng=5&zoom=6");
    expect(plainRenders.mock.calls.length).toBe(plainBefore + 2);
    expect(stableRenders.mock.calls.length).toBe(stableBefore);
  });

  it("returns the same function on every render", () => {
    const { stable, router } = setup();
    const first = stable();
    act(() => {
      void router()("/?lat=1", { replace: true });
    });
    expect(stable()).toBe(first);
  });

  it("navigates with the live router state (push, replace, relative search)", () => {
    const { stable } = setup();
    act(() => stable()("/store?tab=colours"));
    expect(screen.getByTestId("location")).toHaveTextContent("/store?tab=colours");
    act(() => stable()("/account", { replace: true }));
    expect(screen.getByTestId("location")).toHaveTextContent("/account");
    // A relative target resolves against the CURRENT location, as useNavigate does.
    act(() => stable()("?x=1"));
    expect(screen.getByTestId("location")).toHaveTextContent("/account?x=1");
  });
});
