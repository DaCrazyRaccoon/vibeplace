import "@testing-library/jest-dom/vitest";
import { afterEach, expect, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { takeUnexpectedApiCalls } from "./helpers/api-fake";

const actWarnings = installActWarningGuard();

/**
 * Nothing a test changes may leak into the next one (audit T-25): the DOM,
 * fake timers, stubbed globals and env variables, spies, the app's zustand
 * stores, the live palette and local storage are reset after every test. A test that called
 * an api method it did not stub fails here (audit T-17, helpers/api-fake.ts),
 * and so does a test that let React log an act(...) warning (audit T-24).
 *
 * Vitest runs afterEach hooks in reverse order, so a test file's own
 * afterEach runs BEFORE this one, while the components are still mounted:
 * it must not change store state (this hook resets the stores after the
 * unmount).
 */
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await resetAppStores();
  try {
    window.localStorage.clear();
  } catch {
    /* jsdom storage unavailable */
  }
  const unexpected = takeUnexpectedApiCalls();
  const outsideAct = [...new Set(actWarnings.messages.splice(0))];
  if (unexpected.length > 0) {
    throw new Error(`Unexpected API call(s) in this test:\n  ${unexpected.join("\n  ")}`);
  }
  if (outsideAct.length > 0) {
    throw new Error(
      "React state update(s) outside act(...) (audit T-24). Await the settled UI " +
        "(findBy…, waitFor, await user.click) before the test ends; flush with " +
        `await act(async () => {}) only when nothing on screen changes:\n  ${outsideAct.join("\n  ")}`,
    );
  }
});

interface ActWarningLog {
  /** Console objects that already carry the guard. */
  consoles: WeakSet<Console>;
  /** One line per warning: the test that logged it, then React's first line. */
  messages: string[];
}

/**
 * Records React's "... was not wrapped in act(...)" warnings (audit T-24).
 * The original console.error still prints every message, and any other
 * console.error text is not recorded. setup.ts runs again for every test
 * file, so the log lives on globalThis and each console object is wrapped
 * only once.
 */
function installActWarningGuard(): ActWarningLog {
  const key = Symbol.for("openplace.test.actWarnings");
  const holder = globalThis as unknown as Record<symbol, ActWarningLog | undefined>;
  const log = (holder[key] ??= { consoles: new WeakSet<Console>(), messages: [] });
  if (!log.consoles.has(console)) {
    log.consoles.add(console);
    const original = console.error;
    console.error = (...args: unknown[]) => {
      const [format] = args;
      if (typeof format === "string" && format.includes("not wrapped in act(")) {
        const rest = args.slice(1);
        const text = format.replace(/%s/g, () => String(rest.shift())).split("\n")[0];
        log.messages.push(`${expect.getState().currentTestName ?? "(outside a test)"}: ${text}`);
      }
      original.apply(console, args);
    };
  }
  return log;
}

/**
 * Put the auth and map-UI stores back to their initial state. The imports
 * are dynamic on purpose: a static import here would load the stores (and
 * `@/api`) before a test file registers its `vi.mock("@/api")`, so the mock
 * would never apply. After the test, import() returns the instance the test
 * file used.
 */
async function resetAppStores(): Promise<void> {
  const [{ useAuthStore }, { useMapUi }, { useClashTeam }] = await Promise.all([
    import("@/stores/auth"),
    import("@/components/map/map-ui-store"),
    import("@/stores/clash-team"),
  ]);
  useClashTeam.setState(useClashTeam.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useMapUi.setState(useMapUi.getInitialState(), true);
  const [{ resetTemplatesForTests }, { resetAnalysisForTests }] = await Promise.all([
    import("@/templates/store"),
    import("@/templates/analysis"),
  ]);
  resetTemplatesForTests();
  resetAnalysisForTests();
  // The palette is module state: a custom palette or bought colours of one
  // test must not reach the next (its cached copy goes with local storage).
  const { resetPalette, setOwnedColors } = await import("@/game/palette");
  resetPalette();
  setOwnedColors([]);
}

// jsdom lacks matchMedia and ResizeObserver, which the theme engine and map chrome touch.
if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (!("ResizeObserver" in window)) {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}
