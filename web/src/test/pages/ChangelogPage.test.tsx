import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { translate as t } from "@/i18n";
import ChangelogPage from "@/pages/ChangelogPage";
import { RELEASES } from "@/lib/changelog";

describe("ChangelogPage", () => {
  it("lists every release, newest first, with short lines", () => {
    render(<ChangelogPage />);
    expect(screen.getByRole("heading", { level: 1, name: t("changelog.title") })).toBeInTheDocument();
    const dates = screen.getAllByRole("heading", { level: 2 }).map((h) => h.querySelector("time")?.getAttribute("dateTime"));
    expect(dates).toEqual(RELEASES.map((r) => r.date));
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("keeps every line short and without a full stop", () => {
    for (const release of RELEASES) {
      for (const line of [...(release.added ?? []), ...(release.changed ?? []), ...(release.fixed ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(60);
        expect(line.endsWith(".")).toBe(false);
      }
    }
  });
});
