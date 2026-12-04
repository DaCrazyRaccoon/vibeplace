// The map layers describe their data with the global `GeoJSON.*` types.
// maplibre-gl 4 pulled the module in through its own declarations; version 6
// does not, and `types: ["vite/client"]` in tsconfig.app.json turns off the
// automatic @types sweep, so the package is referenced here by name.
// @types/geojson is a direct devDependency (audit U-8), so the types do not
// depend on what maplibre-gl happens to pull in.
/// <reference types="geojson" />
