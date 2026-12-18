/**
 * The one strict fake for the `api` adapter (audit T-17).
 *
 * Every `OpenplaceApi` method is a lazily created `vi.fn`. A method the test
 * did not stub records the call and answers with a rejected promise, like a
 * failed request, so the page takes its error path instead of hanging. The
 * shared `afterEach` in `src/test/setup.ts` then fails the test and names
 * every unexpected call. The two synchronous URL builders keep the real
 * client's output, because they have no side effect.
 *
 * A test that wants a request to stay in flight says so explicitly:
 *   mockApi.getMe.mockReturnValue(pending());
 *
 * Usage (the factory MUST live in the test file — vi.mock is hoisted):
 *   vi.mock("@/api", async () => {
 *     const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
 *     const { createApiMock } = await import("../helpers/api-fake");
 *     return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
 *   });
 */
import { vi, type Mock } from "vitest";
import type { OpenplaceApi } from "@/api/interface";
import { createRealClient } from "@/api/client";

export type ApiMock = { [K in keyof OpenplaceApi]: Mock<OpenplaceApi[K]> };

export interface ApiMockOptions {
  /**
   * What an unstubbed method does. "throw" (the default and only policy):
   * record the call, answer with a rejected promise and fail the test in the
   * shared afterEach of setup.ts.
   */
  onUnexpected?: "throw";
}

export class UnexpectedApiCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnexpectedApiCallError";
  }
}

/** The real client doubles as the list of method names and the URL builders. */
const REAL_CLIENT = createRealClient();
const METHOD_NAMES = new Set(Object.keys(REAL_CLIENT));
const URL_BUILDERS = new Set<string>(["moderationLogImageUrl", "batchPreviewUrl", "allianceImageUrl", "galleryImageUrl", "showcaseImageUrl"]);

/*
 * The log lives on globalThis: vi.resetModules() can load this module twice
 * in one file, and setup.ts must see calls recorded by either copy.
 */
const LOG_KEY = Symbol.for("openplace.test.unexpectedApiCalls");

function unexpectedLog(): string[] {
  const holder = globalThis as unknown as Record<symbol, string[] | undefined>;
  holder[LOG_KEY] ??= [];
  return holder[LOG_KEY];
}

function describeArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      try {
        const text = JSON.stringify(arg);
        return text === undefined ? String(arg) : text.length > 60 ? `${text.slice(0, 57)}...` : text;
      } catch {
        return String(arg);
      }
    })
    .join(", ");
}

/** Returns and clears the unexpected calls recorded since the last check. */
export function takeUnexpectedApiCalls(): string[] {
  const log = unexpectedLog();
  return log.splice(0, log.length);
}

/** A promise that never settles — for a request a test keeps in flight. */
export function pending<T = never>(): Promise<T> {
  return new Promise<T>(() => {});
}

const registries = new WeakMap<object, Map<string, Mock>>();

export function createApiMock(_options: ApiMockOptions = { onUnexpected: "throw" }): ApiMock {
  const fns = new Map<string, Mock>();

  const defaultImpl = (name: string) => {
    if (URL_BUILDERS.has(name)) {
      const real = REAL_CLIENT[name as keyof OpenplaceApi] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => real(...args);
    }
    // The app asks for the palette when it opens; a test that does not care
    // keeps the built-in colours, as a server without the route does.
    if (name === "getPalette") return () => Promise.reject(new Error("no palette in this test"));
    // The map asks for the public headquarters when it opens; a test that
    // does not care gets none.
    if (name === "getAllianceHqs") return () => Promise.resolve([]);
    // Every alliance name asks for the level 10 crests; a test that does not
    // care gets none.
    if (name === "getTopAlliances") return () => Promise.resolve({ alliances: [] });
    // Group B: the map asks for the template polls when it opens; a test
    // that does not care gets none.
    if (name === "getEventPolls") {
      return () => Promise.resolve({ polls: [], voteBlock: null, rules: { minAccountAgeHours: 24, minPixels: 100 } });
    }
    return (...args: unknown[]) => {
      const message = `api.${name}(${describeArgs(args)}) was called but the test did not stub it`;
      unexpectedLog().push(message);
      return Promise.reject(new UnexpectedApiCallError(message));
    };
  };

  const proxy = new Proxy({} as ApiMock, {
    get(_target, prop) {
      if (typeof prop !== "string" || !METHOD_NAMES.has(prop)) return undefined;
      let fn = fns.get(prop);
      if (!fn) {
        fn = vi.fn(defaultImpl(prop)) as Mock;
        fns.set(prop, fn);
      }
      return fn;
    },
    has(_target, prop) {
      return typeof prop === "string" && METHOD_NAMES.has(prop);
    },
  });
  registries.set(proxy, fns);
  return proxy;
}

/** Clears every call log and restores the strict default of every method. */
export function resetApiMock(api: object): void {
  for (const fn of registries.get(api)?.values() ?? []) fn.mockReset();
}
