/**
 * Prefix of every backend URL: API calls, tile images and the live stream
 * (audit S-15). Empty (the default) = the same origin as the page. The
 * backend sends no CORS headers today, so a cross-origin base does not work
 * without a proxy that adds them.
 */
export const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
