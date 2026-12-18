/**
 * Auth store (zustand) — current user, login/logout, /me refresh.
 * The api adapter is the only network touchpoint.
 */
import { create } from "zustand";
import { api, ApiError } from "@/api";
import { setOwnedColors } from "@/game/palette";
import type { MeProfile } from "@/api/types";

/** A transient boot failure (network, 5xx) is retried once after this pause (audit BUG-41/F1-9). */
export const BOOT_RETRY_MS = 1000;

let inFlightRefresh: Promise<MeProfile | null> | null = null;
/** The newest refresh: a superseded refresh hands its callers this one (audit B-52). */
let latestRefresh: Promise<MeProfile | null> | null = null;
/** Bumped by every refresh: only the newest /me answer may write the store (audit B-52). */
let refreshSeq = 0;
/**
 * Bumped when a login, a registration or a logout starts and again when it
 * settles: a /me answer requested before that is stale (audit B-52).
 */
let authGeneration = 0;

function supersedeRefreshes(): void {
  authGeneration += 1;
}

type AuthStatus = "idle" | "loading" | "authenticated" | "unauthenticated";

interface AuthState {
  user: MeProfile | null;
  status: AuthStatus;
  /** Fetch /me and update state. 401 → unauthenticated. */
  refresh: () => Promise<MeProfile | null>;
  /** `turnstileToken`: the human check, when the server asks for one. */
  login: (username: string, password: string, turnstileToken?: string) => Promise<MeProfile>;
  /** Returns the one-time account-recovery code alongside the profile. */
  register: (
    username: string,
    password: string,
    email: string,
    /** Both must be true: the rules agreement and the minimum-age confirmation. */
    consent: { rulesAccepted: boolean; ageConfirmed: boolean },
    turnstileToken?: string,
  ) => Promise<{ user: MeProfile; recoveryCode?: string }>;
  logout: () => Promise<void>;
  /** Apply a mutation to the cached profile without a refetch. */
  patchUser: (patch: Partial<MeProfile>) => void;
}

async function refreshOnce(seq: number): Promise<MeProfile | null> {
  const { set, get } = storeApi();
  const generation = authGeneration;
  // A newer refresh owns the store. A login or logout that started after this
  // request owns it too, once it has settled the status (a login that failed
  // while the boot request ran must not leave the app on "loading").
  const stale = () =>
    seq !== refreshSeq || (generation !== authGeneration && get().status !== "loading");
  // A stale answer writes nothing; its callers get the newest state.
  const settled = (): Promise<MeProfile | null> | MeProfile | null =>
    seq !== refreshSeq && latestRefresh ? latestRefresh : get().user;
  if (get().status === "idle") set({ status: "loading" });
  const fetchMe = async (): Promise<MeProfile | null> => {
    const user = await api.getMe();
    if (stale()) return settled();
    set({ user, status: "authenticated" });
    return user;
  };
  try {
    return await fetchMe();
  } catch (error) {
    if (stale()) return settled();
    if (error instanceof ApiError && error.isUnauthorized) {
      set({ user: null, status: "unauthenticated" });
      return null;
    }
    // Network/5xx with a cached user: keep it, stop blocking on "loading".
    if (get().user) {
      set({ status: "authenticated" });
      return get().user;
    }
    // Network/5xx at boot: one retry before the app treats the player as
    // signed out (audit BUG-41/F1-9 — a single blip used to log them out).
    await new Promise((resolve) => setTimeout(resolve, BOOT_RETRY_MS));
    if (stale()) return settled();
    try {
      return await fetchMe();
    } catch (retryError) {
      if (stale()) return settled();
      if (retryError instanceof ApiError && retryError.isUnauthorized) {
        set({ user: null, status: "unauthenticated" });
        return null;
      }
      set({ status: "unauthenticated" });
      return null;
    }
  }
}

/** Late-bound access to the store's set/get for the module-level refresh. */
function storeApi() {
  return { set: useAuthStore.setState, get: useAuthStore.getState };
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  status: "idle",

  refresh: () => {
    // Callers that fire in the same tick at boot (App + a route guard) share
    // one GET /me (audit F3-A-3): the first call flips the store to
    // "loading" synchronously, so a second call during that window joins it.
    if (inFlightRefresh && get().status === "loading") return inFlightRefresh;
    const seq = ++refreshSeq;
    const promise = refreshOnce(seq).finally(() => {
      if (inFlightRefresh === promise) inFlightRefresh = null;
    });
    inFlightRefresh = promise;
    latestRefresh = promise;
    return promise;
  },

  login: async (username, password, turnstileToken) => {
    supersedeRefreshes();
    await api.login(turnstileToken ? { username, password, turnstileToken } : { username, password });
    const user = await api.getMe();
    supersedeRefreshes();
    set({ user, status: "authenticated" });
    return user;
  },

  register: async (username, password, email, { rulesAccepted, ageConfirmed }, turnstileToken) => {
    supersedeRefreshes();
    const response = await api.register(
      turnstileToken
        ? { username, password, email, rulesAccepted, ageConfirmed, turnstileToken }
        : { username, password, email, rulesAccepted, ageConfirmed },
    );
    const user = await api.getMe();
    supersedeRefreshes();
    set({ user, status: "authenticated" });
    return { user, recoveryCode: response.recoveryCode };
  },

  logout: async () => {
    supersedeRefreshes();
    try {
      await api.logout();
    } finally {
      supersedeRefreshes();
      set({ user: null, status: "unauthenticated" });
    }
  },

  patchUser: (patch) => {
    const user = get().user;
    if (user) set({ user: { ...user, ...patch } });
  },
}));

/** Convenience hook: true once the first refresh attempt finished. */
export function useAuthReady(): boolean {
  return useAuthStore((s) => s.status !== "idle" && s.status !== "loading");
}

// The palette's lock check reads the colours this account bought. First
// subscriber: the ones below and in other modules see the new list.
setOwnedColors(useAuthStore.getState().user?.ownedColors);
useAuthStore.subscribe((state) => setOwnedColors(state.user?.ownedColors));

// The embedded template overlay reads the profile from this event instead of
// polling /me every 10 s (audit P13).
if (typeof window !== "undefined") {
  useAuthStore.subscribe((state, previous) => {
    if (state.user !== previous.user) {
      window.dispatchEvent(new CustomEvent("openplace:me", { detail: state.user }));
    }
  });
}

// Any API call that 401s broadcasts this event (see api/client.ts). Re-check
// the session so guards can redirect instead of pages showing error cards.
if (typeof window !== "undefined") {
  window.addEventListener("openplace:unauthorized", () => {
    if (useAuthStore.getState().status === "authenticated") {
      void useAuthStore.getState().refresh();
    }
  });
}
