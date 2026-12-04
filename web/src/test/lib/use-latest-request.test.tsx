/**
 * useLatestRequest (audit S-22, B-39): only the newest request writes.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useLatestRequest } from "@/lib/use-latest-request";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useLatestRequest", () => {
  it("keeps the same object across renders", () => {
    const { result, rerender } = renderHook(() => useLatestRequest());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("drops an older answer that lands after a newer one", async () => {
    const { result } = renderHook(() => useLatestRequest());
    const older = deferred<string>();
    const newer = deferred<string>();
    const onSuccess = vi.fn();
    result.current.run(older.promise, onSuccess);
    result.current.run(newer.promise, onSuccess);
    await act(async () => newer.resolve("new"));
    await act(async () => older.resolve("old"));
    expect(onSuccess.mock.calls).toEqual([["new"]]);
  });

  it("reports only the newest failure", async () => {
    const { result } = renderHook(() => useLatestRequest());
    const older = deferred<string>();
    const newer = deferred<string>();
    const onError = vi.fn();
    result.current.run(older.promise, () => {}, onError);
    result.current.run(newer.promise, () => {}, onError);
    await act(async () => older.reject(new Error("old")));
    expect(onError).not.toHaveBeenCalled();
    await act(async () => newer.reject(new Error("new")));
    expect(onError).toHaveBeenCalledWith(new Error("new"));
  });

  it("cancel() makes a running request stale", async () => {
    const { result } = renderHook(() => useLatestRequest());
    const request = deferred<number>();
    const onSuccess = vi.fn();
    result.current.run(request.promise, onSuccess);
    result.current.cancel();
    await act(async () => request.resolve(1));
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("begin() returns a check that turns false on the next request", () => {
    const { result } = renderHook(() => useLatestRequest());
    const first = result.current.begin();
    expect(first()).toBe(true);
    const second = result.current.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
});
