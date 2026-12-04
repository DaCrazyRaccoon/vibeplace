/**
 * The overlay script carries its version in two places by necessity: the
 * userscript header (managers read the literal) and SCRIPT_VERSION (the code
 * reads it). Batch 5 makes SCRIPT_VERSION the source and this test keeps the
 * header equal to it; the changelog's first entry must match as well.
 *
 * Behavior is not checked by grepping the source (audit T-13): the lock
 * hash pins every byte of the file, and e2e/overlay.spec.ts covers the
 * single running copy, following the map across SPA navigation and tile
 * fetches without a cache buster.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sourceBytes = readFileSync(resolve(__dirname, "../../../public/template-overlay.js"));
const source = sourceBytes.toString("utf8");
const lock = JSON.parse(readFileSync(resolve(__dirname, "../../../template-overlay.lock.json"), "utf8")) as {
  version: string;
  sha256: string;
  commit: string;
};

describe("template overlay sync (Phase 3, L-45)", () => {
  it("is the exact file recorded in template-overlay.lock.json (sync it with scripts/sync-template-overlay.mjs, never edit it here)", () => {
    // A CRLF checkout must not fail the check: the lock hashes the LF bytes.
    const normalized = Buffer.from(source.replace(/\r\n/g, "\n"), "utf8");
    expect(createHash("sha256").update(normalized).digest("hex")).toBe(lock.sha256);
    expect(lock.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("records the file's own version", () => {
    expect(/\/\/ @version\s+([0-9.]+)/.exec(source)?.[1]).toBe(lock.version);
  });
});

describe("template overlay version (Batch 5)", () => {
  const header = /\/\/ @version\s+([0-9.]+)/.exec(source)?.[1];
  const constant = /const SCRIPT_VERSION = "([0-9.]+)";/.exec(source)?.[1];
  const changelogTop = /\{ version: "([0-9.]+)", changes: \[/.exec(source)?.[1];

  it("keeps the userscript header, SCRIPT_VERSION and the newest changelog entry on one version", () => {
    expect(header).toBeDefined();
    expect(constant).toBe(header);
    expect(changelogTop).toBe(header);
  });
});
