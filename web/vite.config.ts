import { readFileSync } from "node:fs"
import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { minifyTemplateOverlay, overlayBuildId, preloadFonts, preloadMapRoute, vendorChunk } from "./vite-plugins"

// https://vite.dev/config/
/** Pins the template overlay URL (audit BUG-59); content-derived (audit P-25). */
const BUILD_ID = overlayBuildId(readFileSync(path.resolve(__dirname, "public/template-overlay.js")));

/** The site name and logo in index.html (__BRAND_NAME__, __BRAND_LOGO__); same rule as src/brand.ts. */
function brandHtml(brand: string, logo: string): Plugin {
  return {
    name: "brand-html",
    transformIndexHtml: (html) => html.replaceAll("__BRAND_NAME__", brand).replaceAll("__BRAND_LOGO__", logo),
  }
}

export default defineConfig(({ mode }) => ({
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  // BrowserRouter + clean URLs need an absolute base (nested routes like
  // /admin/mods/reports-leaderboard must resolve /assets/* on hard refresh).
  base: '/',
  plugins: [
    react(),
    minifyTemplateOverlay(),
    preloadMapRoute(),
    preloadFonts(),
    brandHtml(
      loadEnv(mode, process.cwd(), "VITE_").VITE_BRAND_NAME?.trim() || "openplace",
      loadEnv(mode, process.cwd(), "VITE_").VITE_BRAND_LOGO?.trim() || "/logo-512x512.png",
    ),
  ],
  server: {
    port: 3000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Stable vendor chunks (React + router, MapLibre, d3-delaunay) stay
        // cached across deploys instead of re-downloading with every entry
        // or map-chunk hash change (audit P-24).
        manualChunks: vendorChunk,
      },
    },
  },
}));
