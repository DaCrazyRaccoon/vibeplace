/**
 * Alliance rewards that wait for me (missions and achievements reached and
 * not claimed), for the badge on the alliance button of the map rail. There
 * is no live signal for goals: the count is read at sign-in, when the
 * alliance dialog closes (a claim happens there), when the tab comes back,
 * and every few minutes while the map is open.
 */
import { useEffect, useState } from "react";
import { api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { claimableCount } from "./AlliancePerks";
import { useMapUi } from "./map-ui-store";

export const GOALS_POLL_MS = 3 * 60_000;

export function useMyGoalsWaiting(): number {
  const allianceId = useAuthStore((s) => s.user?.allianceId ?? null);
  const dialogOpen = useMapUi((s) => s.allianceOpen);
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
    const timer = window.setInterval(load, GOALS_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      stale = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [allianceId, dialogOpen]);

  // While the dialog is open its Goals tab shows the count; the badge would only repeat it, stale.
  return allianceId != null && !dialogOpen && waiting?.allianceId === allianceId ? waiting.count : 0;
}
