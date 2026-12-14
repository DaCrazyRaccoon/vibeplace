/**
 * Alliance rewards that wait for me (missions and achievements reached and
 * not claimed), for the badge on the alliance button of the map rail. There
 * is no live signal for goals: the count is read at sign-in, when the
 * alliance dialog closes (a claim happens there), when the tab comes back,
 * a few seconds after I paint (painting is what reaches a goal), and every
 * minute while the map is open (other members reach missions too).
 */
import { useEffect, useRef, useState } from "react";
import { api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { claimableCount } from "./AlliancePerks";
import { useMapUi } from "./map-ui-store";

export const GOALS_POLL_MS = 60_000;
/** After my own paint: long enough for a stroke of several paints to count as one. */
export const GOALS_AFTER_PAINT_MS = 4_000;

export function useMyGoalsWaiting(): number {
  const allianceId = useAuthStore((s) => s.user?.allianceId ?? null);
  const dialogOpen = useMapUi((s) => s.allianceOpen);
  const painted = useAuthStore((s) => s.user?.pixelsPainted ?? 0);
  const reload = useRef<(() => void) | null>(null);
  const [waiting, setWaiting] = useState<{ allianceId: number; count: number } | null>(null);

  useEffect(() => {
    if (allianceId == null || dialogOpen) return;
    let stale = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      api
        .getAllianceProgress()
        .then((progress) => {
          if (!stale) setWaiting({ allianceId, count: claimableCount(progress) });
        })
        .catch(() => {
          // No badge is the quiet answer; the dialog shows its own error.
        });
    };
    load();
    reload.current = load;
    const timer = window.setInterval(load, GOALS_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      stale = true;
      reload.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [allianceId, dialogOpen]);

  // My paint count went up: read again once the stroke has settled.
  const paintedBefore = useRef(painted);
  useEffect(() => {
    if (painted <= paintedBefore.current) {
      paintedBefore.current = painted;
      return;
    }
    paintedBefore.current = painted;
    const timer = window.setTimeout(() => reload.current?.(), GOALS_AFTER_PAINT_MS);
    return () => window.clearTimeout(timer);
  }, [painted]);

  // While the dialog is open its Goals tab shows the count; the badge would only repeat it, stale.
  return allianceId != null && !dialogOpen && waiting?.allianceId === allianceId ? waiting.count : 0;
}
