#!/usr/bin/env tsx
/**
 * Rebuilds the global leaderboard views (LeaderboardView) once and exits
 * (audit L-31: the old loop only queued the rebuilds, and the service timer
 * kept the process alive, so the script never finished).
 *
 * The rows are a cache: the running server rewrites them every minute.
 * All-time player and alliance boards are read from User and Alliance directly
 * or refreshed by the server's warm-up.
 *
 *   npx tsx scripts/init-leaderboard.ts
 */
import { isMainModule, runMain } from "./lib/cli.js";

export async function main(): Promise<number> {
	const { leaderboardService } = await import("../src/services/leaderboard.js");
	console.log("Rebuilding the global leaderboard views (player, alliance, country, region)...");
	await leaderboardService.initializeAllLeaderboards();
	console.log("Leaderboard views rebuilt.");
	return 0;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main(), async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
