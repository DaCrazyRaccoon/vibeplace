/**
 * The live half of useStableNavigate() (audit P-30): holds useNavigate(),
 * which re-renders on every navigation, and hands the current function to
 * its owner after each render. Renders nothing.
 */
import { useLayoutEffect } from "react";
import { useNavigate, type NavigateFunction } from "react-router";

export function NavigateBridge({ onNavigate }: { onNavigate: (navigate: NavigateFunction) => void }) {
  const navigate = useNavigate();
  useLayoutEffect(() => {
    onNavigate(navigate);
  }, [navigate, onNavigate]);
  return null;
}
