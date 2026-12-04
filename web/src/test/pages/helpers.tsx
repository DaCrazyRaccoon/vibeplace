/* eslint-disable react-refresh/only-export-components -- test helper module, not a component file */
/**
 * Shared harness for the non-admin page tests (area TF5).
 *
 * - `createMockApi()` builds the strict fake of the `OpenplaceApi` surface
 *   (../helpers/api-fake.ts): a method the test did not stub fails the test.
 *   Stub a request that must stay in flight with `pending()`.
 * - `liveRegistry` replaces `@/lib/live` so tests can emit SSE signals.
 * - `renderAt()` mounts a page inside a MemoryRouter with a location probe.
 * - jsdom polyfills for the Radix primitives the pages render.
 *
 * Each test file still declares its own `vi.mock(...)` calls (they are
 * hoisted per file); the factories here only supply the implementations.
 */
import type { ReactElement } from "react";
import { act, render, type RenderResult } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { vi, type Mock } from "vitest";
import type { MeProfile } from "@/api/types";
import type { LiveEvent } from "@/lib/live";
import { createApiMock, resetApiMock, type ApiMock } from "../helpers/api-fake";
import { makeMeProfile } from "../helpers/user";

export { pending } from "../helpers/api-fake";

/* ------------------------------------------------------------------ */
/* jsdom polyfills (Radix Select / Dialog touch these on interaction)  */
/* ------------------------------------------------------------------ */

const proto = Element.prototype as unknown as Record<string, unknown>;
if (typeof proto.hasPointerCapture !== "function") proto.hasPointerCapture = () => false;
if (typeof proto.setPointerCapture !== "function") proto.setPointerCapture = () => {};
if (typeof proto.releasePointerCapture !== "function") proto.releasePointerCapture = () => {};
if (typeof proto.scrollIntoView !== "function") proto.scrollIntoView = () => {};

/* ------------------------------------------------------------------ */
/* API fake                                                            */
/* ------------------------------------------------------------------ */

export type MockApi = ApiMock;

/** The strict fake (../helpers/api-fake.ts): an unstubbed call fails the test. */
export function createMockApi(): MockApi {
  return createApiMock({ onUnexpected: "throw" });
}

/** Reset every method back to the strict default and clear its call log. */
export function resetMockApi(api: MockApi): void {
  resetApiMock(api);
}

/* ------------------------------------------------------------------ */
/* Live (SSE) fake                                                     */
/* ------------------------------------------------------------------ */

const liveHandlers = new Map<LiveEvent, Set<() => void>>();

export const onLiveMock = vi.fn((event: LiveEvent, handler: () => void): (() => void) => {
  let set = liveHandlers.get(event);
  if (!set) {
    set = new Set();
    liveHandlers.set(event, set);
  }
  set.add(handler);
  return () => {
    set.delete(handler);
  };
});

/**
 * Fire every handler subscribed to `event` (synchronously, like the real
 * bus), inside `act` so the resulting React updates are flushed.
 */
export function emitLive(event: LiveEvent): void {
  act(() => {
    for (const handler of [...(liveHandlers.get(event) ?? [])]) handler();
  });
}

export function liveHandlerCount(event: LiveEvent): number {
  return liveHandlers.get(event)?.size ?? 0;
}

export function resetLive(): void {
  liveHandlers.clear();
  onLiveMock.mockClear();
}

/* ------------------------------------------------------------------ */
/* Router helpers                                                      */
/* ------------------------------------------------------------------ */

export function LocationProbe() {
  const location = useLocation();
  // A plain span: <output> carries an implicit "status" role that would
  // collide with the pages' LoadingState (role="status") in role queries.
  return (
    <span data-testid="location">
      {location.pathname}
      {location.search}
    </span>
  );
}

/** Mount `ui` at `path` with a probe that prints the current pathname+search. */
export function renderAt(ui: ReactElement, path = "/"): RenderResult {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              {ui}
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

export function makeUser(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeMeProfile({ emailVerified: false, name: "raccoon", droplets: 1000, ...overrides });
}

/* ------------------------------------------------------------------ */
/* Browser stubs                                                       */
/* ------------------------------------------------------------------ */

/** Replace `window.location` with a plain object; returns a restore function. */
export function stubLocation(): { fake: { href: string; reload: Mock }; restore: () => void } {
  const original = Object.getOwnPropertyDescriptor(window, "location");
  const fake = { href: "http://localhost/", reload: vi.fn() };
  Object.defineProperty(window, "location", { value: fake, configurable: true, writable: true });
  return {
    fake,
    restore: () => {
      if (original) Object.defineProperty(window, "location", original);
      else delete (window as unknown as Record<string, unknown>).location;
    },
  };
}

/** Install a fake `navigator.clipboard.writeText`; returns a restore function. */
export function stubClipboard(writeText: Mock): () => void {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return () => {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
  };
}

/** Build an `ApiError`-shaped rejection without importing the mocked module. */
export function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
