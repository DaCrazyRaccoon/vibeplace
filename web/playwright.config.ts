/**
 * Playwright end-to-end configuration (area TE1).
 *
 * The suite drives the RUNNING preview stack: the backend on
 * http://localhost:3010 serves the built SPA, MariaDB runs in Docker.
 * There is deliberately no `webServer` block — nothing is started or stopped
 * here. `e2e/global-setup.ts` fails fast with a clear message when GET /
 * does not answer 200 or a seeded account cannot sign in.
 *
 * E2E_BASE_URL may point at another LOCAL stack only: the suite paints
 * pixels, so any other host is refused unless E2E_ALLOW_REMOTE=1
 * (e2e/helpers.ts, assertLocalBaseUrl). Setup: e2e/README.md.
 *
 * Run: cd app && npx playwright test --reporter=line
 */
import { defineConfig } from "@playwright/test";
import { resolveBaseUrl } from "./e2e/helpers";

const CI = !!process.env.CI;

export default defineConfig({
  testDir: "e2e",
  // One live stack, shared accounts and ONE shared canvas: run files one at
  // a time so flows never interleave (a paint in one worker would move the
  // counters another worker asserts on).
  workers: 1,
  fullyParallel: false,
  // CI reports the first failure as a failure; a local run retries once and
  // marks a pass-on-retry as "flaky" (audit T-23).
  retries: CI ? 0 : 1,
  forbidOnly: CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: resolveBaseUrl(),
    trace: CI ? "retain-on-failure" : "on-first-retry",
    viewport: { width: 1280, height: 720 },
    locale: "en-US",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
