/**
 * Maintenance banner: a slim notice under the top bar while staff have it
 * switched on (lib/maintenance.ts). It only informs: nothing is blocked.
 *
 * Layout: an overlay, so nothing is reserved while it is off and nothing
 * moves when it arrives (it fades and slides in with opacity and transform
 * only, and not at all with reduced motion). It sits at the top, far from
 * the paint buttons at the bottom of a phone, and only the notice itself
 * takes clicks. Phone toasts open below it (MAINTENANCE_CLEAR_VAR).
 *
 * Closing it hides this banner for good; a banner that staff change or
 * switch on again shows once more.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Wrench, X } from "lucide-react";
import { useT } from "@/i18n";
import {
  MAINTENANCE_CLEAR_VAR,
  dismissedMaintenance,
  dismissMaintenance,
  startMaintenancePolling,
  useMaintenance,
  useMaintenanceEnd,
} from "@/lib/maintenance";

/** "14:30" today, "12 Dec, 14:30" on another day. */
function endLabel(endsAt: string | null): string | null {
  if (!endsAt) return null;
  const end = new Date(endsAt);
  const time = end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (end.toDateString() === new Date().toDateString()) return time;
  return `${end.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

export function MaintenanceBanner() {
  const t = useT();
  const state = useMaintenance();
  const endsAhead = useMaintenanceEnd();
  const [dismissed, setDismissed] = useState<string | null>(dismissedMaintenance);
  const notice = useRef<HTMLDivElement>(null);

  useEffect(() => startMaintenancePolling(), []);

  const visible = state.on && state.updatedAt !== null && state.updatedAt !== dismissed;

  useLayoutEffect(() => {
    if (!visible) return;
    const root = document.documentElement;
    const height = notice.current?.offsetHeight ?? 0;
    root.style.setProperty(MAINTENANCE_CLEAR_VAR, `${height > 0 ? height + 8 : 0}px`);
    return () => {
      root.style.removeProperty(MAINTENANCE_CLEAR_VAR);
    };
  }, [visible, state.message, endsAhead]);

  if (!visible || state.updatedAt === null) return null;
  const updatedAt = state.updatedAt;
  const ends = endLabel(endsAhead);

  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 3.75rem)" }}
    >
      <div
        ref={notice}
        role="status"
        data-testid="maintenance-banner"
        className="pointer-events-auto flex max-w-xl items-center gap-2 rounded-lg border border-warning/50 bg-surface-raised py-1 pl-3 pr-1 text-sm text-text shadow-panel duration-300 animate-in fade-in slide-in-from-top-2 motion-reduce:animate-none"
      >
        <Wrench className="size-4 shrink-0 text-warning" aria-hidden />
        <p className="min-w-0 flex-1 py-1 leading-snug [overflow-wrap:anywhere]">
          {state.message ?? t("maintenance.default")}
          {ends ? <span className="text-text-muted"> {t("maintenance.ends", { time: ends })}</span> : null}
        </p>
        <button
          type="button"
          aria-label={t("maintenance.dismiss")}
          onClick={() => {
            dismissMaintenance(updatedAt);
            setDismissed(updatedAt);
          }}
          // 32 px to look at, 44 px to hit.
          className="relative flex size-8 shrink-0 touch-manipulation items-center justify-center rounded-md text-text-muted outline-none after:absolute after:-inset-1.5 hover:bg-surface-sunken hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.97]"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
