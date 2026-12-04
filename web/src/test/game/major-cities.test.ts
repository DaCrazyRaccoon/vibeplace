import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CITY_ZOOM,
  MAJOR_CITIES,
  randomMajorCity,
  randomMajorCityUrl,
} from "@/game/major-cities";
import { MAX_LATITUDE, NATIVE_ZOOM, lngLatToTilePixel } from "@/game/coords";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CITY_ZOOM", () => {
  it("is zoom 13, above the native paint zoom", () => {
    expect(CITY_ZOOM).toBe(13);
    expect(CITY_ZOOM).toBeGreaterThan(NATIVE_ZOOM);
  });
});

describe("MAJOR_CITIES table", () => {
  it("lists 60 cities", () => {
    expect(MAJOR_CITIES).toHaveLength(60);
  });

  it("starts with London and ends with Auckland", () => {
    expect(MAJOR_CITIES[0]).toEqual({ name: "London", lng: -0.1276, lat: 51.5072 });
    expect(MAJOR_CITIES[59]).toEqual({ name: "Auckland", lng: 174.7633, lat: -36.8485 });
  });

  it("has unique, non-empty names", () => {
    expect(new Set(MAJOR_CITIES.map((c) => c.name)).size).toBe(60);
    for (const c of MAJOR_CITIES) expect(c.name.length).toBeGreaterThan(0);
  });

  it("keeps every coordinate inside the paintable world", () => {
    for (const c of MAJOR_CITIES) {
      expect(c.lng).toBeGreaterThanOrEqual(-180);
      expect(c.lng).toBeLessThan(180);
      expect(Math.abs(c.lat)).toBeLessThan(MAX_LATITUDE);
      expect(Number.isFinite(c.lng)).toBe(true);
      expect(Number.isFinite(c.lat)).toBe(true);
    }
  });

  it("maps every city to a valid tile/pixel", () => {
    for (const c of MAJOR_CITIES) {
      const tp = lngLatToTilePixel(c.lng, c.lat);
      expect(tp.tileX).toBeGreaterThanOrEqual(0);
      expect(tp.tileX).toBeLessThanOrEqual(2047);
      expect(tp.tileY).toBeGreaterThanOrEqual(0);
      expect(tp.tileY).toBeLessThanOrEqual(2047);
    }
  });

  it("pins a few well-known entries", () => {
    const byName = new Map(MAJOR_CITIES.map((c) => [c.name, c]));
    expect(byName.get("Tokyo")).toEqual({ name: "Tokyo", lng: 139.6917, lat: 35.6895 });
    expect(byName.get("New York")).toEqual({ name: "New York", lng: -74.006, lat: 40.7128 });
    expect(byName.get("São Paulo")).toEqual({ name: "São Paulo", lng: -46.6333, lat: -23.5505 });
    expect(byName.get("Cape Town")).toEqual({ name: "Cape Town", lng: 18.4241, lat: -33.9249 });
  });
});

describe("randomMajorCity", () => {
  it("returns the first city when Math.random yields 0", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(randomMajorCity()).toBe(MAJOR_CITIES[0]);
  });

  it("returns the last city when Math.random is just under 1", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9999999);
    expect(randomMajorCity()).toBe(MAJOR_CITIES[59]);
  });

  it("floors the scaled random value to an index", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(randomMajorCity()).toBe(MAJOR_CITIES[30]);
    expect(randomMajorCity().name).toBe("São Paulo");
    vi.spyOn(Math, "random").mockReturnValue(0.51);
    expect(randomMajorCity()).toBe(MAJOR_CITIES[30]);
    vi.spyOn(Math, "random").mockReturnValue(1 / 60);
    expect(randomMajorCity()).toBe(MAJOR_CITIES[1]);
  });

  it("only ever returns entries of MAJOR_CITIES (real randomness)", () => {
    for (let i = 0; i < 200; i++) {
      expect(MAJOR_CITIES).toContain(randomMajorCity());
    }
  });
});

describe("randomMajorCityUrl", () => {
  it("formats lat/lng with 5 decimals and the city zoom", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(randomMajorCityUrl()).toBe("/?lat=51.50720&lng=-0.12760&zoom=13");
  });

  it("keeps negative signs and pads to 5 decimals for the last city", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9999999);
    expect(randomMajorCityUrl()).toBe("/?lat=-36.84850&lng=174.76330&zoom=13");
  });

  it("orders the query as lat, lng, zoom", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(randomMajorCityUrl()).toBe("/?lat=-23.55050&lng=-46.63330&zoom=13");
  });

  it("always yields a parseable deep link that round-trips to a listed city", () => {
    for (let i = 0; i < 60; i++) {
      vi.spyOn(Math, "random").mockReturnValue((i + 0.5) / 60);
      const url = randomMajorCityUrl();
      expect(url).toMatch(/^\/\?lat=-?\d+\.\d{5}&lng=-?\d+\.\d{5}&zoom=13$/);
      const params = new URLSearchParams(url.slice(2));
      expect(Number(params.get("zoom"))).toBe(CITY_ZOOM);
      expect(Number(params.get("lat"))).toBeCloseTo(MAJOR_CITIES[i].lat, 4);
      expect(Number(params.get("lng"))).toBeCloseTo(MAJOR_CITIES[i].lng, 4);
    }
  });
});
