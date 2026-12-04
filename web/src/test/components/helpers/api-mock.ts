/**
 * The `api` fake for the component tests: one shared instance of the strict
 * fake (../../helpers/api-fake.ts). A method a test did not stub fails the
 * test (audit T-17). Tests stub what they need.
 *
 * Usage (the factory MUST live in the test file — vi.mock is hoisted):
 *   vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
 */
import * as types from "@/api/types";
import { createApiMock, resetApiMock as resetStrictApiMock, type ApiMock } from "../../helpers/api-fake";

export const apiMock: ApiMock = createApiMock({ onUnexpected: "throw" });

/** Reset call history and restore the strict default on every method. */
export function resetApiMock(): void {
  resetStrictApiMock(apiMock);
}

/** Module shape returned to `vi.mock("@/api", ...)`. */
export function apiModule() {
  return { ...types, API_MODE: "real" as const, api: apiMock };
}

/** A promise whose settlement the test controls. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
