// @vitest-environment node
/**
 * Audit B-48: a plain `vite build` (mode "production") must talk to the
 * real API — one forgotten variable used to ship the in-browser mock world
 * to players. `npm run dev` (mode "development") keeps the mock. The rule
 * lives in the committed `app/.env.production`; this test reads it through
 * Vite's own env loader, exactly as the build does.
 */
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "vite";

const APP_DIR = fileURLToPath(new URL("../../..", import.meta.url));

describe("build mode default (audit B-48)", () => {
  // vitest.config.ts puts VITE_API_MODE into process.env, and a shell
  // variable always wins over the env files: hide it for these checks.
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.VITE_API_MODE;
    delete process.env.VITE_API_MODE;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.VITE_API_MODE;
    else process.env.VITE_API_MODE = saved;
  });

  it("a production build defaults to the real API", () => {
    expect(loadEnv("production", APP_DIR, "VITE_").VITE_API_MODE).toBe("real");
  });

  it("the development server keeps the in-browser mock", () => {
    expect(loadEnv("development", APP_DIR, "VITE_").VITE_API_MODE).toBeUndefined();
  });

  it("a variable set in the shell still wins (demo builds)", () => {
    process.env.VITE_API_MODE = "mock";
    expect(loadEnv("production", APP_DIR, "VITE_").VITE_API_MODE).toBe("mock");
  });
});
