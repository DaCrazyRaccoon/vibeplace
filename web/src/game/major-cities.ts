/**
 * Curated major-city list for the "drop me somewhere interesting" behavior:
 * the first visit (no deep link, no stored location) and every click on the
 * openplace logo land on a random entry, at a zoom where painting works and
 * pixel art is legible.
 */

export interface MajorCity {
  name: string;
  lng: number;
  lat: number;
}

/** Paintable, art-legible city zoom (native paint zoom is 11). */
export const CITY_ZOOM = 13;

export const MAJOR_CITIES: readonly MajorCity[] = [
  // Europe
  { name: "London", lng: -0.1276, lat: 51.5072 },
  { name: "Paris", lng: 2.3522, lat: 48.8566 },
  { name: "Berlin", lng: 13.405, lat: 52.52 },
  { name: "Madrid", lng: -3.7038, lat: 40.4168 },
  { name: "Barcelona", lng: 2.1734, lat: 41.3851 },
  { name: "Rome", lng: 12.4964, lat: 41.9028 },
  { name: "Amsterdam", lng: 4.9041, lat: 52.3676 },
  { name: "Vienna", lng: 16.3738, lat: 48.2082 },
  { name: "Prague", lng: 14.4378, lat: 50.0755 },
  { name: "Warsaw", lng: 21.0122, lat: 52.2297 },
  { name: "Stockholm", lng: 18.0686, lat: 59.3293 },
  { name: "Copenhagen", lng: 12.5683, lat: 55.6761 },
  { name: "Helsinki", lng: 24.9384, lat: 60.1699 },
  { name: "Lisbon", lng: -9.1393, lat: 38.7223 },
  { name: "Athens", lng: 23.7275, lat: 37.9838 },
  { name: "Dublin", lng: -6.2603, lat: 53.3498 },
  { name: "Zurich", lng: 8.5417, lat: 47.3769 },
  { name: "Istanbul", lng: 28.9784, lat: 41.0082 },
  { name: "Kyiv", lng: 30.5234, lat: 50.4501 },
  { name: "Bucharest", lng: 26.1025, lat: 44.4268 },
  // North America
  { name: "New York", lng: -74.006, lat: 40.7128 },
  { name: "Los Angeles", lng: -118.2437, lat: 34.0522 },
  { name: "Chicago", lng: -87.6298, lat: 41.8781 },
  { name: "San Francisco", lng: -122.4194, lat: 37.7749 },
  { name: "Seattle", lng: -122.3321, lat: 47.6062 },
  { name: "Miami", lng: -80.1918, lat: 25.7617 },
  { name: "Toronto", lng: -79.3832, lat: 43.6532 },
  { name: "Vancouver", lng: -123.1207, lat: 49.2827 },
  { name: "Montreal", lng: -73.5674, lat: 45.5019 },
  { name: "Mexico City", lng: -99.1332, lat: 19.4326 },
  // South America
  { name: "São Paulo", lng: -46.6333, lat: -23.5505 },
  { name: "Rio de Janeiro", lng: -43.1729, lat: -22.9068 },
  { name: "Buenos Aires", lng: -58.3816, lat: -34.6037 },
  { name: "Santiago", lng: -70.6693, lat: -33.4489 },
  { name: "Lima", lng: -77.0428, lat: -12.0464 },
  { name: "Bogotá", lng: -74.0721, lat: 4.711 },
  // Africa
  { name: "Cairo", lng: 31.2357, lat: 30.0444 },
  { name: "Lagos", lng: 3.3792, lat: 6.5244 },
  { name: "Nairobi", lng: 36.8219, lat: -1.2921 },
  { name: "Johannesburg", lng: 28.0473, lat: -26.2041 },
  { name: "Cape Town", lng: 18.4241, lat: -33.9249 },
  { name: "Casablanca", lng: -7.5898, lat: 33.5731 },
  // Asia
  { name: "Tokyo", lng: 139.6917, lat: 35.6895 },
  { name: "Osaka", lng: 135.5023, lat: 34.6937 },
  { name: "Seoul", lng: 126.978, lat: 37.5665 },
  { name: "Beijing", lng: 116.4074, lat: 39.9042 },
  { name: "Shanghai", lng: 121.4737, lat: 31.2304 },
  { name: "Hong Kong", lng: 114.1694, lat: 22.3193 },
  { name: "Taipei", lng: 121.5654, lat: 25.033 },
  { name: "Singapore", lng: 103.8198, lat: 1.3521 },
  { name: "Bangkok", lng: 100.5018, lat: 13.7563 },
  { name: "Manila", lng: 120.9842, lat: 14.5995 },
  { name: "Jakarta", lng: 106.8456, lat: -6.2088 },
  { name: "Mumbai", lng: 72.8777, lat: 19.076 },
  { name: "New Delhi", lng: 77.209, lat: 28.6139 },
  { name: "Dubai", lng: 55.2708, lat: 25.2048 },
  { name: "Tel Aviv", lng: 34.7818, lat: 32.0853 },
  // Oceania
  { name: "Sydney", lng: 151.2093, lat: -33.8688 },
  { name: "Melbourne", lng: 144.9631, lat: -37.8136 },
  { name: "Auckland", lng: 174.7633, lat: -36.8485 },
] as const;

export function randomMajorCity(): MajorCity {
  return MAJOR_CITIES[Math.floor(Math.random() * MAJOR_CITIES.length)];
}

/** Deep-link URL for a random major city (used by the logo link). */
export function randomMajorCityUrl(): string {
  const city = randomMajorCity();
  return `/?lat=${city.lat.toFixed(5)}&lng=${city.lng.toFixed(5)}&zoom=${CITY_ZOOM}`;
}
