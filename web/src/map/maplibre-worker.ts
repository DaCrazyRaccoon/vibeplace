/**
 * MapLibre GL JS 6 works out the URL of its web worker at runtime from
 * `import.meta.url`, expecting `maplibre-gl-worker.mjs` to sit next to the
 * entry file. A bundled build cannot satisfy that: the chunk lives in
 * /assets/, no such file is emitted there, and the SPA fallback answers the
 * request with index.html. The worker then never starts, and because vector
 * tiles are parsed in the worker the basemap stays blank while
 * `map.loaded()` never turns true.
 *
 * Vite emits the worker as its own asset and gives us the real URL, which
 * MapLibre accepts through the public `setWorkerUrl`. This must run before
 * the first Map is constructed, so MapView imports it for the side effect.
 */
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);
