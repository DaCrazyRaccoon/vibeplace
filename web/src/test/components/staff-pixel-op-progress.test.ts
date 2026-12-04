import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POLL_MS,
  TRACK_TIMEOUT_MS,
  trackPixelOpProgress,
  withPixelOpProgress,
} from "@/components/staff/pixel-op-progress";
import { translate } from "@/i18n";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

// The shared toast fake plus `info` for the neutral timeout message (audit B-45).
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => {
  const { toastMock: shared } = await import("./helpers/ui-mocks");
  return { toast: Object.assign(shared, { info: toastInfo }), Toaster: () => null };
});

const UUID = "11111111-2222-4333-8444-555555555555" as const;
const BR = { position: "bottom-right" } as const;

function progressAt(done: number, total: number, finished = false) {
  return { done, total, finished };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetApiMock();
  resetToastMock();
  toastInfo.mockReset();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("trackPixelOpProgress", () => {
  it("opens a sticky 0 % loading toast and polls every POLL_MS (750–1000 ms, audit B-45)", async () => {
    expect(POLL_MS).toBeGreaterThanOrEqual(750);
    expect(POLL_MS).toBeLessThanOrEqual(1000);
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(5, 10));
    trackPixelOpProgress("Erasing pixels", "op-1", "done!");
    expect(toastMock.loading).toHaveBeenCalledWith("Erasing pixels: 0%", {
      ...BR,
      duration: Number.POSITIVE_INFINITY,
    });
    expect(apiMock.getPixelOpProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(apiMock.getPixelOpProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledWith("op-1");
    expect(toastMock.loading).toHaveBeenLastCalledWith("Erasing pixels: 50%", { id: "toast-1", ...BR });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(2);
  });

  it("keeps one poll in flight: a slow answer delays the next poll (audit B-45)", async () => {
    const slow = deferred<ReturnType<typeof progressAt>>();
    apiMock.getPixelOpProgress.mockReturnValueOnce(slow.promise).mockResolvedValue(progressAt(5, 10));
    trackPixelOpProgress("Erasing pixels", "op-1", "done!");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS * 10);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(1);
    slow.resolve(progressAt(1, 10));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(2);
  });

  it("rounds the percentage and caps it at 100", async () => {
    apiMock.getPixelOpProgress.mockResolvedValueOnce(progressAt(7, 9)).mockResolvedValueOnce(progressAt(12, 10));
    trackPixelOpProgress("Erasing pixels", "op-1", "done!");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.loading).toHaveBeenLastCalledWith("Erasing pixels: 78%", { id: "toast-1", ...BR });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.loading).toHaveBeenLastCalledWith("Erasing pixels: 100%", { id: "toast-1", ...BR });
  });

  it("turns into the success toast and stops polling once finished", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(10, 10, true));
    trackPixelOpProgress("Erasing pixels", "op-1", "All erased.");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.success).toHaveBeenCalledWith("All erased.", { id: "toast-1", ...BR, duration: 5000 });
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(1);
  });

  it("keeps a 0/0 record pending for the first 10 s, then treats it as a no-op", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(0, 0));
    trackPixelOpProgress("Erasing pixels", "op-1", "Nothing to do.");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS + 1);
    expect(toastMock.success).toHaveBeenCalledWith("Nothing to do.", { id: "toast-1", ...BR, duration: 5000 });
    const polls = apiMock.getPixelOpProgress.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(polls);
  });

  it("after 3 minutes unfinished it shows a neutral 'still running' message, never 'done' (audit B-45)", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(1, 10));
    const onFinished = vi.fn();
    trackPixelOpProgress("Erasing pixels", "op-1", "Done anyway.", onFinished);
    await vi.advanceTimersByTimeAsync(TRACK_TIMEOUT_MS);
    expect(toastInfo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(toastInfo).toHaveBeenCalledWith(translate("pixelops.stillRunning", { label: "Erasing pixels" }), {
      id: "toast-1",
      ...BR,
      duration: 8000,
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    // The op is not done: the caller's "finished" refresh does not run.
    expect(onFinished).not.toHaveBeenCalled();
    const polls = apiMock.getPixelOpProgress.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(polls);
  });

  it("a late 'still running' answer never turns the finished toast back into a spinner (audit B-45)", async () => {
    const onFinished = vi.fn();
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(10, 10, true));
    trackPixelOpProgress("Erasing pixels", "op-1", "All erased.", onFinished);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(onFinished).toHaveBeenCalledTimes(1);
    const loadingCalls = toastMock.loading.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(toastMock.loading).toHaveBeenCalledTimes(loadingCalls);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("ignores polling errors and keeps going", async () => {
    apiMock.getPixelOpProgress
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValueOnce(progressAt(3, 4))
      .mockResolvedValue(progressAt(4, 4, true));
    trackPixelOpProgress("Erasing pixels", "op-1", "ok");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.loading).toHaveBeenLastCalledWith("Erasing pixels: 75%", { id: "toast-1", ...BR });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(toastMock.success).toHaveBeenCalledWith("ok", { id: "toast-1", ...BR, duration: 5000 });
  });

});

