/**
 * Deploy safety (audit B-49): after a deploy, an open tab (or a cached
 * index.html) can ask for a code chunk that no longer exists. Vite then
 * fires `vite:preloadError`. The page reloads ONCE per browser session to
 * pick up the new build; a second failure in the same session falls through
 * to the error boundary, which offers a manual reload (no reload loop).
 */

/** sessionStorage key: set once the automatic reload has happened. */
export const CHUNK_RELOAD_KEY = "openplace:chunk-reload";

function alreadyReloaded(storage: Storage): boolean | null {
  try {
    return storage.getItem(CHUNK_RELOAD_KEY) === "1";
  } catch {
    return null;
  }
}

/**
 * Handles one `vite:preloadError`. Returns true when it started a reload.
 * Without a working sessionStorage it never reloads: it could not remember
 * the first attempt and might loop.
 */
export function reloadOnceForMissingChunk(event: Event, win: Window = window): boolean {
  let storage: Storage;
  try {
    storage = win.sessionStorage;
  } catch {
    return false;
  }
  if (alreadyReloaded(storage) !== false) return false;
  try {
    storage.setItem(CHUNK_RELOAD_KEY, "1");
  } catch {
    return false;
  }
  // Stop Vite from rethrowing: the page is going away anyway.
  event.preventDefault();
  win.location.reload();
  return true;
}

/** A dynamic-import failure (a missing chunk after a deploy), by browser message. */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    message,
  );
}

export function installChunkReload(win: Window = window): () => void {
  const onPreloadError = (event: Event) => {
    reloadOnceForMissingChunk(event, win);
  };
  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}
