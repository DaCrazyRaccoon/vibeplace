/**
 * Live updates — a single EventSource on GET /live shared by the whole
 * app. The server pushes tiny signals ("notification", "ticket",
 * "appeal", "suspension"); subscribers refetch through the normal api
 * client, so this file carries no payloads.
 *
 * Lifecycle (audit BUG-35 / F1-4): the stream opens only once the session
 * is authenticated (the auth store calls setLiveSession), closes on logout
 * and on a 401 broadcast, and is re-opened with backoff when the browser
 * gives up on it (readyState CLOSED). Mock mode has no server to stream
 * from — subscriptions become no-ops.
 *
 * Audit B-66: the back-off resets when a stream opens; after a few closed
 * streams in a row (a 401 on /live looks the same to EventSource) the auth
 * store re-checks the session; a cross-origin API base sends the cookie.
 */
import { API_MODE } from "@/api";
import { API_BASE } from "@/api/base";
import { useAuthStore } from "@/stores/auth";

export type LiveEvent = "notification" | "ticket" | "discord-ticket" | "appeal" | "suspension" | "botflag" | "friends" | "alliance-chat" | "alliance-template" | "link" | "link-request" | "maintenance" | "cooldown";

const LIVE_EVENTS: LiveEvent[] = ["notification", "ticket", "discord-ticket", "appeal", "suspension", "botflag", "friends", "alliance-chat", "alliance-template", "link", "link-request", "maintenance", "cooldown"];
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;
/** Closed streams in a row before the session is re-checked (audit B-66). */
export const AUTH_CHECK_AFTER_FAILURES = 3;

const handlers = new Map<LiveEvent, Set<() => void>>();
let source: EventSource | null = null;
let authenticated = false;
let reconnectTimer = 0;
let reconnectAttempt = 0;
let consecutiveFailures = 0;

function hasHandlers(): boolean {
  for (const set of handlers.values()) if (set.size > 0) return true;
  return false;
}

function dispatch(type: LiveEvent): void {
  for (const handler of handlers.get(type) ?? []) {
    try {
      handler();
    } catch {
      /* one bad subscriber must not break the rest */
    }
  }
}

/** A cross-origin API base needs credentials, or the session cookie stays home (audit B-66). */
function isCrossOriginBase(): boolean {
  if (!API_BASE) return false;
  try {
    return new URL(API_BASE, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function connect(): void {
  if (API_MODE !== "real" || source !== null || !authenticated || typeof EventSource === "undefined") return;
  const url = `${API_BASE}/live`;
  const stream = isCrossOriginBase() ? new EventSource(url, { withCredentials: true }) : new EventSource(url);
  source = stream;
  for (const type of LIVE_EVENTS) {
    stream.addEventListener(type, () => {
      reconnectAttempt = 0;
      dispatch(type);
    });
  }
  // A stream that opens is healthy again: a quiet stream must not keep the
  // long delay of an old outage (audit B-66).
  stream.addEventListener("open", () => {
    reconnectAttempt = 0;
    consecutiveFailures = 0;
  });
  stream.addEventListener("error", () => {
    // While CONNECTING the browser retries on its own; CLOSED means it gave
    // up (e.g. a non-200 answer) and the stream would stay dead for good.
    if (stream.readyState !== EventSource.CLOSED) return;
    if (source === stream) source = null;
    consecutiveFailures += 1;
    // EventSource hides the status code, so repeated failures may be a 401:
    // let the auth store re-check /me. A dead session then closes the
    // stream through the store subscription below (audit B-66).
    if (consecutiveFailures % AUTH_CHECK_AFTER_FAILURES === 0) {
      void useAuthStore.getState().refresh();
    }
    scheduleReconnect();
  });
}

function disconnect(): void {
  if (reconnectTimer !== 0) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = 0;
  }
  reconnectAttempt = 0;
  consecutiveFailures = 0;
  if (source !== null) {
    source.close();
    source = null;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer !== 0 || !authenticated || !hasHandlers()) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempt, RECONNECT_MAX_MS);
  reconnectAttempt += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = 0;
    connect();
  }, delay);
}

/**
 * Called by the auth store whenever the session state changes. `true`
 * opens the stream (if anyone listens), `false` closes it.
 */
export function setLiveSession(isAuthenticated: boolean): void {
  authenticated = isAuthenticated;
  if (isAuthenticated) {
    if (hasHandlers()) connect();
  } else {
    disconnect();
  }
}

/**
 * Subscribe to a live signal; returns the unsubscribe function. Call from
 * a React effect: `useEffect(() => onLive("ticket", reload), [reload])`.
 * Subscribing before the session resolves is fine: the stream opens once
 * the session is authenticated.
 */
export function onLive(event: LiveEvent, handler: () => void): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set();
    handlers.set(event, set);
  }
  set.add(handler);
  connect();
  return () => {
    set.delete(handler);
  };
}

// The stream follows the session: open while authenticated, closed
// otherwise (logout, expiry).
useAuthStore.subscribe((state) => setLiveSession(state.status === "authenticated"));
setLiveSession(useAuthStore.getState().status === "authenticated");

// A 401 on any API call means the cookie session is gone: drop the stream.
// The auth store re-checks /me and re-opens it when the session is alive.
if (typeof window !== "undefined") {
  window.addEventListener("openplace:unauthorized", () => setLiveSession(false));
}
