/**
 * Trailing-edge debounce for live signals: several SSE events inside
 * `waitMs` trigger one refetch (audit P24/F5-5). `cancel()` drops a pending
 * call (effect cleanup).
 */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number): ((...args: A) => void) & { cancel(): void } {
  let timer: number | null = null;
  const wrapped = (...args: A) => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  wrapped.cancel = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

/** Debounce window for live refetches. */
export const LIVE_REFETCH_DEBOUNCE_MS = 250;
