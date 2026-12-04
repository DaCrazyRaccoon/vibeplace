/**
 * Locks the i18n contract of the whole app: every translation key an app
 * source file references must exist in the canonical dictionary (i18n/en.ts).
 * A missing key would render as the raw key string at runtime (translate()
 * falls back to the key), so this catches typos before players do.
 *
 * Scope (audit T-33): every .ts and .tsx file under src/ except the tests, the
 * dictionaries themselves (i18n/) and the in-browser mock adapter
 * (api/mock.ts, which carries fake server data, not UI copy).
 *
 * Sources are loaded as raw strings through Vite's import.meta.glob so the
 * test needs no Node filesystem types (tsconfig.app.json only includes
 * vite/client types).
 */
import { describe, expect, it } from "vitest";
import { en } from "@/i18n";

/** Every .ts/.tsx file under src/ minus tests, i18n/, api/mock.ts and type declarations. */
const SOURCES = import.meta.glob<string>(
  ["../../**/*.{ts,tsx}", "!../../test/**", "!../../**/*.test.{ts,tsx}", "!../../i18n/**", "!../../api/mock.ts", "!../../**/*.d.ts"],
  { query: "?raw", import: "default", eager: true },
);

/** [path relative to src/, source]. */
const files = Object.entries(SOURCES)
  .map(([path, source]) => [path.replace("../../", ""), source] as const)
  .sort(([a], [b]) => a.localeCompare(b));

const DICTIONARY = new Set<string>(Object.keys(en));
const NAMESPACES = new Set([...DICTIONARY].map((k) => k.split(".")[0]));

interface Extracted {
  /** Fully static keys. */
  keys: Set<string>;
  /** Prefixes of template-literal keys such as t(`appeal.status.${x}`). */
  dynamicPrefixes: Set<string>;
}

export function extractKeys(source: string): Extracted {
  const keys = new Set<string>();
  const dynamicPrefixes = new Set<string>();

  // Direct calls: t("…") (from useT()) and translate("…").
  for (const m of source.matchAll(/\b(?:t|translate)\(\s*["']([^"']+)["']/g)) keys.add(m[1]);
  // Prop / object-literal keys: titleKey="…", labelKey: "…" (possibly on the next line).
  for (const m of source.matchAll(/\b(?:titleKey|labelKey)\s*[=:]\s*\n?\s*["']([^"']+)["']/g)) keys.add(m[1]);
  // Ternary / multi-line arguments: any dotted literal whose first segment is a dictionary namespace.
  for (const m of source.matchAll(/["']([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)+)["']/g)) {
    if (NAMESPACES.has(m[1].split(".")[0])) keys.add(m[1]);
  }
  // Template literals with interpolation: record the static prefix.
  for (const m of source.matchAll(/\b(?:t|translate)\(\s*`([^`$]*)\$\{/g)) dynamicPrefixes.add(m[1]);

  return { keys, dynamicPrefixes };
}

describe("i18n keys used by the app sources", () => {
  it("scans the expected source files", () => {
    const names = files.map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "App.tsx",
        "components/Layout.tsx",
        "components/guards.tsx",
        "components/map/MapChrome.tsx",
        "components/map/ReportDialog.tsx",
        "components/paint/PaintInputLayer.tsx",
        "components/staff/UserProfileModeration.tsx",
        "lib/moderation.ts",
        "map/MapView.tsx",
        "pages/AccountPage.tsx",
        "pages/AppealPage.tsx",
        "pages/ModerationPage.tsx",
        "pages/admin/AdminDashboardPage.tsx",
        "pages/admin/AdminUsersPage.tsx",
        "pages/auth/LoginPage.tsx",
        "pages/terms/PrivacyPage.tsx",
      ]),
    );
    expect(names.filter((n) => n.startsWith("test/") || n.startsWith("i18n/") || /\.test\.tsx?$/.test(n))).toEqual([]);
    expect(names).not.toContain("api/mock.ts");
    expect(names.length).toBeGreaterThan(100);
    for (const [, source] of files) expect(typeof source).toBe("string");
  });

  it("the extractor finds direct, prop and ternary keys", () => {
    const sample = `
      t("auth.login.title");
      <StubPage titleKey="terms.privacy" />
      labelKey: rules.x ? "auth.rules.vpn.denied" : "auth.rules.traffic",
      t(\`appeal.status.\${appeal.status}\`)
      "not.a.namespace"
    `;
    const { keys, dynamicPrefixes } = extractKeys(sample);
    expect([...keys].sort()).toEqual(
      ["auth.login.title", "auth.rules.traffic", "auth.rules.vpn.denied", "terms.privacy"].sort(),
    );
    expect([...dynamicPrefixes]).toEqual(["appeal.status."]);
  });

  it.each(files)("%s references only keys that exist in the dictionary", (_name, source) => {
    const { keys, dynamicPrefixes } = extractKeys(source);
    const missing = [...keys].filter((k) => !DICTIONARY.has(k));
    expect(missing).toEqual([]);
    for (const prefix of dynamicPrefixes) {
      expect([...DICTIONARY].some((k) => k.startsWith(prefix))).toBe(true);
    }
  });

  it("the sources reference a substantial set of keys (the scan is not vacuous)", () => {
    const all = new Set<string>();
    for (const [, source] of files) for (const k of extractKeys(source).keys) all.add(k);
    expect(all.size).toBeGreaterThan(600);
    expect(all.has("guards.forbidden.title")).toBe(true);
    expect(all.has("mapx.zoomToPaint")).toBe(true);
    expect(all.has("admin.title")).toBe(true);
    expect(all.has("auth.login.title")).toBe(true);
    expect(all.has("pixelbin.restore.success")).toBe(true);
    expect(all.has("store.buyFor")).toBe(true);
  });

  it("the dynamic appeal status keys cover every AppealStatus value", () => {
    const source = SOURCES["../../pages/AppealPage.tsx"];
    expect(extractKeys(source).dynamicPrefixes.has("appeal.status.")).toBe(true);
    for (const status of ["pending", "approved", "rejected"]) {
      expect(DICTIONARY.has(`appeal.status.${status}`)).toBe(true);
    }
  });

});
