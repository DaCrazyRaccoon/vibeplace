/**
 * Pure helpers of the operator scripts (audit T-11, D-11, L-42): no database.
 */
import { pathToFileURL } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasFlag, isMainModule } from "../../scripts/lib/cli.js";
import { parseIpListLine } from "../../scripts/import-ip-list.js";
import { utcDays } from "../../scripts/migrate-region-stats.js";
import { unescapeNickname } from "../../scripts/unescape-nicknames.js";
import { HELP, LOSS_WARNING } from "../../scripts/update-user-pixels.js";

describe("scripts/lib/cli", () => {
	it("hasFlag finds any of the given names", () => {
		expect(hasFlag(["--yes"], "--yes"))
			.toBe(true);
		expect(hasFlag(["-h"], "--help", "-h"))
			.toBe(true);
		expect(hasFlag([], "--yes"))
			.toBe(false);
		expect(hasFlag(["--yes-please"], "--yes"))
			.toBe(false);
	});

	it("isMainModule is false for a module that the test runner imported", () => {
		expect(isMainModule(import.meta.url))
			.toBe(false);
	});

	it("isMainModule is true for the entry file of the process", () => {
		const entry = process.argv[1];
		expect(entry)
			.toBeDefined();
		expect(isMainModule(pathToFileURL(path.resolve(entry!)).href))
			.toBe(true);
	});
});

describe("scripts/update-user-pixels help", () => {
	it("says that the default is a dry run and that --yes writes", () => {
		expect(HELP)
			.toContain("--yes");
		expect(HELP)
			.toMatch(/dry run/i);
		expect(HELP)
			.toMatch(/backup/i);
		expect(LOSS_WARNING)
			.toMatch(/lossy/i);
	});
});

describe("scripts/migrate-region-stats utcDays", () => {
	it("returns UTC midnights from the first to the last day, both included", () => {
		const days = utcDays(new Date("2026-03-10T23:30:00Z"), new Date("2026-03-12T00:10:00Z"));
		expect(days.map(d => d.toISOString()))
			.toEqual([
				"2026-03-10T00:00:00.000Z",
				"2026-03-11T00:00:00.000Z",
				"2026-03-12T00:00:00.000Z"
			]);
	});

	it("returns one day when both dates fall on the same UTC day", () => {
		expect(utcDays(new Date("2026-03-10T00:00:00Z"), new Date("2026-03-10T23:59:59Z")))
			.toHaveLength(1);
	});
});

describe("scripts/import-ip-list parseIpListLine", () => {
	it("ignores empty lines and comments", () => {
		expect(parseIpListLine(""))
			.toBeNull();
		expect(parseIpListLine("   "))
			.toBeNull();
		expect(parseIpListLine("# a comment"))
			.toBeNull();
	});

	it("turns a single IPv4 address into a /32 range", () => {
		const entry = parseIpListLine(" 203.0.113.7 \r");
		expect(entry)
			.toMatchObject({ isIPv6: false, start: 3_405_803_783n, end: 3_405_803_783n });
	});

	it("keeps a CIDR range and normalises it to the network address", () => {
		const entry = parseIpListLine("198.51.100.77/24");
		expect(entry?.cidr)
			.toBe("198.51.100.0/24");
		expect(entry ? entry.end - entry.start : null)
			.toBe(255n);
	});

	it("reads IPv6 addresses", () => {
		const entry = parseIpListLine("2001:db8::1");
		expect(entry?.isIPv6)
			.toBe(true);
		expect(entry?.start)
			.toBe(entry?.end);
	});

	it("throws for text that is not an address", () => {
		expect(() => parseIpListLine("not-an-ip"))
			.toThrow();
	});
});

describe("scripts/unescape-nicknames unescapeNickname", () => {
	it("decodes the three entities and leaves angle-bracket entities alone", () => {
		expect(unescapeNickname("Tom &amp; Jerry&#39;s &quot;x&quot; &lt;b&gt;"))
			.toBe("Tom & Jerry's \"x\" &lt;b&gt;");
	});
});
