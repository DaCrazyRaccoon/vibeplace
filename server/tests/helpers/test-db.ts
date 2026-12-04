/**
 * The one rule for which database the tests may touch (audit T-1).
 *
 * Tests always run against TEST_DATABASE_URL (default: the local MariaDB 10.11
 * test container). DATABASE_URL from the shell or .env is never used, and the
 * database name must be `openplace_test` or `openplace_test_<suffix>`, so a
 * test run can never truncate the preview database, a production copy or
 * production itself.
 */

export const DEFAULT_TEST_DATABASE_URL = "mysql://root:testpass@127.0.0.1:3308/openplace_test";

/** `openplace_test` or `openplace_test_<letters, digits, underscores>`. */
export const TEST_DB_PATTERN = /^openplace_test(?:_[A-Za-z0-9_]+)?$/;

/** Database name of a mysql:// URL. */
export function databaseNameOf(url: string): string {
	const name = new URL(url).pathname.replace(/^\//, "");
	if (!name) throw new Error(`No database name in ${url}`);
	return name;
}

/** Throws unless the name (or the URL's database) is a test database. Returns the name. */
export function assertTestDatabase(nameOrUrl: string): string {
	const name = nameOrUrl.includes("://") ? databaseNameOf(nameOrUrl) : nameOrUrl;
	if (!TEST_DB_PATTERN.test(name)) {
		throw new Error(`Refusing to touch database ${JSON.stringify(name)}: tests may only use openplace_test or openplace_test_* databases`);
	}
	return name;
}

/** The validated test database URL for this run. */
export function testDatabaseUrl(): string {
	const url = process.env["TEST_DATABASE_URL"] ?? DEFAULT_TEST_DATABASE_URL;
	assertTestDatabase(url);
	return url;
}
