import { defineConfig } from "vitest/config";

// Backend tests run against the guarded test database (tests/helpers/test-db.ts):
// TEST_DATABASE_URL, default openplace_test on the local MariaDB 10.11 test
// container. tests/global-setup.ts builds it with `prisma migrate deploy`.
// DB-backed files must not interleave, so file parallelism stays off.
export default defineConfig({
	test: {
		environment: "node",
		include: ["tests/**/*.test.ts"],
		globalSetup: ["./tests/global-setup.ts"],
		setupFiles: ["./tests/setup.ts"],
		fileParallelism: false,
		testTimeout: 30_000,
		hookTimeout: 60_000,
		// A label only (audit T-31): it changes nothing that runs. A quick local
		// run can leave these files out with --tags-filter="!slow".
		tags: [
			{ name: "slow", description: "Files that take 20 s or more: migration integrity, the upgrade edge cases, the way back to upstream, the wipe/restore benchmarks." }
		],
		// npm run coverage (audit T-16). Measures src/ only.
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			reporter: ["text-summary", "json-summary"],
			reportsDirectory: "coverage"
		}
	}
});
