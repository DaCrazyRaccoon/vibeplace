/** One icon per event type, shared by the admin picker and the player panel. */
import { Blocks, EyeOff, Gem, LayoutGrid, Mountain, PartyPopper, Route, Swords, type LucideIcon } from "lucide-react";
import type { GameEventType } from "@/api/types";

export const EVENT_TYPE_ICONS: Record<GameEventType, LucideIcon> = {
  classic: PartyPopper,
  mosaic: LayoutGrid,
  tour: Route,
  tilebuild: Blocks,
  clash: Swords,
  treasure: Gem,
  hill: Mountain,
  blind: EyeOff,
};
