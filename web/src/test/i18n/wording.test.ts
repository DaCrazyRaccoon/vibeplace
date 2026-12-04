import { describe, expect, it } from "vitest";
import { en } from "@/i18n";

/** UI rule 2 (docs/UI-RULES.md): short text, no em or en dashes. */
describe("wording rules", () => {
  it("no text the player reads contains an em or en dash", () => {
    const offenders = Object.entries(en as Record<string, string>)
      .filter(([, text]) => /[—–]/.test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it("the paint mode tooltips stay a few words long", () => {
    const dict = en as Record<string, string>;
    for (const key of ["paint.mode.on", "paint.mode.off", "paint.eraser.on", "paint.line.on"]) {
      expect(dict[key].split(" ").length, key).toBeLessThanOrEqual(4);
    }
  });
});
