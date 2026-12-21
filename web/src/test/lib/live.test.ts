/**
 * Locks src/lib/live.ts: one shared EventSource on "/live", subscribe /
 * unsubscribe through onLive, event dispatch, and what happens (nothing)
 * after a stream error or a logout. The module holds its state in module
 * scope, so every test re-imports a fresh copy with a fake EventSource.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pending } from "../helpers/api-fake";

const hoisted = vi.hoisted(() => ({ mode: "real" }));

// The factory result is cached across resetModules; a getter keeps the
// per-test mode switch effective. The types module carries ApiError, which
// the auth store reads in its catch block — a mock without it turns a
// rejected refresh into an unhandled rejection. The strict api fake makes a
// hidden /me refresh fail the test (audit T-17) instead of starting the
// store's 1 s boot retry timer that outlived the test (audit T-25).
vi.mock("@/api", async () => {
  const { createApiMock } = await import("../helpers/api-fake");
  const api = createApiMock({ onUnexpected: "throw" });
  return {
    ...(await vi.importActual<typeof import("@/api/types")>("@/api/types")),
    api,
    get API_MODE() {
      return hoisted.mode;
    },
  };
});

type Listener = (event: Event) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readonly url: string;
  readonly args: unknown[];
  readyState = 0;
  closed = false;
  onerror: Listener | null = null;
  private listeners = new Map<string, Set<Listener>>();

  constructor(...args: unknown[]) {
    this.url = String(args[0]);
    this.args = args;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  types(): string[] {
    return [...this.listeners.keys()];
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener(new Event(type));
  }

  fail(): void {
    this.readyState = FakeEventSource.CLOSED;
    this.emit("error");
    this.onerror?.(new Event("error"));
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

/**
 * Window listeners that each fresh copy of live.ts and stores/auth.ts adds
 * at import. Removed after every test, so a later "openplace:unauthorized"
 * no longer reaches the copies of earlier tests (audit T-25).
 */
const windowListeners: Array<[string, EventListenerOrEventListenerObject]> = [];

async function loadLive(options: { mode?: string; eventSource?: unknown; authenticated?: boolean } = {}) {
  hoisted.mode = options.mode ?? "real";
  FakeEventSource.instances = [];
  vi.resetModules();
  vi.stubGlobal("EventSource", "eventSource" in options ? options.eventSource : FakeEventSource);
  const addListener = vi.spyOn(window, "addEventListener");
  const live = await import("@/lib/live");
  // The stream follows the auth store (Batch 4, BUG-35): most tests start signed in.
  const { useAuthStore } = await import("@/stores/auth");
  for (const [type, listener] of addListener.mock.calls) {
    if (listener) windowListeners.push([type, listener]);
  }
  addListener.mockRestore();
  useAuthStore.setState({ status: options.authenticated === false ? "unauthenticated" : "authenticated" });
  return live;
}

afterEach(() => {
  for (const [type, listener] of windowListeners.splice(0)) window.removeEventListener(type, listener);
});

/** Longer than any back-off step used in these tests. */
const RECONNECT_CAP = 30_000;

