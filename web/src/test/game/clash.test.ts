/**
 * src/game/clash.ts: the colour clash team palettes (a mirror of the server's
 * CLASH_PRESETS) and how a team is read and named.
 */
import { describe, expect, it } from "vitest";
import { CLASH_PRESETS, clashTeamColors, clashTeamLabel, clashTeamName } from "@/game/clash";
import { PALETTE } from "@/game/palette";

describe("CLASH_PRESETS", () => {
  it("are the ten named palettes of three colours", () => {
    expect(
      CLASH_PRESETS.map((preset) => [preset.name, ...preset.colors.map((index) => `${PALETTE[index].name} ${index}`)]),
    ).toEqual([
      ["Red", "Deep Red 6", "Red 7", "Dark Red 33"],
      ["Yellow", "Gold 9", "Yellow 10", "Light Yellow 11"],
      ["Green", "Dark Green 12", "Green 13", "Light Green 14"],
      ["Teal", "Dark Teal 15", "Teal 16", "Light Teal 17"],
      ["Blue", "Dark Blue 18", "Blue 19", "Cyan 20"],
      ["Indigo", "Indigo 21", "Light Indigo 22", "Dark Indigo 46"],
      ["Purple", "Dark Purple 23", "Purple 24", "Light Purple 25"],
      ["Pink", "Dark Pink 26", "Pink 27", "Light Pink 28"],
      ["Brown", "Dark Brown 29", "Brown 30", "Beige 31"],
      ["Gray", "Dark Gray 2", "Gray 3", "Light Gray 4"],
    ]);
  });

  it("share no colour, and each main colour is in its palette", () => {
    const all = CLASH_PRESETS.flatMap((preset) => [...preset.colors]);
    expect(new Set(all).size).toBe(all.length);
    expect(CLASH_PRESETS.every((preset) => preset.colors.includes(preset.colorId))).toBe(true);
    expect(new Set(CLASH_PRESETS.map((preset) => preset.key)).size).toBe(CLASH_PRESETS.length);
  });
});

describe("reading a team", () => {
  it("a team stored with one colour is a one-colour palette", () => {
    expect(clashTeamColors({ colorId: 7 })).toEqual([7]);
    expect(clashTeamColors({ colorId: 7, colors: [] })).toEqual([7]);
    expect(clashTeamColors({ colorId: 7, colors: [6, 7, 33] })).toEqual([6, 7, 33]);
    expect(clashTeamColors(undefined)).toEqual([]);
  });

  it("names a team as the server does", () => {
    expect(clashTeamName({ colorId: 7, name: "Red" }, 0)).toBe("Red");
    expect(clashTeamName({ colorId: 7 }, 1)).toBe("Team 2");
    expect(clashTeamName({ colorId: 7, name: null }, 2)).toBe("Team 3");
  });

  it("labels a one-colour team without a name by its colour", () => {
    expect(clashTeamLabel({ colorId: 7 }, 0)).toBe("Red");
    expect(clashTeamLabel({ colorId: 7, colors: [7], name: "Team 1" }, 0)).toBe("Team 1");
    expect(clashTeamLabel({ colorId: 7, colors: [6, 7] }, 1)).toBe("Team 2");
    expect(clashTeamLabel({ colorId: 7, colors: [6, 7, 33], name: "Red" }, 0)).toBe("Red");
    expect(clashTeamLabel({ colorId: 99 }, 0)).toBe("#99");
  });
});
