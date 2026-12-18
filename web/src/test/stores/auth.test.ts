/**
 * Locks the auth store (src/stores/auth.ts): status transitions of
 * refresh/login/register/logout, patchUser, useAuthReady and the
 * "openplace:unauthorized" window listener. The api adapter is mocked;
 * ApiError is the real class so instanceof checks behave as in the app.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type MeProfile } from "@/api/types";

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    getMe: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  },
}));

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, api: mockApi, API_MODE: "real" };
});

import { BOOT_RETRY_MS, useAuthReady, useAuthStore } from "@/stores/auth";
import { makeMeProfile } from "../helpers/user";

function makeUser(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeMeProfile({ name: "ada", country: "FR", droplets: 100, ...overrides });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  useAuthStore.setState({ user: null, status: "idle" });
  mockApi.getMe.mockReset();
  mockApi.login.mockReset();
  mockApi.register.mockReset();
  mockApi.logout.mockReset();
});

describe("initial state", () => {
  it("starts signed out with status idle", () => {
    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.status).toBe("idle");
  });
});

describe("refresh", () => {
  it("goes idle -> loading -> authenticated and returns the profile", async () => {
    const user = makeUser();
    const pending = deferred<MeProfile>();
    mockApi.getMe.mockReturnValue(pending.promise);

    const result = useAuthStore.getState().refresh();
    expect(useAuthStore.getState().status).toBe("loading");
    expect(useAuthStore.getState().user).toBeNull();

    pending.resolve(user);
    await expect(result).resolves.toBe(user);
    expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
    expect(mockApi.getMe).toHaveBeenCalledTimes(1);
  });

  it("does not flip an already-authenticated store to loading while it re-fetches", async () => {
    const before = makeUser({ droplets: 1 });
    const after = makeUser({ droplets: 2 });
    useAuthStore.setState({ user: before, status: "authenticated" });
    const pending = deferred<MeProfile>();
    mockApi.getMe.mockReturnValue(pending.promise);

    const result = useAuthStore.getState().refresh();
    expect(useAuthStore.getState().status).toBe("authenticated");
    expect(useAuthStore.getState().user).toBe(before);

    pending.resolve(after);
    await result;
    expect(useAuthStore.getState().user).toBe(after);
  });

  it("does not flip an unauthenticated store to loading either", () => {
    useAuthStore.setState({ user: null, status: "unauthenticated" });
    mockApi.getMe.mockReturnValue(deferred<MeProfile>().promise);
    void useAuthStore.getState().refresh();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });

  it("maps a 401 to unauthenticated with no user and returns null", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    mockApi.getMe.mockRejectedValue(new ApiError(401, "Unauthorized", { error: "Unauthorized" }));
    await expect(useAuthStore.getState().refresh()).resolves.toBeNull();
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
  });

  it("keeps the cached user and stays authenticated on a 5xx", async () => {
    const user = makeUser();
    useAuthStore.setState({ user, status: "authenticated" });
    mockApi.getMe.mockRejectedValue(new ApiError(503, "down"));
    await expect(useAuthStore.getState().refresh()).resolves.toBe(user);
    expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
  });

  it("keeps the cached user on a non-ApiError failure", async () => {
    const user = makeUser();
    useAuthStore.setState({ user, status: "authenticated" });
    mockApi.getMe.mockRejectedValue(new TypeError("boom"));
    await expect(useAuthStore.getState().refresh()).resolves.toBe(user);
    expect(useAuthStore.getState().status).toBe("authenticated");
  });

  it("retries once after BOOT_RETRY_MS and ends unauthenticated when a boot-time network error persists", async () => {
    vi.useFakeTimers();
    try {
      mockApi.getMe.mockRejectedValue(new ApiError(0, "Network error"));
      const pending = useAuthStore.getState().refresh();
      await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS);
      await expect(pending).resolves.toBeNull();
      expect(mockApi.getMe).toHaveBeenCalledTimes(2);
      expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends unauthenticated when a boot-time 5xx persists through the retry", async () => {
    vi.useFakeTimers();
    try {
      mockApi.getMe.mockRejectedValue(new ApiError(502, "Bad gateway"));
      const pending = useAuthStore.getState().refresh();
      await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS);
      await expect(pending).resolves.toBeNull();
      expect(useAuthStore.getState().status).toBe("unauthenticated");
    } finally {
      vi.useRealTimers();
    }
  });
  
  it("keeps the player signed in when a transient boot-time failure is followed by a good answer (Batch 4, BUG-41)", async () => {
    vi.useFakeTimers();
    try {
      const user = makeUser();
      mockApi.getMe.mockRejectedValueOnce(new ApiError(0, "Network error")).mockResolvedValueOnce(user);
      const pending = useAuthStore.getState().refresh();
      expect(useAuthStore.getState().status).toBe("loading");
      await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS);
      await expect(pending).resolves.toEqual(user);
      expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
    } finally {
      vi.useRealTimers();
    }
  });
  
  it("shares one GET /me between callers that refresh in the same tick (Batch 4, F3-A-3)", async () => {
    const request = deferred<MeProfile>();
    mockApi.getMe.mockReturnValue(request.promise);
    const first = useAuthStore.getState().refresh();
    const second = useAuthStore.getState().refresh();
    expect(second).toBe(first);
    request.resolve(makeUser());
    await first;
    expect(mockApi.getMe).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe("authenticated");
  });
});

describe("superseded /me answers (audit B-52)", () => {
  it("ignores an older /me answer that lands after a newer one", async () => {
    useAuthStore.setState({ user: makeUser({ droplets: 1 }), status: "authenticated" });
    const older = deferred<MeProfile>();
    const newer = deferred<MeProfile>();
    mockApi.getMe.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const first = useAuthStore.getState().refresh();
    const second = useAuthStore.getState().refresh();
    const fresh = makeUser({ droplets: 3 });
    newer.resolve(fresh);
    await expect(second).resolves.toBe(fresh);
    older.resolve(makeUser({ droplets: 2 }));
    // The superseded call hands its caller the newest profile.
    await expect(first).resolves.toBe(fresh);
    expect(useAuthStore.getState().user?.droplets).toBe(3);
  });

  it("a refresh in flight during a logout does not restore the session", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    const me = deferred<MeProfile>();
    mockApi.getMe.mockReturnValueOnce(me.promise);
    mockApi.logout.mockResolvedValue({ success: true });
    const refresh = useAuthStore.getState().refresh();
    await useAuthStore.getState().logout();
    me.resolve(makeUser());
    await expect(refresh).resolves.toBeNull();
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
  });

  it("a slow boot 401 that lands after a fast login does not sign the player out", async () => {
    const boot = deferred<MeProfile>();
    const user = makeUser();
    mockApi.getMe.mockReturnValueOnce(boot.promise).mockResolvedValueOnce(user);
    mockApi.login.mockResolvedValue({ success: true });
    const bootRefresh = useAuthStore.getState().refresh();
    await useAuthStore.getState().login("ada", "pw");
    boot.reject(new ApiError(401, "Unauthorized"));
    await expect(bootRefresh).resolves.toBe(user);
    expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
  });

  it("a failed login during the boot request still lets the boot answer settle the status", async () => {
    const boot = deferred<MeProfile>();
    mockApi.getMe.mockReturnValueOnce(boot.promise);
    mockApi.login.mockRejectedValue(new ApiError(403, "Invalid credentials"));
    const bootRefresh = useAuthStore.getState().refresh();
    await expect(useAuthStore.getState().login("ada", "bad")).rejects.toBeInstanceOf(ApiError);
    boot.reject(new ApiError(401, "Unauthorized"));
    await expect(bootRefresh).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });
});

describe("login", () => {
  it("posts the credentials, fetches /me and stores the profile", async () => {
    const user = makeUser();
    mockApi.login.mockResolvedValue({ success: true });
    mockApi.getMe.mockResolvedValue(user);

    await expect(useAuthStore.getState().login("ada", "pw")).resolves.toBe(user);
    expect(mockApi.login).toHaveBeenCalledWith({ username: "ada", password: "pw" });
    expect(mockApi.login.mock.invocationCallOrder[0]).toBeLessThan(
      mockApi.getMe.mock.invocationCallOrder[0],
    );
    expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
  });

  it("rethrows a login failure, skips /me and leaves the state untouched", async () => {
    const error = new ApiError(403, "Invalid credentials");
    mockApi.login.mockRejectedValue(error);
    await expect(useAuthStore.getState().login("ada", "bad")).rejects.toBe(error);
    expect(mockApi.getMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "idle" });
  });

  it("rethrows a /me failure after a successful login without updating the state", async () => {
    mockApi.login.mockResolvedValue({ success: true });
    const error = new ApiError(500, "oops");
    mockApi.getMe.mockRejectedValue(error);
    await expect(useAuthStore.getState().login("ada", "pw")).rejects.toBe(error);
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "idle" });
  });
});

describe("register", () => {
  it("registers, fetches /me and returns the profile with the recovery code", async () => {
    const user = makeUser();
    mockApi.register.mockResolvedValue({ success: true, recoveryCode: "ABCD-1234" });
    mockApi.getMe.mockResolvedValue(user);

    const result = await useAuthStore.getState().register("ada", "pw", "a@x.test", { rulesAccepted: true, ageConfirmed: true });
    expect(mockApi.register).toHaveBeenCalledWith({
      username: "ada",
      password: "pw",
      email: "a@x.test",
      rulesAccepted: true,
      ageConfirmed: true,
    });
    expect(result).toEqual({ user, recoveryCode: "ABCD-1234" });
    expect(useAuthStore.getState()).toMatchObject({ user, status: "authenticated" });
  });

  it("returns an undefined recovery code when the server sends none", async () => {
    mockApi.register.mockResolvedValue({ success: true });
    mockApi.getMe.mockResolvedValue(makeUser());
    const result = await useAuthStore.getState().register("ada", "pw", "a@x.test", { rulesAccepted: true, ageConfirmed: true });
    expect(result.recoveryCode).toBeUndefined();
  });

  it("passes rulesAccepted through unchanged and rethrows a rejection", async () => {
    const error = new ApiError(400, "rules");
    mockApi.register.mockRejectedValue(error);
    await expect(useAuthStore.getState().register("ada", "pw", "a@x.test", { rulesAccepted: false, ageConfirmed: true })).rejects.toBe(
      error,
    );
    expect(mockApi.register).toHaveBeenCalledWith(expect.objectContaining({ rulesAccepted: false }));
    expect(mockApi.getMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("idle");
  });
});

describe("logout", () => {
  it("calls the API and clears the session", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    mockApi.logout.mockResolvedValue({ success: true });
    await expect(useAuthStore.getState().logout()).resolves.toBeUndefined();
    expect(mockApi.logout).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
  });

  it("clears the session even when the API call fails, and rethrows", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    const error = new ApiError(0, "Network error");
    mockApi.logout.mockRejectedValue(error);
    await expect(useAuthStore.getState().logout()).rejects.toBe(error);
    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
  });
});

describe("patchUser", () => {
  it("merges the patch into the cached profile", () => {
    const user = makeUser({ droplets: 5 });
    useAuthStore.setState({ user, status: "authenticated" });
    useAuthStore.getState().patchUser({ droplets: 9, name: "neo" });
    const next = useAuthStore.getState().user;
    expect(next).not.toBe(user);
    expect(next).toMatchObject({ id: 42, droplets: 9, name: "neo" });
    expect(useAuthStore.getState().status).toBe("authenticated");
  });

  it("is a no-op when there is no cached profile", () => {
    useAuthStore.getState().patchUser({ droplets: 9 });
    expect(useAuthStore.getState().user).toBeNull();
  });
});

describe("useAuthReady", () => {
  it("is false while idle or loading and true once settled", () => {
    const { result } = renderHook(() => useAuthReady());
    expect(result.current).toBe(false);
    act(() => useAuthStore.setState({ status: "loading" }));
    expect(result.current).toBe(false);
    act(() => useAuthStore.setState({ status: "authenticated" }));
    expect(result.current).toBe(true);
    act(() => useAuthStore.setState({ status: "unauthenticated" }));
    expect(result.current).toBe(true);
  });
});

describe("openplace:unauthorized listener", () => {
  it("re-checks the session when the store is authenticated", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    mockApi.getMe.mockRejectedValue(new ApiError(401, "Unauthorized"));
    window.dispatchEvent(new CustomEvent("openplace:unauthorized"));
    expect(mockApi.getMe).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("unauthenticated");
    });
    expect(useAuthStore.getState().user).toBeNull();
  });

  it.each(["idle", "loading", "unauthenticated"] as const)(
    "ignores the event while the status is %s",
    (status) => {
      useAuthStore.setState({ user: null, status });
      window.dispatchEvent(new CustomEvent("openplace:unauthorized"));
      expect(mockApi.getMe).not.toHaveBeenCalled();
      expect(useAuthStore.getState().status).toBe(status);
    },
  );
});

describe("openplace:me event (the embedded template overlay reads the profile from it)", () => {
  function listen() {
    const details: Array<MeProfile | null> = [];
    const listener = (event: Event) => details.push((event as CustomEvent<MeProfile | null>).detail);
    window.addEventListener("openplace:me", listener);
    return { details, stop: () => window.removeEventListener("openplace:me", listener) };
  }

  it("dispatches the profile after a login and null after a logout", async () => {
    const user = makeUser();
    mockApi.login.mockResolvedValue({ success: true });
    mockApi.getMe.mockResolvedValue(user);
    mockApi.logout.mockResolvedValue({ success: true });
    const { details, stop } = listen();
    try {
      await useAuthStore.getState().login("ada", "pw");
      await useAuthStore.getState().logout();
      expect(details).toEqual([user, null]);
    } finally {
      stop();
    }
  });

  it("dispatches the new profile when a refresh returns a changed user (suspension refresh)", async () => {
    const user = makeUser();
    useAuthStore.setState({ user, status: "authenticated" });
    const banned = makeUser({ banned: true, suspensionReason: "griefing" });
    mockApi.getMe.mockResolvedValue(banned);
    const { details, stop } = listen();
    try {
      await useAuthStore.getState().refresh();
      expect(details).toEqual([banned]);
    } finally {
      stop();
    }
  });

  it("dispatches the patched profile after patchUser", () => {
    useAuthStore.setState({ user: makeUser({ droplets: 5 }), status: "authenticated" });
    const { details, stop } = listen();
    try {
      useAuthStore.getState().patchUser({ droplets: 7 });
      expect(details).toHaveLength(1);
      expect(details[0]).toMatchObject({ droplets: 7 });
    } finally {
      stop();
    }
  });

  it("does not dispatch when only the status changes", () => {
    const user = makeUser();
    useAuthStore.setState({ user, status: "authenticated" });
    const { details, stop } = listen();
    try {
      useAuthStore.setState({ status: "loading" });
      useAuthStore.setState({ status: "authenticated" });
      expect(details).toEqual([]);
    } finally {
      stop();
    }
  });

  it("dispatches null when a 401 ends the session", async () => {
    useAuthStore.setState({ user: makeUser(), status: "authenticated" });
    mockApi.getMe.mockRejectedValue(new ApiError(401, "Unauthorized"));
    const { details, stop } = listen();
    try {
      await useAuthStore.getState().refresh();
      expect(details).toEqual([null]);
    } finally {
      stop();
    }
  });
});