describe("connection", () => {
  it("opens a single EventSource on '/live' with no options on the first subscription (same origin)", async () => {
    const live = await loadLive();
    expect(FakeEventSource.instances).toHaveLength(0);
    live.onLive("notification", () => {});
    expect(FakeEventSource.instances).toHaveLength(1);
    const source = FakeEventSource.instances[0];
    expect(source.url).toBe("/live");
    // A same-origin stream needs no options; a cross-origin base adds credentials (B-66, below).
    expect(source.args).toEqual(["/live"]);
  });

  it("reuses the connection for further subscriptions of any type", async () => {
    const live = await loadLive();
    live.onLive("notification", () => {});
    live.onLive("ticket", () => {});
    live.onLive("appeal", () => {});
    live.onLive("suspension", () => {});
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("listens for exactly the known live signal types", async () => {
    const live = await loadLive();
    live.onLive("ticket", () => {});
    expect(FakeEventSource.instances[0].types()).toEqual([
      "notification",
      "ticket",
      "discord-ticket",
      "appeal",
      "suspension",
      // Anti-bot: a new bot flag for the staff review queue.
      "botflag",
      // Group D: the friends list or its requests changed.
      "friends",
      // Group A: a new alliance chat message, the alliance template changed.
      "alliance-chat",
      "alliance-template",
      // Group F: the own link request was decided, a link request arrived (staff).
      "link",
      "link-request",
      // The maintenance banner was switched or reworded.
      "maintenance",
      // The recharge interval changed for everyone (quiet-server boost).
      "cooldown",
      // Batch 7 (B-66): an open stream resets the back-off.
      "open",
      // Batch 4 (BUG-35): the error listener drives the reconnect.
      "error",
    ]);
  });

  it("prefixes the EventSource URL with VITE_API_BASE like every API call (Batch 4, F1-5)", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test");
    const live = await loadLive();
    live.onLive("ticket", () => {});
    expect(FakeEventSource.instances[0].url).toBe("https://api.example.test/live");
  });

  it("B-66 (fixed in Batch 7): a cross-origin VITE_API_BASE opens the EventSource with credentials", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test");
    const live = await loadLive();
    live.onLive("ticket", () => {});
    expect(FakeEventSource.instances[0].args).toEqual(["https://api.example.test/live", { withCredentials: true }]);
  });

  it("a same-origin absolute VITE_API_BASE needs no credentials option (B-66)", async () => {
    vi.stubEnv("VITE_API_BASE", window.location.origin);
    const live = await loadLive();
    live.onLive("ticket", () => {});
    expect(FakeEventSource.instances[0].args).toEqual([`${window.location.origin}/live`]);
  });


  it("does nothing when the app runs against the mock adapter", async () => {
    const live = await loadLive({ mode: "mock" });
    const off = live.onLive("notification", () => {});
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(typeof off).toBe("function");
    expect(() => off()).not.toThrow();
  });

  it("does nothing when the browser has no EventSource", async () => {
    const live = await loadLive({ eventSource: undefined });
    const off = live.onLive("notification", () => {});
    expect(typeof off).toBe("function");
    expect(() => off()).not.toThrow();
  });
});

