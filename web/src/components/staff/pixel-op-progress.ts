/**
 * Non-blocking progress for staff pixel operations (user wipe/restore, batch
 * restore). The confirm dialog closes immediately; a small bottom-right toast
 * tracks the operation with a live percentage (the backend processes in
 * chunks and exposes counts via /moderator/pixels/progress).
 *
 * Audit B-45: one poll at a time (the next one starts after the previous
 * answer), a `settled` flag so a late answer never turns a finished toast
 * back into a spinner, and a neutral message when tracking times out.
 */
import { toast } from "sonner";
import { api } from "@/api";
import { translate } from "@/i18n";

/** Pause between the answer of one progress poll and the next poll. */
export const POLL_MS = 750;
/** A tracked operation that has not finished by then gets a neutral message. */
export const TRACK_TIMEOUT_MS = 180_000;
/** No progress record after this long = the op had nothing to do. */
const NO_OP_AFTER_MS = 10_000;

/**
 * Track an ALREADY-RUNNING background pixel op (e.g. the wipe a ban kicks
 * off) by polling its opId until it reports finished. Fire-and-forget.
 * `onFinished` runs only when the op really finished (not on a timeout).
 */
export function trackPixelOpProgress(label: string, opId: string, doneMessage: string, onFinished?: () => void): void {
  const toastId = toast.loading(`${label}: 0%`, {
    position: "bottom-right",
    duration: Number.POSITIVE_INFINITY,
  });
  const startedAt = Date.now();
  let settled = false;

  const poll = () => {
    if (settled) return;
    if (Date.now() - startedAt > TRACK_TIMEOUT_MS) {
      // Still running (a big ban wipe can take longer): never claim "done".
      settled = true;
      toast.info(translate("pixelops.stillRunning", { label }), {
        id: toastId,
        position: "bottom-right",
        duration: 8000,
      });
      return;
    }
    api
      .getPixelOpProgress(opId)
      .then(({ done, total, finished }) => {
        if (settled) return;
        // No progress record after 10s = the op had nothing to do (e.g.
        // banning a user with no pixels) — don't leave a 0% toast hanging.
        const noOp = total === 0 && Date.now() - startedAt > NO_OP_AFTER_MS;
        if (finished || noOp) {
          settled = true;
          toast.success(doneMessage, { id: toastId, position: "bottom-right", duration: 5000 });
          onFinished?.();
          return;
        }
        if (total > 0) {
          const pct = Math.min(100, Math.round((done / total) * 100));
          toast.loading(`${label}: ${pct}%`, { id: toastId, position: "bottom-right" });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!settled) window.setTimeout(poll, POLL_MS);
      });
  };
  window.setTimeout(poll, POLL_MS);
}

/**
 * Run a chunked pixel operation with a bottom-right progress toast.
 * `run` receives the generated opId to pass to the api call; on success the
 * toast turns into `doneMessage(result)`, on failure into an error. Errors
 * are NOT rethrown — callers refresh their lists in all cases via `finally`.
 */
export async function withPixelOpProgress<T>(
  label: string,
  run: (opId: string) => Promise<T>,
  doneMessage: (result: T) => string,
): Promise<T | null> {
  const opId = crypto.randomUUID();
  const toastId = toast.loading(`${label}: 0%`, {
    position: "bottom-right",
    duration: Number.POSITIVE_INFINITY,
  });
  let settled = false;
  let timer = 0;
  const poll = () => {
    api
      .getPixelOpProgress(opId)
      .then(({ done, total }) => {
        // A poll answer that lands after the result must not reopen the spinner.
        if (settled || total <= 0) return;
        const pct = Math.min(100, Math.round((done / total) * 100));
        toast.loading(`${label}: ${pct}%`, { id: toastId, position: "bottom-right" });
      })
      .catch(() => {})
      .finally(() => {
        if (!settled) timer = window.setTimeout(poll, POLL_MS);
      });
  };
  timer = window.setTimeout(poll, POLL_MS);
  try {
    const result = await run(opId);
    settled = true;
    toast.success(doneMessage(result), {
      id: toastId,
      position: "bottom-right",
      duration: 5000,
    });
    return result;
  } catch (error) {
    settled = true;
    toast.error(error instanceof Error ? error.message : String(error), {
      id: toastId,
      position: "bottom-right",
      duration: 6000,
    });
    return null;
  } finally {
    settled = true;
    window.clearTimeout(timer);
  }
}
