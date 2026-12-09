import { envNumber } from "./env.js";

// The minimums guard the values the level formula divides by (audit B2-36).
export const LEVEL_BASE_PIXEL = envNumber("LEVEL_BASE_PIXEL", 30, 1);
export const LEVEL_EXPONENT = envNumber("LEVEL_EXPONENT", 0.65, 0.01);
export const LEVEL_UP_DROPLETS_REWARD = envNumber("LEVEL_UP_DROPLETS_REWARD", 500, 0);
export const LEVEL_UP_MAX_CHARGES_REWARD = envNumber("LEVEL_UP_MAX_CHARGES_REWARD", 2, 0);
export const PAINTED_DROPLETS_REWARD = envNumber("PAINTED_DROPLETS_REWARD", 1, 0);

// World geometry (audit S16): one definition, imported everywhere. region.ts
// used to import TILE_SIZE from services/pixel.ts, which imports region.ts
// back — an import cycle that broke as soon as pixel.ts gained a module-level
// service instance.
export const TILE_SIZE = 1000;
export const TILE_COUNT = 2048;

// Paint request limits (audit D22/D23). The per-user cap is the player's
// charge budget (services/pixel.ts); this is the absolute ceiling.
export const MAX_PIXELS_PER_REQUEST = envNumber("MAX_PIXELS_PER_REQUEST", 10_000, 1);
/** Largest colour id there can be; which ids exist is the live palette (utils/colors.ts). */
export { MAX_COLOR_ID } from "../utils/colors.js";
