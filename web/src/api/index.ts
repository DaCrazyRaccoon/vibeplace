/**
 * Single adapter boundary. UI code imports `api` from here and NEVER fetches
 * directly. VITE_API_MODE=real (and optionally VITE_API_BASE) talks to a live
 * backend; anything else uses the in-browser mock. `npm run dev` uses the
 * mock; a production build is real by default (app/.env.production, audit B-48).
 *
 * The mock is loaded on demand: in a real-mode build Vite folds the
 * `import.meta.env` literal, so the mock module (and its localStorage seed
 * side effect) never ships (audit P10).
 */
import type { OpenplaceApi } from "./interface";
import { createRealClient } from "./client";

export const API_MODE: "mock" | "real" =
  import.meta.env.VITE_API_MODE === "real" ? "real" : "mock";

export const api: OpenplaceApi =
  import.meta.env.VITE_API_MODE === "real"
    ? createRealClient()
    : (await import("./mock")).createMockClient();

export type { OpenplaceApi } from "./interface";
export * from "./types";
