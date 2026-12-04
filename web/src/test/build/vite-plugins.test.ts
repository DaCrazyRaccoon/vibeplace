// @vitest-environment node
/**
 * app/vite-plugins.ts — build helpers of audit P-24, P-25, P-26 and P-50:
 * the vendor chunks, the content-derived overlay build id, and the preload
 * tags of the built index.html. A real build checks the same things in
 * bench/check-bundle-budget.mjs and bench/frontend-size.mjs.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Rollup } from "vite";
import { mapRoutePreloadTags, overlayBuildId, vendorChunk } from "../../../vite-plugins";

const APP = path.resolve(__dirname, "../../..");

function chunk(fileName: string, extra: Partial<Rollup.OutputChunk> = {}): Rollup.OutputChunk {
  return {
    type: "chunk",
    fileName,
    name: fileName.replace(/-.*$/, ""),
    imports: [],
    dynamicImports: [],
    isEntry: false,
    isDynamicEntry: false,
    facadeModuleId: null,
    ...extra,
  } as unknown as Rollup.OutputChunk;
}

function asset(fileName: string, names: string[]): Rollup.OutputAsset {
  return { type: "asset", fileName, names, originalFileNames: [], source: "" } as unknown as Rollup.OutputAsset;
}

function bundleOf(...items: Array<Rollup.OutputChunk | Rollup.OutputAsset>): Rollup.OutputBundle {
  return Object.fromEntries(items.map((item) => [item.fileName, item]));
}

describe("overlayBuildId (audit P-25)", () => {
  it("is the same for the same overlay and changes with it", () => {
    const a = overlayBuildId("// ==UserScript==\nconsole.log(1);");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(overlayBuildId("// ==UserScript==\nconsole.log(1);")).toBe(a);
    expect(overlayBuildId("// ==UserScript==\nconsole.log(2);")).not.toBe(a);
  });

  it("is what vite.config.ts puts into the build for the current overlay", async () => {
    const { default: config } = await import("../../../vite.config");
    // The config is a function of the mode (brandHtml reads the mode's env).
    const resolved = (config as (env: { mode: string; command: string }) => { define: Record<string, string> })({
      mode: "production",
      command: "build",
    });
    const define = resolved.define;
    const expected = overlayBuildId(readFileSync(path.join(APP, "public", "template-overlay.js")));
    expect(define.__BUILD_ID__).toBe(JSON.stringify(expected));
  });
});

describe("vendorChunk (audit P-24)", () => {
  it.each([
    ["/app/node_modules/react-dom/cjs/react-dom.production.js", "vendor-react"],
    ["C:\\app\\node_modules\\react-router\\dist\\index.mjs", "vendor-react"],
    ["/app/node_modules/maplibre-gl/dist/maplibre-gl.mjs", "vendor-maplibre"],
    ["/app/node_modules/maplibre-gl/dist/maplibre-gl.css", "vendor-maplibre"],
    ["/app/node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", "vendor-maplibre"],
    ["/app/node_modules/d3-delaunay/src/delaunay.js", "vendor-d3-delaunay"],
    ["/app/node_modules/delaunator/index.js", "vendor-d3-delaunay"],
    ["/app/node_modules/robust-predicates/esm/orient2d.js", "vendor-d3-delaunay"],
  ])("%s → %s", (id, name) => {
    expect(vendorChunk(id)).toBe(name);
  });

  it("leaves app code and other packages to Rollup", () => {
    expect(vendorChunk("/app/src/map/MapView.tsx")).toBeUndefined();
    expect(vendorChunk("/app/node_modules/zustand/esm/index.mjs")).toBeUndefined();
    expect(vendorChunk("/app/node_modules/react-remove-scroll/dist/es2015/index.js")).toBeUndefined();
  });
});

describe("mapRoutePreloadTags (audit P-26, P-50)", () => {
  const entry = chunk("index-a.js", { isEntry: true, imports: ["vendor-react-b.js", "coords-c.js"] });
  const mapPage = chunk("MapPage-d.js", {
    isDynamicEntry: true,
    facadeModuleId: "C:\\app\\src\\pages\\MapPage.tsx",
    imports: ["vendor-maplibre-e.js", "coords-c.js", "icons-f.js"],
  });
  const bundle = bundleOf(
    entry,
    mapPage,
    chunk("vendor-react-b.js"),
    chunk("coords-c.js"),
    chunk("vendor-maplibre-e.js"),
    chunk("icons-f.js", { imports: ["vendor-react-b.js"] }),
    chunk("AdminPage-g.js", { isDynamicEntry: true, facadeModuleId: "/app/src/pages/admin/AdminPage.tsx" }),
    asset("assets/mona-sans-latin-wght-normal-h.woff2", ["mona-sans-latin-wght-normal.woff2"]),
    asset("assets/mona-sans-cyrillic-wght-normal-i.woff2", ["mona-sans-cyrillic-wght-normal.woff2"]),
  );

  it("preloads the map chunk and what it imports that the entry does not, plus the Latin font", () => {
    const tags = mapRoutePreloadTags(bundle, entry, "/");
    expect(tags.map((tag) => tag.attrs)).toEqual([
      { rel: "modulepreload", crossorigin: true, href: "/MapPage-d.js" },
      { rel: "modulepreload", crossorigin: true, href: "/vendor-maplibre-e.js" },
      { rel: "modulepreload", crossorigin: true, href: "/icons-f.js" },
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        crossorigin: true,
        href: "/assets/mona-sans-latin-wght-normal-h.woff2",
      },
    ]);
    expect(tags.every((tag) => tag.tag === "link" && tag.injectTo === "head")).toBe(true);
  });

  it("fails the build instead of dropping the preload when a file is missing", () => {
    const noMap = bundleOf(entry, asset("assets/mona-sans-latin-wght-normal-h.woff2", ["mona-sans-latin-wght-normal.woff2"]));
    expect(() => mapRoutePreloadTags(noMap, entry, "/")).toThrow(/MapPage/);
    const noFont = bundleOf(entry, mapPage);
    expect(() => mapRoutePreloadTags(noFont, entry, "/")).toThrow(/font/);
  });
});
