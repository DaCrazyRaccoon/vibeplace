/**
 * `/` — the full-screen map experience.
 * Full-viewport map WITHOUT the Layout chrome; tools live in fixed corners
 * (desktop) / bottom sheets (mobile) — see components/map/MapChrome.tsx.
 * Deep links (?lat&lng&zoom) are owned by src/map/MapView.
 */
import { MapProvider } from "@/map";
import MapChrome from "@/components/map/MapChrome";

export default function MapPage() {
  return (
    <MapProvider>
      <div
        className="openplace-map"
        style={{ position: "relative", width: "100%", height: "100dvh", overflow: "hidden" }}
      >
        <MapChrome />
      </div>
    </MapProvider>
  );
}
