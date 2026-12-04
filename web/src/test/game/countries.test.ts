import { describe, expect, it } from "vitest";
import {
  COUNTRIES,
  COUNTRY_BY_ID,
  countryById,
  flagUrl,
  flagUrlForId,
} from "@/game/countries";
import { MAX_FLAG_ID, MIN_FLAG_ID } from "@/game/flags";

// The shipped flag assets, listed at transform time by Vite (no import happens:
// the glob is lazy, only the keys are used). Codes = file basenames.
const FLAG_FILES: ReadonlySet<string> = new Set(
  Object.keys(import.meta.glob("../../../public/flags/*.svg")).map(
    (p) => /([^/]+)\.svg$/.exec(p)?.[1] ?? p,
  ),
);

describe("COUNTRIES table integrity", () => {
  it("lists exactly 251 countries", () => {
    expect(COUNTRIES).toHaveLength(251);
  });

  it("uses ids 1..251 in order with no gaps or duplicates", () => {
    COUNTRIES.forEach((c, i) => expect(c.id).toBe(i + 1));
    expect(new Set(COUNTRIES.map((c) => c.id)).size).toBe(251);
  });

  it("matches the flag id range (flag id === country id)", () => {
    expect(COUNTRIES[0].id).toBe(MIN_FLAG_ID);
    expect(COUNTRIES[COUNTRIES.length - 1].id).toBe(MAX_FLAG_ID);
  });

  it("has unique codes", () => {
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(251);
  });

  it("uses two upper-case letters for every code", () => {
    for (const c of COUNTRIES) expect(c.code).toMatch(/^[A-Z]{2}$/);
  });

  it("has non-empty, trimmed names", () => {
    for (const c of COUNTRIES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.name).toBe(c.name.trim());
    }
  });

  it("pins the first, last and a few notable rows", () => {
    expect(COUNTRIES[0]).toEqual({ id: 1, name: "Afghanistan", code: "AF" });
    expect(COUNTRIES[250]).toEqual({ id: 251, name: "Canary Islands", code: "IC" });
    expect(countryById(116)).toEqual({ id: 116, name: "Kosovo", code: "XK" });
    expect(countryById(205)).toEqual({ id: 205, name: "South Africa", code: "ZA" });
    expect(countryById(234)).toEqual({ id: 234, name: "United Kingdom", code: "GB" });
    expect(countryById(235)).toEqual({ id: 235, name: "United States", code: "US" });
    expect(countryById(250)).toEqual({ id: 250, name: "Åland Islands", code: "AX" });
  });

  it("uses unique names for the two Virgin Islands entries (Batch 4, BUG-45)", () => {
    const names = COUNTRIES.map((c) => c.name);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dupes).toEqual([]);
    expect(countryById(243)).toEqual({ id: 243, name: "Virgin Islands (British)", code: "VG" });
    expect(countryById(244)).toEqual({ id: 244, name: "Virgin Islands (U.S.)", code: "VI" });
  });

  it("names CD the Democratic Republic of the Congo and CG the Republic of the Congo (Batch 4, BUG-45)", () => {
    expect(countryById(50)).toEqual({ id: 50, name: "Republic of the Congo", code: "CG" });
    expect(countryById(179)).toEqual({ id: 179, name: "Democratic Republic of the Congo", code: "CD" });
  });
});

describe("COUNTRY_BY_ID", () => {
  it("indexes every country by id", () => {
    expect(COUNTRY_BY_ID.size).toBe(251);
    for (const c of COUNTRIES) expect(COUNTRY_BY_ID.get(c.id)).toBe(c);
  });

  it("has no entry for id 0 or beyond 251", () => {
    expect(COUNTRY_BY_ID.has(0)).toBe(false);
    expect(COUNTRY_BY_ID.has(252)).toBe(false);
  });
});

describe("countryById", () => {
  it("returns the row for a valid id", () => {
    expect(countryById(1)?.code).toBe("AF");
    expect(countryById(251)?.code).toBe("IC");
  });

  it("returns undefined for 0 (no flag), negatives and ids past the table", () => {
    expect(countryById(0)).toBeUndefined();
    expect(countryById(-1)).toBeUndefined();
    expect(countryById(252)).toBeUndefined();
    expect(countryById(1e9)).toBeUndefined();
  });

  it("returns undefined for fractional ids and NaN (exact Map key match)", () => {
    expect(countryById(1.5)).toBeUndefined();
    expect(countryById(NaN)).toBeUndefined();
  });
});

describe("flagUrl", () => {
  it("builds /flags/{code}.svg", () => {
    expect(flagUrl("ZA")).toBe("/flags/ZA.svg");
    expect(flagUrl("GB")).toBe("/flags/GB.svg");
  });

  it("does not normalize case or validate the code", () => {
    expect(flagUrl("za")).toBe("/flags/za.svg");
    expect(flagUrl("")).toBe("/flags/.svg");
    expect(flagUrl("XX")).toBe("/flags/XX.svg");
  });
});

describe("flagUrlForId", () => {
  it("returns the flag url for a known id", () => {
    expect(flagUrlForId(1)).toBe("/flags/AF.svg");
    expect(flagUrlForId(205)).toBe("/flags/ZA.svg");
    expect(flagUrlForId(251)).toBe("/flags/IC.svg");
  });

  it("returns undefined for unknown ids", () => {
    expect(flagUrlForId(0)).toBeUndefined();
    expect(flagUrlForId(252)).toBeUndefined();
    expect(flagUrlForId(-3)).toBeUndefined();
  });

  it("agrees with flagUrl(countryById(id).code) for every row", () => {
    for (const c of COUNTRIES) expect(flagUrlForId(c.id)).toBe(flagUrl(c.code));
  });
});

describe("flag SVG assets in public/flags", () => {
  it("finds the asset folder (guards the glob against a moved directory)", () => {
    expect(FLAG_FILES.size).toBeGreaterThan(200);
    expect(FLAG_FILES.has("AF")).toBe(true);
    expect(FLAG_FILES.has("GB")).toBe(true);
  });

  it("ships an SVG for every country code, ZA, FO and HM included (Batch 7, BUG-46a)", () => {
    const missing = COUNTRIES.map((c) => c.code).filter((code) => !FLAG_FILES.has(code));
    expect(missing).toEqual([]);
    for (const code of ["ZA", "FO", "HM"]) expect(FLAG_FILES.has(code)).toBe(true);
  });

  it("ships no asset that a country row does not reference (Batch 7, BUG-46a)", () => {
    const codes = new Set(COUNTRIES.map((c) => c.code));
    expect([...FLAG_FILES].filter((f) => !codes.has(f))).toEqual([]);
    expect(FLAG_FILES.size).toBe(COUNTRIES.length);
  });

  it("ships an SVG for the ids the store and profile use most (sanity)", () => {
    for (const id of [1, 75, 82, 110, 234, 235]) {
      const url = flagUrlForId(id);
      expect(url).toBeDefined();
      expect(FLAG_FILES.has(url!.replace("/flags/", "").replace(".svg", ""))).toBe(true);
    }
  });
});
