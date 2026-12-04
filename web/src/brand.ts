/**
 * The site's name, shown in the UI and the page title. Set at build time:
 * `npm run build:vibeplace` (mode "vibeplace", .env.vibeplace) builds the
 * vibeplace.art alpha; every other build keeps the openplace name.
 * index.html gets the same name from vite.config.ts (brandHtml).
 */
export const BRAND_NAME: string = import.meta.env.VITE_BRAND_NAME?.trim() || "openplace";

/** The logo and favicon (a file in public/). Same build-time rule as the name. */
export const BRAND_LOGO: string = import.meta.env.VITE_BRAND_LOGO?.trim() || "/logo-512x512.png";
