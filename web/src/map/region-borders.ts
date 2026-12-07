/**
 * Region borders for one part of the world: the pure half of RegionLinesLayer.
 */
export const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

/** [west, south, east, north] in degrees. */
export type Box = [number, number, number, number];

/** Region sites in a one-degree grid, as flat [lng, lat, lng, lat, …] per cell. */
export interface SiteIndex {
  cells: Map<number, number[]>;
}

const cellKey = (lngCell: number, latCell: number) => (latCell + 90) * 360 + (lngCell + 180);

/** `points` are [lat, lng] pairs, as the server sends them. */
export function indexSites(points: ReadonlyArray<readonly [number, number]>): SiteIndex {
  const cells = new Map<number, number[]>();
  for (const [lat, lng] of points) {
    const key = cellKey(Math.min(179, Math.floor(lng)), Math.min(89, Math.floor(lat)));
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = []));
    cell.push(lng, lat);
  }
  return { cells };
}

/** The sites inside a box, as flat [lng, lat, …]. */
export function sitesIn(index: SiteIndex, [west, south, east, north]: Box): number[] {
  const out: number[] = [];
  const fromLng = Math.max(-180, Math.floor(west));
  const toLng = Math.min(179, Math.floor(east));
  const fromLat = Math.max(-90, Math.floor(south));
  const toLat = Math.min(89, Math.floor(north));
  for (let latCell = fromLat; latCell <= toLat; latCell++) {
    for (let lngCell = fromLng; lngCell <= toLng; lngCell++) {
      const cell = index.cells.get(cellKey(lngCell, latCell));
      if (!cell) continue;
      for (let i = 0; i < cell.length; i += 2) {
        const lng = cell[i]!;
        const lat = cell[i + 1]!;
        if (lng >= west && lng <= east && lat >= south && lat <= north) out.push(lng, lat);
      }
    }
  }
  return out;
}

/** A box grown by a share of its size on every side (at least `least` degrees), kept on the map. */
export function growBox([west, south, east, north]: Box, share: number, least = 0): Box {
  const dx = Math.max(least, (east - west) * share);
  const dy = Math.max(least, (north - south) * share);
  return [Math.max(-180, west - dx), Math.max(-90, south - dy), Math.min(180, east + dx), Math.min(90, north + dy)];
}

export const boxHolds = (outer: Box, inner: Box) =>
  outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

const WORLD: Box = [-180, -90, 180, 90];
/** Fewer sites than this around a view is too few to trust its borders. */
const MIN_SITES = 150;

export type DelaunayModule = typeof import("d3-delaunay");

/** Collect the Voronoi edge walk into one MultiLineString (each edge once). */
function collectEdges(voronoi: { render(context: unknown): void }): GeoJSON.FeatureCollection {
  const segments: [number, number][][] = [];
  let current: [number, number][] | null = null;
  voronoi.render({
    moveTo(x: number, y: number) {
      current = [[x, y]];
      segments.push(current);
    },
    lineTo(x: number, y: number) {
      current?.push([x, y]);
    },
    closePath() {
      /* not used for edges */
    },
  });
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "MultiLineString", coordinates: segments },
      },
    ],
  };
}

/**
 * The borders that are exact inside `drawn`: the Voronoi of the sites in
 * `drawn` grown once more, since a border depends on the sites around it.
 */
export function bordersFor(index: SiteIndex, drawn: Box, { Delaunay }: DelaunayModule): GeoJSON.FeatureCollection {
  let around = growBox(drawn, 0.5, 2);
  let flat = sitesIn(index, around);
  // Where sites are far apart (oceans, deserts) look further out, so the few
  // cells that cross the view still get all their neighbours.
  while (flat.length < MIN_SITES * 2 && !boxHolds(around, WORLD)) {
    around = growBox(around, 1, 4);
    flat = sitesIn(index, around);
  }
  if (flat.length < 4) return EMPTY;
  // x = lng, y = lat; the metric is symmetric so the partition matches
  // the server's sq(dLat) + sq(dLng) exactly.
  const delaunay = new Delaunay(Float64Array.from(flat));
  return collectEdges(delaunay.voronoi(drawn));
}
