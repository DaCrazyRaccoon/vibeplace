/**
 * Build plugins and helpers for vite.config.ts (kept here so unit tests can
 * import them without running a build).
 */
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { esbuildVersion, transformWithEsbuild, version as viteVersion, type HtmlTagDescriptor, type Plugin, type Rollup } from "vite"

/**
 * Build id of the template overlay: a hash of the overlay source and of the
 * tools that minify it. It pins the overlay URL (`?v=`) so a changed overlay
 * never comes from a stale cache (audit BUG-59), and it is the same for every
 * build of the same source, so a deploy that does not touch the overlay keeps
 * the map chunk's file name (audit P-25; it used to be Date.now()).
 */
export function overlayBuildId(overlaySource: string | Uint8Array): string {
  return createHash("sha256")
    .update(overlaySource)
    .update(`\0vite ${viteVersion}\0esbuild ${esbuildVersion}`)
    .digest("hex")
    .slice(0, 12)
}

/**
 * The template overlay (public/template-overlay.js) is a byte copy of the
 * userscript, so Vite would ship it unminified. After the build this step
 * rewrites the copy in the output folder with esbuild's minifier (Vite's
 * own dependency), keeping the `// ==UserScript==` header block (name,
 * version, licence). The source file in public/ is not changed (audit P-27a).
 */
export function minifyTemplateOverlay(): Plugin {
  let outDir = ""
  let publicDir = ""
  let target: string | string[] = "es2020"
  return {
    name: "openplace:minify-template-overlay",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
      publicDir = config.publicDir
      if (config.build.target) target = config.build.target
    },
    async closeBundle() {
      if (!publicDir) return
      const source = await readFile(path.join(publicDir, "template-overlay.js"), "utf8")
      const header = /^\/\/ ==UserScript==[\s\S]*?^\/\/ ==\/UserScript==$/m.exec(source)?.[0]
      if (!header) throw new Error("template-overlay.js: userscript header not found")
      const { code } = await transformWithEsbuild(source, "template-overlay.js", {
        loader: "js",
        minify: true,
        legalComments: "none",
        target,
      })
      await writeFile(path.join(outDir, "template-overlay.js"), `${header}\n${code}`)
    },
  }
}

/** Source module of the lazy map route (App.tsx imports it at start). */
const MAP_PAGE_MODULE = "/src/pages/MapPage.tsx"
/** Source file name of the main text font (Mona Sans, Latin subset). */
const MAIN_FONT = "mona-sans-latin-wght-normal.woff2"

function staticClosure(bundle: Rollup.OutputBundle, start: string): Set<string> {
  const seen = new Set<string>()
  const queue = [start]
  while (queue.length > 0) {
    const fileName = queue.shift()!
    if (seen.has(fileName)) continue
    const chunk = bundle[fileName]
    if (!chunk || chunk.type !== "chunk") continue
    seen.add(fileName)
    queue.push(...chunk.imports)
  }
  return seen
}

/**
 * The tags that `index.html` gets in the build (audit P-26, P-50):
 * - `modulepreload` for the map route chunk and the chunks it imports
 *   statically, minus what the entry already loads. Without it the browser
 *   finds the map chunk only after the entry script ran.
 * - `preload` for the Latin Mona Sans font. Without it the browser finds
 *   the font only after it parsed the CSS.
 * Throws when the map chunk or the font is missing, so a renamed file
 * fails the build instead of silently dropping the preload.
 */
export function mapRoutePreloadTags(
  bundle: Rollup.OutputBundle,
  entry: Rollup.OutputChunk,
  base: string,
): HtmlTagDescriptor[] {
  const chunks = Object.values(bundle).filter((item): item is Rollup.OutputChunk => item.type === "chunk")
  const mapChunk = chunks.find(
    (chunk) => chunk.isDynamicEntry && chunk.facadeModuleId?.replace(/\\/g, "/").endsWith(MAP_PAGE_MODULE),
  )
  if (!mapChunk) throw new Error(`preload: no dynamic chunk for ${MAP_PAGE_MODULE}`)
  const font = Object.values(bundle).find(
    (item) => item.type === "asset" && (item.names ?? []).includes(MAIN_FONT),
  )
  if (!font) throw new Error(`preload: font ${MAIN_FONT} not in the bundle`)

  const loadedByEntry = staticClosure(bundle, entry.fileName)
  const mapFiles = [...staticClosure(bundle, mapChunk.fileName)].filter((file) => !loadedByEntry.has(file))
  return [
    ...mapFiles.map<HtmlTagDescriptor>((file) => ({
      tag: "link",
      attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${file}` },
      injectTo: "head",
    })),
    {
      tag: "link",
      // Fonts load in CORS mode: without `crossorigin` the preload is not reused.
      attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: true, href: `${base}${font.fileName}` },
      injectTo: "head",
    },
  ]
}

/** Adds the map-route and font preloads to the built index.html. */
export function preloadMapRoute(): Plugin {
  let base = "/"
  return {
    name: "openplace:preload-map-route",
    apply: "build",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle || !ctx.chunk) return html
        return { html, tags: mapRoutePreloadTags(ctx.bundle, ctx.chunk, base) }
      },
    },
  }
}

/**
 * Preloads the brand (pixel) font, as mapRoutePreloadTags does the text font. Without it they are
 * found only after the CSS is parsed and, on a slow connection, land seconds
 * after the first text: every page then reflowed when they swapped in.
 */
export function preloadFonts(): Plugin {
  let base = "/"
  return {
    name: "openplace:preload-fonts",
    apply: "build",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle) return html
        const fonts = Object.keys(ctx.bundle)
          .filter((file) => /pixelify-sans-latin-wght-normal-[^/]*\.woff2$/.test(file))
          .sort()
        return {
          html,
          tags: fonts.map((file) => ({
            tag: "link",
            attrs: { rel: "preload", as: "font", type: "font/woff2", href: base + file, crossorigin: "" },
            injectTo: "head" as const,
          })),
        }
      },
    },
  }
}

/**
 * Stable vendor chunks: React + router and MapLibre change far less often
 * than app code, so they stay cached across deploys instead of downloading
 * again with every entry or map-chunk hash change (audit P-24). d3-delaunay
 * is imported on demand (region borders) and keeps its own chunk.
 */
export function vendorChunk(id: string): string | undefined {
  if (/node_modules[/\\](react|react-dom|react-router|scheduler)[/\\]/.test(id)) return "vendor-react"
  if (/node_modules[/\\]maplibre-gl[/\\]/.test(id)) return "vendor-maplibre"
  if (/node_modules[/\\](d3-delaunay|delaunator|robust-predicates)[/\\]/.test(id)) return "vendor-d3-delaunay"
  return undefined
}
