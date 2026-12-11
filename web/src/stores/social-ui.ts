/** Which Group D dialog is open (they are opened from the account menu and from notifications). */
import { create } from "zustand";

interface SocialUiState {
  friendsOpen: boolean;
  streakOpen: boolean;
  setFriendsOpen: (open: boolean) => void;
  setStreakOpen: (open: boolean) => void;
}

export const useSocialUi = create<SocialUiState>((set) => ({
  friendsOpen: false,
  streakOpen: false,
  setFriendsOpen: (friendsOpen) => set({ friendsOpen }),
  setStreakOpen: (streakOpen) => set({ streakOpen }),
}));
