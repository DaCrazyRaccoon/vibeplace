/**
 * Unread alliance chat: the newest message id the server has against the
 * newest one this browser showed, per alliance. The alliance dialog and the
 * alliance button of the map rail read the same state, so the dot on both
 * goes out together.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { api } from "@/api";
import { onLive } from "@/lib/live";
import { useAuthStore } from "@/stores/auth";
import { useMapUi } from "./map-ui-store";

const seenKey = (allianceId: number) => `alliance-chat-seen:${allianceId}`;

function readSeen(allianceId: number): number {
  try {
    return Number(window.localStorage.getItem(seenKey(allianceId))) || 0;
  } catch {
    return 0;
  }
}

interface ChatUnreadState {
  allianceId: number | null;
  /** Id of the newest message of that alliance, 0 without one. */
  latest: number;
  /** Id of the newest message shown here. */
  seen: number;
}

const useChatUnread = create<ChatUnreadState>(() => ({ allianceId: null, latest: 0, seen: 0 }));

/** What GET /alliance said about the chat. */
export function setChatLatest(allianceId: number, latest: number): void {
  useChatUnread.setState((state) =>
    state.allianceId === allianceId ? { latest: Math.max(latest, 0) } : { allianceId, latest: Math.max(latest, 0), seen: readSeen(allianceId) },
  );
}

/** The chat showed messages up to `latestId`. */
export function markChatSeen(allianceId: number, latestId: number): void {
  const state = useChatUnread.getState();
  const seen = state.allianceId === allianceId ? state.seen : readSeen(allianceId);
  if (latestId <= seen) return;
  try {
    window.localStorage.setItem(seenKey(allianceId), String(latestId));
  } catch {
    // Private mode: the dot comes back after a reload.
  }
  useChatUnread.setState(state.allianceId === allianceId ? { seen: latestId } : { allianceId, latest: latestId, seen: latestId });
}

/** For tests: forget what was read from the server and the browser. */
export function resetChatUnread(): void {
  useChatUnread.setState({ allianceId: null, latest: 0, seen: 0 });
}

/** A message newer than the last one shown here waits in the chat of `allianceId`. */
export function useChatUnreadOf(allianceId: number | null | undefined): boolean {
  return useChatUnread((state) => allianceId != null && state.allianceId === allianceId && state.latest > state.seen);
}

/**
 * For the map rail: whether my alliance's chat has unread messages. Asks the
 * server once and again on each live chat signal; while the alliance dialog
 * is open the dialog keeps the state fresh itself.
 */
export function useMyChatUnread(): boolean {
  const allianceId = useAuthStore((s) => s.user?.allianceId ?? null);
  const dialogOpen = useMapUi((s) => s.allianceOpen);
  useEffect(() => {
    if (allianceId == null || dialogOpen) return;
    let stale = false;
    const load = () => {
      api
        .getMyAlliance()
        .then((alliance) => {
          if (!stale && alliance) setChatLatest(alliance.id, alliance.chatLatestId ?? 0);
        })
        .catch(() => {
          // No dot is the quiet answer; the dialog shows its own error.
        });
    };
    load();
    const off = onLive("alliance-chat", load);
    return () => {
      stale = true;
      off();
    };
  }, [allianceId, dialogOpen]);
  return useChatUnreadOf(allianceId);
}