describe("withPixelOpProgress", () => {
  it("generates the opId, polls while the operation runs and resolves with the result", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(2, 8));
    const op = deferred<{ restored: number }>();
    const run = vi.fn((opId: string) => {
      expect(opId).toBe(UUID);
      return op.promise;
    });
    const result = withPixelOpProgress("Restoring pixels", run, (r) => `${r.restored} restored`);
    expect(run).toHaveBeenCalledWith(UUID);
    expect(toastMock.loading).toHaveBeenCalledWith("Restoring pixels: 0%", {
      ...BR,
      duration: Number.POSITIVE_INFINITY,
    });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledWith(UUID);
    expect(toastMock.loading).toHaveBeenLastCalledWith("Restoring pixels: 25%", { id: "toast-1", ...BR });
    op.resolve({ restored: 8 });
    await expect(result).resolves.toEqual({ restored: 8 });
    expect(toastMock.success).toHaveBeenCalledWith("8 restored", { id: "toast-1", ...BR, duration: 5000 });
    const polls = apiMock.getPixelOpProgress.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(polls);
  });

  it("a poll answer that lands after the result does not reopen the spinner (audit B-45)", async () => {
    const lateProgress = deferred<ReturnType<typeof progressAt>>();
    apiMock.getPixelOpProgress.mockReturnValueOnce(lateProgress.promise);
    const op = deferred<string>();
    const result = withPixelOpProgress("Restoring pixels", () => op.promise, (s) => s);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(1);
    op.resolve("All restored.");
    await expect(result).resolves.toBe("All restored.");
    expect(toastMock.success).toHaveBeenCalledWith("All restored.", { id: "toast-1", ...BR, duration: 5000 });
    lateProgress.resolve(progressAt(3, 10));
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    // Only the opening 0 % toast: the late 30 % answer was dropped.
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    expect(apiMock.getPixelOpProgress).toHaveBeenCalledTimes(1);
  });

  it("ignores progress records without a total", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(0, 0));
    const op = deferred<number>();
    const result = withPixelOpProgress("Restoring pixels", () => op.promise, (n) => `${n}`);
    await vi.advanceTimersByTimeAsync(1500);
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    op.resolve(1);
    await result;
  });

  it("turns errors into an error toast and resolves null (Error message or String(error))", async () => {
    apiMock.getPixelOpProgress.mockResolvedValue(progressAt(0, 0));
    const first = await withPixelOpProgress("Restoring pixels", () => Promise.reject(new Error("nope")), () => "x");
    expect(first).toBeNull();
    expect(toastMock.error).toHaveBeenCalledWith("nope", { id: "toast-1", ...BR, duration: 6000 });
    const second = await withPixelOpProgress("Restoring pixels", () => Promise.reject("raw"), () => "x");
    expect(second).toBeNull();
    expect(toastMock.error).toHaveBeenLastCalledWith("raw", { id: "toast-1", ...BR, duration: 6000 });
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("swallows polling failures during the run", async () => {
    apiMock.getPixelOpProgress.mockRejectedValue(new Error("blip"));
    const op = deferred<string>();
    const result = withPixelOpProgress("Restoring pixels", () => op.promise, (s) => s);
    await vi.advanceTimersByTimeAsync(1000);
    op.resolve("fine");
    await expect(result).resolves.toBe("fine");
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
