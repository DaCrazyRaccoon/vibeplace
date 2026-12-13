/**
 * What waits for staff: open tickets, open bot flags and pending appeals.
 * One read at sign-in, then again on each live staff signal and when the tab
 * comes back, so the badges of the map and of the moderation pages agree.
 */
import { useEffect, useState } from "react";
import { api } from "@/api";
import { onLive } from "@/lib/live";

export interface StaffInbox {
  tickets: number;
  botFlags: number;
  appeals: number;
  total: number;
}

const EMPTY: StaffInbox = { tickets: 0, botFlags: 0, appeals: 0, total: 0 };
const REFETCH_DELAY_MS = 1_500;

export function useStaffInbox(enabled: boolean): StaffInbox {
  const [inbox, setInbox] = useState<StaffInbox>(EMPTY);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: number | undefined;
    const load = () => {
      // Each count stands alone: a server without one of the routes still shows the others.
      const zero = () => 0;
      void Promise.all([
        api.getModeratorOpenTicketsCount().then(({ tickets }) => tickets, zero),
        api.getBotFlagCount().then(({ open }) => open, zero),
        api.getPendingAppealCount().then(({ count }) => count, zero),
      ]).then(([tickets, botFlags, appeals]) => {
        if (alive) setInbox({ tickets, botFlags, appeals, total: tickets + botFlags + appeals });
      });
    };
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, REFETCH_DELAY_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    load();
    const offs = [onLive("ticket", soon), onLive("botflag", soon), onLive("appeal", soon)];
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      offs.forEach((off) => off());
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  return enabled ? inbox : EMPTY;
}
