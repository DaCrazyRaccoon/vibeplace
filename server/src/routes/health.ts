import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";

/** A database check that takes longer than this answers 503. */
export const DB_HEALTH_TIMEOUT_MS = 5000;

/** Resolves when `SELECT 1` succeeds; rejects on an error or after the timeout. */
async function pingDatabase(): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			prisma.$queryRaw`SELECT 1`,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					reject(new Error(`no answer within ${DB_HEALTH_TIMEOUT_MS} ms`));
				}, DB_HEALTH_TIMEOUT_MS);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

export default function (app: App) {
	// Liveness only: the process answers. The body stays {} for existing
	// monitors; it does not touch the database.
	app.get("/health", async (_req, res) => {
		res.json({});
	});

	// Database readiness (audit B-32): 200 when `SELECT 1` works, 503 when it
	// fails or hangs. The error goes to the log, never into the answer.
	app.get("/health/db", async (_req, res) => {
		try {
			await pingDatabase();
			return res.json({ database: "ok" });
		} catch (error) {
			console.error("Health check: the database did not answer:", error);
			return res.status(503)
				.json({ error: "Database unavailable", status: 503 });
		}
	});
}
