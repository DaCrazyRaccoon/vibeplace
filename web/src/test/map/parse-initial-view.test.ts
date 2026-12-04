/**
 * src/map/MapView.tsx parseInitialView — where the map opens (audit T-5):
 * the ?lat&lng&zoom deep link first, then the stored last location, then a
 * random major city. maplibre-gl and its worker are never loaded in jsdom.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("maplibre-gl", () => ({}));
vi.mock("@/map/maplibre-worker", () => ({}));
vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});
vi.mock("@/game/major-cities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/game/major-cities")>()),
  randomMajorCity: vi.fn(() => ({ name: "Testville", lat: 50.5, lng: 4.25 })),
}));

import { parseInitialView } from "@/map/MapView";
import { DEFAULT_VIEW, LOCATION_STORAGE_KEY } from "@/map/constants";
import { CITY_ZOOM } from "@/game/major-cities";
import { installLocalStorage } from "../components/helpers/dom";

installLocalStorage();

const RANDOM_CITY = { lat: 50.5, lng: 4.25, zoom: CITY_ZOOM };
const view = (query: string) => parseInitialView(new URLSearchParams(query));

beforeEach(() => {
  window.localStorage.clear();
});

describe("parseInitialView — deep link", () => {
  it.each([
    ["lat=48.85&lng=2.35&zoom=13", { lat: 48.85, lng: 2.35, zoom: 13 }],
    ["lat=-33.9&lng=151.2&zoom=11.5", { lat: -33.9, lng: 151.2, zoom: 11.5 }],
    ["lat=89&lng=10&zoom=5", { lat: 85, lng: 10, zoom: 5 }],
    ["lat=-90&lng=10&zoom=5", { lat: -85, lng: 10, zoom: 5 }],
    ["lat=10&lng=500&zoom=5", { lat: 10, lng: 500, zoom: 5 }],
    ["lat=10&lng=20&zoom=30", { lat: 10, lng: 20, zoom: 22 }],
    ["lat=10&lng=20&zoom=-3", { lat: 10, lng: 20, zoom: 0 }],
    ["lat=10&lng=20&zoom=abc", { lat: 10, lng: 20, zoom: DEFAULT_VIEW.zoom }],
  ])("?%s → %o", (query, expected) => {
    expect(view(query)).toEqual(expected);
  });

  it("prefers the deep link over a stored location", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 1, lng: 2, zoom: 3 }));
    expect(view("lat=10&lng=20&zoom=5")).toEqual({ lat: 10, lng: 20, zoom: 5 });
  });

  it("B-59 (fixed in Batch 7): ?lat&lng without zoom keeps the default zoom instead of zoom 0", () => {
    expect(view("lat=48.85&lng=2.35")).toEqual({ lat: 48.85, lng: 2.35, zoom: DEFAULT_VIEW.zoom });
  });

  it("B-59: an empty zoom keeps the default zoom; an explicit zoom 0 is honoured", () => {
    expect(view("lat=48.85&lng=2.35&zoom=")).toEqual({ lat: 48.85, lng: 2.35, zoom: DEFAULT_VIEW.zoom });
    expect(view("lat=48.85&lng=2.35&zoom=0")).toEqual({ lat: 48.85, lng: 2.35, zoom: 0 });
  });
});

describe("parseInitialView — fallbacks", () => {
  it.each(["lat=48.85", "lng=2.35", "lat=abc&lng=2&zoom=4", "lat=1&lng=xyz&zoom=4", "", "lat=&lng=", "lat=&lng=&zoom=5", "lat=%20&lng=2"])(
    "?%s is not a usable deep link: a first visit opens on a random major city",
    (query) => {
      expect(view(query)).toEqual(RANDOM_CITY);
    },
  );

  it("reopens the stored last location", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 12.5, lng: -7.25, zoom: 14.2 }));
    expect(view("")).toEqual({ lat: 12.5, lng: -7.25, zoom: 14.2 });
  });

  it("uses the default zoom for a stored location without one", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 12.5, lng: -7.25 }));
    expect(view("")).toEqual({ lat: 12.5, lng: -7.25, zoom: DEFAULT_VIEW.zoom });
  });

  it.each([
    ["broken JSON", "{not json"],
    ["a location without numbers", JSON.stringify({ lat: "12", lng: 3 })],
  ])("ignores a stored value with %s", (_label, stored) => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, stored);
    expect(view("")).toEqual(RANDOM_CITY);
  });

  it("B-59: clamps a stored location like a deep link (latitude ±85, zoom 0–22)", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 89.9, lng: 3, zoom: 40 }));
    expect(view("")).toEqual({ lat: 85, lng: 3, zoom: 22 });
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: -120, lng: 3, zoom: -2 }));
    expect(view("")).toEqual({ lat: -85, lng: 3, zoom: 0 });
  });

  it("B-59: empty deep-link values fall back to the stored location, not Null Island", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 1, lng: 2, zoom: 3 }));
    expect(view("lat=&lng=")).toEqual({ lat: 1, lng: 2, zoom: 3 });
  });

  it("takes an invalid deep link over to the stored location", () => {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify({ lat: 1, lng: 2, zoom: 3 }));
    expect(view("lat=abc&lng=2")).toEqual({ lat: 1, lng: 2, zoom: 3 });
  });
});
