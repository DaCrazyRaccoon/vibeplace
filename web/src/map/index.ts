/**
 * Map module public surface — what feature agents consume.
 *
 *   import { MapProvider, MapView, useMap, PixelSelectionLayer, PaintLayer,
 *            usePaintQueue } from "@/map";
 */
export { default as MapView } from "./MapView";
export { MapProvider, useMap, type BasemapMode, type MapContextValue } from "./MapProvider";
export { PixelSelectionLayer, type PixelSelection } from "./PixelSelectionLayer";
export { PaintLayer } from "./PaintLayer";
export { RegionLinesLayer } from "./RegionLinesLayer";
export { EventOutlineLayer } from "./EventOutlineLayer";
export { BlindOverlayLayer } from "./BlindOverlayLayer";
export { RegionModeToggle } from "./RegionModeToggle";
export { PixelDimToggle } from "./PixelDimToggle";
export { TileGridToggle } from "./TileGridToggle";
export { TileGridLayer } from "./TileGridLayer";
export { PaintAreaLayer } from "./PaintAreaLayer";
export {
  usePaintQueue,
  onPaintEvent,
  toggleBrushTool,
  toggleEraserTool,
  toggleLineTool,
  toggleBucketTool,
  toggleShapeTool,
  type QueuedPixel,
  type CommitResult,
} from "./paint-queue";
export {
  MAP_STYLE_LIGHT,
  MAP_STYLE_DARK,
  SATELLITE_SOURCE,
  PIXEL_TILES,
  MAP_ATTRIBUTION,
  DEFAULT_VIEW,
  nativeTileUrl,
} from "./constants";
export { registerPixelProtocol } from "./pixel-protocol";
