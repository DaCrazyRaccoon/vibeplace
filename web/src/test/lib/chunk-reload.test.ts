/**
 * Deploy safety (audit B-49): a missing chunk after a deploy reloads the
 * page once per browser session; a second failure does not loop.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CHUNK_RELOAD_KEY,
  installChunkReload,
  isChunkLoadError,
  reloadOnceForMissingChunk,
} from "@/lib/chunk-reload";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, String(value)),
  };
}

/** A window stand-in with its own event target, storage and location. */
function fakeWindow(storage: Storage | (() => never)) {
  const target = new EventTarget();
  const reload = vi.fn();
  const win = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    location: { reload },
    get sessionStorage(): Storage {
      if (typeof storage === "function") return storage();
      return storage;
    },
  } as unknown as Window;
  return { win, reload };
}

function preloadError(): Event {
  return new Event("vite:preloadError", { cancelable: true });
}

describe("reloadOnceForMissingChunk", () => {
  it("reloads once, marks the session and stops Vite from rethrowing", () => {
    const storage = memoryStorage();
    const { win, reload } = fakeWindow(storage);
    const event = preloadError();
    expect(reloadOnceForMissingChunk(event, win)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(storage.getItem(CHUNK_RELOAD_KEY)).toBe("1");
  });

  it("does not reload a second time in the same session (no reload loop)", () => {
    const storage = memoryStorage();
    storage.setItem(CHUNK_RELOAD_KEY, "1");
    const { win, reload } = fakeWindow(storage);
    const event = preloadError();
    expect(reloadOnceForMissingChunk(event, win)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    // Vite rethrows, so the error boundary shows its reload screen.
    expect(event.defaultPrevented).toBe(false);
  });

  it("never reloads when sessionStorage is blocked (it could not remember the attempt)", () => {
    const { win, reload } = fakeWindow(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(reloadOnceForMissingChunk(preloadError(), win)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("never reloads when the flag cannot be written", () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const { win, reload } = fakeWindow(storage);
    expect(reloadOnceForMissingChunk(preloadError(), win)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("installChunkReload", () => {
  it("listens for vite:preloadError until uninstalled", () => {
    const storage = memoryStorage();
    const { win, reload } = fakeWindow(storage);
    const uninstall = installChunkReload(win);
    win.dispatchEvent(preloadError());
    expect(reload).toHaveBeenCalledTimes(1);
    uninstall();
    storage.clear();
    win.dispatchEvent(preloadError());
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("isChunkLoadError", () => {
  it.each([
    "Failed to fetch dynamically imported module: https://openplace.live/assets/StorePage-abc.js",
    "Importing a module script failed.",
    "error loading dynamically imported module",
    "Unable to preload CSS for /assets/MapPage-abc.css",
  ])("recognises %s", (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it("ignores ordinary render errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
