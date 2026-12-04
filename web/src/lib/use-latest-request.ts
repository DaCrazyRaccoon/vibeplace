/**
 * "Latest request wins" (audit S-22, B-39): pages refetch while the old
 * answer can still be on its way. Only the newest request of one hook may
 * write state; an older answer that lands later is dropped. Before Batch 7
 * six pages hand-wrote this sequence check and three panels missed it.
 *
 *   const latest = useLatestRequest();
 *   latest.run(api.getAppeals(filter), setAppeals, () => setFailed(true));
 */
import { useMemo, useRef } from "react";

export interface LatestRequest {
  /**
   * Starts a new generation and returns its check: true until the next
   * `begin`, `run` or `cancel` of this hook.
   */
  begin(): () => boolean;
  /** Makes every running request of this hook stale. */
  cancel(): void;
  /** Runs `request` as the newest one: the callbacks fire only while it still is. */
  run<T>(request: Promise<T>, onSuccess: (value: T) => void, onError?: (error: unknown) => void): void;
}

export function useLatestRequest(): LatestRequest {
  const seqRef = useRef(0);
  return useMemo<LatestRequest>(() => {
    const begin = () => {
      const seq = ++seqRef.current;
      return () => seq === seqRef.current;
    };
    return {
      begin,
      cancel: () => {
        seqRef.current += 1;
      },
      run: (request, onSuccess, onError) => {
        const isCurrent = begin();
        // Same shape as the hand-written copies: .then(...).catch(...).
        request
          .then((value) => {
            if (isCurrent()) onSuccess(value);
          })
          .catch((error: unknown) => {
            if (isCurrent()) onError?.(error);
          });
      },
    };
  }, []);
}
