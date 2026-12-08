/**
 * "Buttons on the map": the player picks which rail buttons stay in view; the
 * rest wait behind More. Each switch saves at once (lib/rail-buttons.ts).
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import { RAIL_BUTTONS, saveRailPinned, useRailPinned, type RailButton } from "@/lib/rail-buttons";

export function RailButtonsDialog({
  open,
  onOpenChange,
  buttons,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Icon and name of each rail button, as the rail shows them. */
  buttons: Record<RailButton, { icon: ReactNode; label: string }>;
}) {
  const t = useT();
  const pinned = useRailPinned();
  const isDefault = useAuthStore((s) => (s.user?.railButtons ?? null) === null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("mapx.rail.title")}</DialogTitle>
          <DialogDescription>{t("mapx.rail.hint")}</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col">
          {RAIL_BUTTONS.map((id) => (
            <li key={id}>
              <label htmlFor={`rail-button-${id}`} className="flex min-h-11 cursor-pointer items-center gap-3 py-1">
                <span className="flex size-8 shrink-0 items-center justify-center text-text-muted">{buttons[id].icon}</span>
                <span className="min-w-0 flex-1 text-sm">{buttons[id].label}</span>
                <Switch
                  id={`rail-button-${id}`}
                  checked={pinned.includes(id)}
                  onCheckedChange={(on) => saveRailPinned(RAIL_BUTTONS.filter((b) => (b === id ? on : pinned.includes(b))))}
                />
              </label>
            </li>
          ))}
        </ul>
        <Button variant="outline" size="sm" className="self-start" disabled={isDefault} onClick={() => saveRailPinned(null)}>
          {t("mapx.rail.reset")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