describe("dispatch", () => {
  it("calls only the handlers subscribed to the emitted type", async () => {
    const live = await loadLive();
    const onNotification = vi.fn();
    const onTicket = vi.fn();
    live.onLive("notification", onNotification);
    live.onLive("ticket", onTicket);

    FakeEventSource.instances[0].emit("ticket");
    expect(onTicket).toHaveBeenCalledTimes(1);
    expect(onNotification).not.toHaveBeenCalled();

    FakeEventSource.instances[0].emit("notification");
    expect(onNotification).toHaveBeenCalledTimes(1);
    expect(onTicket).toHaveBeenCalledTimes(1);
  });

  it("calls handlers with no arguments", async () => {
    const live = await loadLive();
    const handler = vi.fn();
    live.onLive("appeal", handler);
    FakeEventSource.instances[0].emit("appeal");
    expect(handler).toHaveBeenCalledWith();
  });

  it("calls every handler for a type in subscription order", async () => {
    const live = await loadLive();
    const order: string[] = [];
    live.onLive("suspension", () => order.push("a"));
    live.onLive("suspension", () => order.push("b"));
    FakeEventSource.instances[0].emit("suspension");
    expect(order).toEqual(["a", "b"]);
  });

  it("isolates a throwing handler so the others still run", async () => {
    const live = await loadLive();
    const after = vi.fn();
    live.onLive("ticket", () => {
      throw new Error("bad subscriber");
    });
    live.onLive("ticket", after);
    expect(() => FakeEventSource.instances[0].emit("ticket")).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("emits with no handlers for a type without throwing", async () => {
    const live = await loadLive();
    live.onLive("ticket", () => {});
    expect(() => FakeEventSource.instances[0].emit("appeal")).not.toThrow();
  });

  it("dedupes the same handler function within a type", async () => {
    const live = await loadLive();
    const handler = vi.fn();
    live.onLive("ticket", handler);
    const offSecond = live.onLive("ticket", handler);
    FakeEventSource.instances[0].emit("ticket");
    expect(handler).toHaveBeenCalledTimes(1);
    offSecond();
    FakeEventSource.instances[0].emit("ticket");
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("unsubscribe", () => {
  it("stops calling the removed handler and keeps the rest", async () => {
    const live = await loadLive();
    const gone = vi.fn();
    const kept = vi.fn();
    const off = live.onLive("notification", gone);
    live.onLive("notification", kept);
    off();
    FakeEventSource.instances[0].emit("notification");
    expect(gone).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it("is idempotent", async () => {
    const live = await loadLive();
    const off = live.onLive("notification", () => {});
    off();
    expect(() => off()).not.toThrow();
  });

  it("leaves the EventSource open after the last subscriber leaves", async () => {
    const live = await loadLive();
    const off = live.onLive("notification", () => {});
    off();
    const source = FakeEventSource.instances[0];
    expect(source.closed).toBe(false);
    live.onLive("ticket", () => {});
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe("after a stream failure or a logout (Batch 4, BUG-35)", () => {
  it("drops a CLOSED EventSource and reconnects with backoff (1 s, then 2 s)", async () => {
    vi.useFakeTimers();
    try {
      const live = await loadLive();
      live.onLive("notification", () => {});
      const first = FakeEventSource.instances[0];
      first.fail();
      expect(first.readyState).toBe(FakeEventSource.CLOSED);
      expect(FakeEventSource.instances).toHaveLength(1);
      vi.advanceTimersByTime(999);
      expect(FakeEventSource.instances).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.instances).toHaveLength(2);
      FakeEventSource.instances[1].fail();
      vi.advanceTimersByTime(1999);
      expect(FakeEventSource.instances).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.instances).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an opened stream resets the back-off, so the next outage starts at 1 s again (B-66)", async () => {
    vi.useFakeTimers();
    try {
      const live = await loadLive();
      live.onLive("notification", () => {});
      FakeEventSource.instances[0].fail();
      vi.advanceTimersByTime(1000);
      FakeEventSource.instances[1].fail();
      vi.advanceTimersByTime(2000);
      expect(FakeEventSource.instances).toHaveLength(3);
      // The third stream opens and stays quiet (no event), then drops.
      FakeEventSource.instances[2].emit("open");
      FakeEventSource.instances[2].fail();
      vi.advanceTimersByTime(999);
      expect(FakeEventSource.instances).toHaveLength(3);
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.instances).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-checks the session after repeated closed streams, and a 401 then ends the reconnect loop (B-66)", async () => {
    vi.useFakeTimers();
    try {
      const live = await loadLive();
      // ApiError from the mocked @/api: the store's instanceof check must match.
      const { api, ApiError } = await import("@/api");
      const { AUTH_CHECK_AFTER_FAILURES } = live;
      vi.mocked(api.getMe).mockRejectedValue(new ApiError(401, "Unauthorized"));
      live.onLive("notification", () => {});
      for (let i = 0; i < AUTH_CHECK_AFTER_FAILURES - 1; i += 1) {
        FakeEventSource.instances.at(-1)!.fail();
        await vi.advanceTimersByTimeAsync(RECONNECT_CAP);
      }
      expect(api.getMe).not.toHaveBeenCalled();
      FakeEventSource.instances.at(-1)!.fail();
      expect(api.getMe).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(0);
      const { useAuthStore } = await import("@/stores/auth");
      expect(useAuthStore.getState().status).toBe("unauthenticated");
      const opened = FakeEventSource.instances.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeEventSource.instances).toHaveLength(opened);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes the stream on openplace:unauthorized and re-opens it once the session is confirmed", async () => {
    const live = await loadLive();
    // The auth store re-checks /me on the same event; keep that check in flight.
    const { api } = await import("@/api");
    vi.mocked(api.getMe).mockReturnValue(pending());
    live.onLive("notification", () => {});
    const first = FakeEventSource.instances[0];
    window.dispatchEvent(new CustomEvent("openplace:unauthorized"));
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    live.setLiveSession(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1].closed).toBe(false);
  });

  it("still dispatches to subscribers registered before a failure once the new stream delivers", async () => {
    vi.useFakeTimers();
    try {
      const live = await loadLive();
      const handler = vi.fn();
      live.onLive("ticket", handler);
      FakeEventSource.instances[0].fail();
      vi.advanceTimersByTime(1000);
      FakeEventSource.instances[1].emit("ticket");
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  
  it("closes the stream on logout (auth store no longer authenticated) and schedules no reconnect", async () => {
    vi.useFakeTimers();
    try {
      const live = await loadLive();
      live.onLive("notification", () => {});
      const { useAuthStore } = await import("@/stores/auth");
      useAuthStore.setState({ user: null, status: "unauthenticated" });
      expect(FakeEventSource.instances[0].closed).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(FakeEventSource.instances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
  
  it("opens the stream only once the session is authenticated", async () => {
    const live = await loadLive({ authenticated: false });
    live.onLive("notification", () => {});
    expect(FakeEventSource.instances).toHaveLength(0);
    const { useAuthStore } = await import("@/stores/auth");
    useAuthStore.setState({ status: "authenticated" });
    expect(FakeEventSource.instances).toHaveLength(1);
  });

});
