/**
 * Runs once per `vitest run`, before any test file (audit T-1, T-2, T-22).
 *
 * - Validates the test database name (openplace_test or openplace_test_*).
 * - Takes a server-side lock so two runs never share one test database.
 * - Drops and re-creates the test database, then builds it with
 *   `prisma migrate deploy`: the harness schema is exactly what production
 *   gets from the migration history (never `db push`).
 *
 * Set TEST_DB_REUSE=1 to keep an existing database and only apply pending
 * migrations (faster when you re-run one file).
 */
import { PrismaClient } from "@prisma/client";
import { runPrisma } from "./data/helpers.js";
import { assertTestDatabase, testDatabaseUrl } from "./helpers/test-db.js";

export default async function setup(): Promise<() => Promise<void>> {
	const url = testDatabaseUrl();
	const name = assertTestDatabase(url);

	const serverUrl = new URL(url);
	serverUrl.pathname = "/mysql";
	serverUrl.searchParams.set("connection_limit", "1");
	const server = new PrismaClient({ datasourceUrl: serverUrl.toString() });

	const [lock] = await server.$queryRawUnsafe<{ got: bigint | number | null }[]>(
		"SELECT GET_LOCK(?, 0) AS got",
		`openplace_test_run:${name}`
	);
	if (Number(lock?.got) !== 1) {
		await server.$disconnect();
		throw new Error(`Another test run is using ${name}. Wait for it, or set TEST_DATABASE_URL to another openplace_test_* database.`);
	}

	if (process.env["TEST_DB_REUSE"] !== "1") {
		await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${name}\``);
		await server.$executeRawUnsafe(`CREATE DATABASE \`${name}\``);
	} else {
		await server.$executeRawUnsafe(`CREATE DATABASE IF NOT EXISTS \`${name}\``);
	}

	const deploy = await runPrisma(["migrate", "deploy"], { DATABASE_URL: url }, 300_000);
	if (deploy.code !== 0) {
		await server.$disconnect();
		throw new Error(`prisma migrate deploy failed on ${name}:\n${deploy.output}`);
	}

	return async () => {
		await server.$queryRawUnsafe("SELECT RELEASE_LOCK(?)", `openplace_test_run:${name}`);
		await server.$disconnect();
	};
}
