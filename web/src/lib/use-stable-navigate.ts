/**
 * useNavigate() without the re-renders (audit P-30).
 *
 * React Router's useNavigate() reads the current location, so a component
 * that calls it re-renders on every navigation. On the map page that is
 * every camera move: MapView writes ?lat&lng&zoom into the URL (a replace
 * navigation) after each "moveend". The router stays the owner of the URL
 * and of history; only the render scope changes.
 *
 * The hook returns a stable navigate function and a bridge element that the
 * caller renders anywhere in its output. The bridge (navigate-bridge.tsx)
 * holds the live useNavigate() and is the only part that re-renders. Call
 * the function from event handlers only, as with useNavigate().
 */
import { createElement, useMemo, useState, type ReactElement } from "react";
import type { NavigateFunction, NavigateOptions, To } from "react-router";
import { NavigateBridge } from "./navigate-bridge";

export type StableNavigate = (to: To, options?: NavigateOptions) => void;

/** One component's link to its bridge: the latest router navigate function. */
function createNavigateHolder() {
  let live: NavigateFunction | null = null;
  return {
    update(navigate: NavigateFunction) {
      live = navigate;
    },
    // The arguments pass through unchanged (one or two, as the caller gave).
    navigate: ((...args: Parameters<StableNavigate>) => {
      void live?.(...args);
    }) as StableNavigate,
  };
}

export function useStableNavigate(): [StableNavigate, ReactElement] {
  const [holder] = useState(createNavigateHolder);
  const bridge = useMemo(() => createElement(NavigateBridge, { onNavigate: holder.update }), [holder]);
  return [holder.navigate, bridge];
}
